import { HttpClient, HttpContext, HttpErrorResponse } from '@angular/common/http';
import { DestroyRef, Injectable, effect, inject, signal, NgZone, untracked } from '@angular/core';
import { firstValueFrom, Subject } from 'rxjs';
import { ApiResponse } from '../models/api-response.model';
import { AppNotification } from '../models/notification.model';
import { environment } from '../../../environments/environment';
import { Auth } from './auth';
import { Maintenance } from './maintenance';
import { Socket } from 'socket.io-client';
import { SOCKET_FACTORY } from './socket-factory';
import { REPORT_HTTP_ERROR_LOCALLY } from '../utils/http-error.util';

const INITIAL_RETRY_MS = 1000;
const MAX_RETRY_MS = 30000;

interface NotificationSnapshotRequest {
    generation: number;
    live: Map<string, AppNotification>;
    markedRead: Set<string>;
    promise: Promise<AppNotification[]>;
}

function isTransientFailure(error: unknown): boolean {
    return (
        error instanceof HttpErrorResponse &&
        (error.status === 0 || error.status === 429 || error.status >= 500)
    );
}

@Injectable({ providedIn: 'root' })
export class Notifications {
    private http = inject(HttpClient);
    private baseUrl = `${environment.apiUrl}/notifications`;
    private auth = inject(Auth);
    private maintenance = inject(Maintenance);
    private createSocket = inject(SOCKET_FACTORY);
    private zone = inject(NgZone);

    readonly unreadCount = signal<number>(0);
    readonly newNotification$ = new Subject<AppNotification>();
    private readonly recoveredNotifications = new Subject<AppNotification[]>();
    readonly recoveredNotifications$ = this.recoveredNotifications.asObservable();

    private dataGeneration = -1;
    private knownIds = new Set<string>();
    private unreadIds = new Set<string>();
    private pendingSnapshot?: NotificationSnapshotRequest;

    private socket: Socket | null = null;
    private socketGeneration: number | null = null;
    private lastConnectedGeneration: number | null = null;
    private retryTimer?: ReturnType<typeof setTimeout>;

    constructor() {
        inject(DestroyRef).onDestroy(() => {
            this.disconnectSocket();
            this.recoveredNotifications.complete();
            this.newNotification$.complete();
        });
        // The app root initiates the socket. The service owns cancellation of
        // pending auth/reconcile work when the account disappears or fences.
        effect(() => {
            const token = this.auth.accessToken;
            const maintenanceActive = this.maintenance.active();
            untracked(() => {
                this.ensureDataGeneration();
                if (
                    this.socket &&
                    (!token ||
                        maintenanceActive ||
                        this.socketGeneration !== this.auth.sessionGeneration)
                ) {
                    this.disconnectSocket();
                }
            });
        });
    }

    private ensureDataGeneration(): number {
        const generation = this.auth.sessionGeneration;
        if (this.dataGeneration !== generation) {
            this.dataGeneration = generation;
            this.pendingSnapshot = undefined;
            this.knownIds.clear();
            this.unreadIds.clear();
            this.unreadCount.set(0);
        }
        return generation;
    }

    /** Share a list request and merge live/read acknowledgements received while it is in flight. */
    getNotifications(): Promise<AppNotification[]> {
        const generation = this.ensureDataGeneration();
        if (this.pendingSnapshot?.generation === generation) return this.pendingSnapshot.promise;
        const live = new Map<string, AppNotification>();
        const markedRead = new Set<string>();

        const promise: Promise<AppNotification[]> = firstValueFrom(
            this.http.get<ApiResponse<AppNotification[]>>(this.baseUrl),
        )
            .then((res) => {
                if (generation !== this.auth.sessionGeneration) throw new Error('Session changed');
                const snapshotIds = new Set(res.data.map((notification) => notification.id));
                // Use the server's latest representation if included; prepend
                // only live notifications absent from its earlier snapshot.
                const missedLive = [...live.values()]
                    .filter((notification) => !snapshotIds.has(notification.id))
                    .reverse();
                const snapshot = [...missedLive, ...res.data].map((notification) =>
                    markedRead.has(notification.id)
                        ? { ...notification, isRead: true }
                        : notification,
                );
                this.updateUnreadCount(snapshot);
                return snapshot;
            })
            .finally(() => {
                if (this.pendingSnapshot?.promise === promise) this.pendingSnapshot = undefined;
            });
        this.pendingSnapshot = { generation, live, markedRead, promise };
        return promise;
    }

    async markAsRead(id: string): Promise<AppNotification> {
        const generation = this.ensureDataGeneration();
        const res = await firstValueFrom(
            this.http.patch<ApiResponse<AppNotification>>(
                `${this.baseUrl}/${id}/read`,
                {},
                { context: new HttpContext().set(REPORT_HTTP_ERROR_LOCALLY, true) },
            ),
        );
        if (generation !== this.auth.sessionGeneration) throw new Error('Session changed');
        this.pendingSnapshot?.markedRead.add(id);
        this.knownIds.add(id);
        this.unreadIds.delete(id);
        this.unreadCount.set(this.unreadIds.size);
        return res.data;
    }

    private updateUnreadCount(notifications: AppNotification[]): void {
        this.knownIds = new Set(notifications.map((n) => n.id));
        this.unreadIds = new Set(notifications.filter((n) => !n.isRead).map((n) => n.id));
        this.unreadCount.set(this.unreadIds.size);
    }

