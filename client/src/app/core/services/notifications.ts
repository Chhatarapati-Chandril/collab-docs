import { HttpClient } from '@angular/common/http';
import { DestroyRef, Injectable, inject, signal, NgZone } from '@angular/core';
import { firstValueFrom, Subject } from 'rxjs';
import { ApiResponse } from '../models/api-response.model';
import { AppNotification } from '../models/notification.model';
import { environment } from '../../../environments/environment';
import { Auth } from './auth';
import { Maintenance } from './maintenance';
import { Socket } from 'socket.io-client';
import { SOCKET_FACTORY } from './socket-factory';

@Injectable({ providedIn: 'root' })
export class Notifications {
    private http = inject(HttpClient);
    private baseUrl = `${environment.apiUrl}/notifications`;

    readonly unreadCount = signal<number>(0);
    readonly newNotification$ = new Subject<AppNotification>();

    async getNotifications(): Promise<AppNotification[]> {
        const res = await firstValueFrom(
            this.http.get<ApiResponse<AppNotification[]>>(this.baseUrl),
        );
        const notifications = res.data;
        this.updateUnreadCount(notifications);
        return notifications;
    }

    async markAsRead(id: string): Promise<AppNotification> {
        const res = await firstValueFrom(
            this.http.patch<ApiResponse<AppNotification>>(`${this.baseUrl}/${id}/read`, {}),
        );
        this.decrementUnreadCount();
        return res.data;
    }

    updateUnreadCount(notifications: AppNotification[]) {
        const count = notifications.filter((n) => !n.isRead).length;
        this.unreadCount.set(count);
    }

    decrementUnreadCount() {
        this.unreadCount.update((c) => Math.max(0, c - 1));
    }

    // --- Real-time & Browser Notifications ---

    private socket: Socket | null = null;
    private socketGeneration: number | null = null;
    private auth = inject(Auth);
    private maintenance = inject(Maintenance);
    private createSocket = inject(SOCKET_FACTORY);
    private zone = inject(NgZone);

    constructor() {
        inject(DestroyRef).onDestroy(() => this.disconnectSocket());
    }

    async requestNotificationPermission(): Promise<void> {
        if (!('Notification' in window)) return;
        if (Notification.permission === 'default') {
            await Notification.requestPermission();
        }
    }

    private showBrowserNotification(notif: AppNotification) {
        if (!('Notification' in window) || Notification.permission !== 'granted') return;

        let body = 'You have a new notification';
        if (notif.type === 'ACCESS_REQUEST') {
            body = `${notif.fromUser?.displayName} is requesting access to ${notif.document?.title}`;
        } else if (notif.type === 'PERMISSION_CHANGED') {
            body = `${notif.fromUser?.displayName} updated your access on ${notif.document?.title}`;
        }

        const n = new Notification('CollabDocs', {
            body,
            icon: '/assets/icons/icon-128x128.png',
            silent: false,
        });

        n.onclick = () => {
            window.focus();
            n.close();
        };
    }

    connectSocket(_token: string) {
        if (this.maintenance.active()) return;
        const generation = this.auth.sessionGeneration;
        if (this.socket) {
            if (this.socketGeneration === generation) return;
            this.disconnectSocket();
        }

        this.socketGeneration = generation;
        const isCurrent = () =>
            this.socket === socket && this.socketGeneration === this.auth.sessionGeneration;
        const usable = () => isCurrent() && !this.maintenance.active();
        let attemptedToken: string | null = null;
        let retriedAuth = false;
        let authAttempt = 0;
        const socket = this.createSocket(`${environment.socketUrl}/user`, {
            autoConnect: false,
            auth: (callback) => {
                if (!usable()) return;
                const attempt = ++authAttempt;
                const isLatest = () => usable() && attempt === authAttempt;
                void firstValueFrom(this.auth.socketToken$()).then(
                    (token) => {
                        if (isLatest()) {
                            attemptedToken = token;
                            callback({ token });
                        }
                    },
                    () => {
                        if (isLatest()) this.disconnectSocket();
                    },
                );
            },
        });
        this.socket = socket;
        // This gateway disconnects the namespace explicitly on auth failure.
        // A transport disconnect is handled by Socket.IO's own reconnect.
        socket.on('connect_error', () => {
            if (usable()) this.maintenance.checkSoon();
        });
        socket.on('disconnect', (reason) => {
            if (!isCurrent()) return;
            authAttempt++;
            this.maintenance.checkSoon();
            if (reason !== 'io server disconnect') {
                retriedAuth = false;
                return;
            }
            if (!usable() || retriedAuth || !this.auth.accessToken) return;
            retriedAuth = true;
            const attempt = authAttempt;
            const isLatest = () => usable() && attempt === authAttempt;
            void firstValueFrom(this.auth.refreshRejectedToken$(attemptedToken, generation)).then(
                () => {
                    if (isLatest() && this.auth.accessToken) socket.connect();
                },
                () => {
                    if (isLatest()) this.disconnectSocket();
                },
            );
        });
        socket.on('notification', (notif: AppNotification) => {
            if (!usable()) return;
            retriedAuth = false;
            this.zone.run(() => {
                this.unreadCount.update((c) => c + 1);
                this.showBrowserNotification(notif);
                this.newNotification$.next(notif);
            });
        });
        socket.connect();
    }

    disconnectSocket() {
        const socket = this.socket;
        this.socket = null;
        this.socketGeneration = null;
        socket?.removeAllListeners();
        socket?.disconnect();
    }
}