    // --- Real-time & Browser Notifications ---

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

    private clearRetry(): void {
        if (this.retryTimer !== undefined) clearTimeout(this.retryTimer);
        this.retryTimer = undefined;
    }

    connectSocket(_token: string): void {
        if (this.maintenance.active()) return;
        const generation = this.ensureDataGeneration();
        if (this.socket) {
            if (this.socketGeneration === generation) return;
            this.disconnectSocket();
        }

        this.socketGeneration = generation;
        const isCurrent = () =>
            this.socket === socket && this.socketGeneration === this.auth.sessionGeneration;
        const usable = () => isCurrent() && !this.maintenance.active() && !!this.auth.accessToken;
        let attemptedToken: string | null = null;
        let retriedAuth = false;
        let authAttempt = 0;
        let connectionEpoch = 0;
        let retryDelay = INITIAL_RETRY_MS;
        let needsReconcile = this.lastConnectedGeneration === generation;

        // Exactly one delayed retry, with the same capped exponential strategy
        // for transient credential failures and failed reconnect snapshots.
        const scheduleRetry = (retry: () => void) => {
            if (!usable() || this.retryTimer !== undefined) return;
            this.retryTimer = setTimeout(() => {
                this.retryTimer = undefined;
                if (usable()) retry();
            }, retryDelay);
            retryDelay = Math.min(retryDelay * 2, MAX_RETRY_MS);
        };
        const authenticationFailed = (error: unknown) => {
            if (!isCurrent()) return;
            if (!usable() || !isTransientFailure(error)) {
                this.disconnectSocket();
                return;
            }
            // Auth retains the current session on 0/429/5xx. Do not rely on a
            // token-signal change or page reload to revive this namespace.
            needsReconcile = true;
            socket.disconnect();
            scheduleRetry(() => socket.connect());
        };
        const reconcile = async (): Promise<void> => {
            const epoch = connectionEpoch;
            const stillConnected = () => usable() && socket.connected && epoch === connectionEpoch;
            try {
                // An existing snapshot may have started before the room
                // reconnected. Finish it, then fetch a fresh gap-closing list.
                if (this.pendingSnapshot) await this.pendingSnapshot.promise.catch(() => undefined);
                if (!stillConnected()) return;
                const snapshot = await this.getNotifications();
                if (!stillConnected()) return;
                needsReconcile = false;
                retryDelay = INITIAL_RETRY_MS;
                this.recoveredNotifications.next(snapshot);
            } catch (error: unknown) {
                if (stillConnected() && isTransientFailure(error)) {
                    scheduleRetry(() => void reconcile());
                }
            }
        };

        const socket = this.createSocket(`${environment.socketUrl}/user`, {
            autoConnect: false,
            auth: (callback) => {
                if (!usable()) return;
                const attempt = ++authAttempt;
                const isLatest = () => isCurrent() && attempt === authAttempt;
                void firstValueFrom(this.auth.socketToken$()).then(
                    (token) => {
                        if (isLatest() && usable()) {
                            attemptedToken = token;
                            callback({ token });
                        }
                    },
                    (error: unknown) => {
                        if (isLatest()) authenticationFailed(error);
                    },
                );
            },
        });
        this.socket = socket;
        // Socket.IO handles ordinary transport reconnects. A namespace
        // auth rejection may require one explicit refreshed-token retry.
        socket.on('connect', () => {
            if (!usable()) return;
            this.clearRetry();
            connectionEpoch++;
            retryDelay = INITIAL_RETRY_MS;
            this.lastConnectedGeneration = generation;
            if (needsReconcile) void reconcile();
        });
        socket.on('connect_error', () => {
            if (usable()) this.maintenance.checkSoon();
        });
        socket.on('disconnect', (reason) => {
            if (!isCurrent()) return;
            authAttempt++;
            connectionEpoch++;
            this.clearRetry();
            needsReconcile = true;
            this.maintenance.checkSoon();
            if (reason !== 'io server disconnect') {
                retriedAuth = false;
                return;
            }
            if (!usable() || retriedAuth) return;
            retriedAuth = true;
            const attempt = authAttempt;
            const isLatest = () => isCurrent() && attempt === authAttempt;
            void firstValueFrom(this.auth.refreshRejectedToken$(attemptedToken, generation)).then(
                () => {
                    if (isLatest() && usable()) socket.connect();
                },
                (error: unknown) => {
                    if (isLatest()) authenticationFailed(error);
                },
            );
        });
        socket.on('notification', (notif: AppNotification) => {
            if (!usable()) return;
            retriedAuth = false;
            this.zone.run(() => {
                if (this.knownIds.has(notif.id)) return;
                this.knownIds.add(notif.id);
                if (!notif.isRead) this.unreadIds.add(notif.id);
                this.pendingSnapshot?.live.set(notif.id, notif);
                this.unreadCount.set(this.unreadIds.size);
                if (!notif.isRead) this.showBrowserNotification(notif);
                this.newNotification$.next(notif);
            });
        });
        socket.connect();
    }

    disconnectSocket(): void {
        this.clearRetry();
        const socket = this.socket;
        this.socket = null;
        this.socketGeneration = null;
        socket?.removeAllListeners();
        socket?.disconnect();
        this.ensureDataGeneration();
    }
}
