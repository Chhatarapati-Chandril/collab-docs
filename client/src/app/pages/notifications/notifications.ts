import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { Notifications as NotificationsService } from '../../core/services/notifications';
import { Share } from '../../core/services/share';
import { Notifier } from '../../shared/services/notifier';
import { AppNotification } from '../../core/models/notification.model';
import { NOTIFICATIONS_CONSTANTS } from './notifications.constants';
import { extractErrorMessage } from '../../core/utils/http-error.util';
import { RouterLink } from '@angular/router';
import { RelativeTimePipe } from '../../shared/pipes/relative-time.pipe';
import { getColorForUser, getInitial } from '../../shared/utils/avatar.util';

import { MatSelectModule } from '@angular/material/select';
import { MatFormFieldModule } from '@angular/material/form-field';

import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

@Component({
    selector: 'app-notifications',
    standalone: true,
    imports: [
        MatButtonToggleModule,
        MatButtonModule,
        MatIconModule,
        MatProgressSpinnerModule,
        MatSelectModule,
        MatFormFieldModule,
        RelativeTimePipe,
        RouterLink,
    ],
    templateUrl: './notifications.html',
    styleUrl: './notifications.scss',
})
export class Notifications implements OnInit {
    private notificationsService = inject(NotificationsService);
    private shareService = inject(Share);
    private notifier = inject(Notifier);

    readonly CONSTANTS = NOTIFICATIONS_CONSTANTS;
    readonly getColorForUser = getColorForUser;
    readonly getInitial = getInitial;

    readonly notifications = signal<AppNotification[]>([]);
    readonly isLoading = signal(true);
    readonly error = signal<string | null>(null);
    readonly unreadCount = this.notificationsService.unreadCount;
    readonly filter = signal<'all' | 'unread' | 'pending'>('all');
    readonly pendingRead = signal<ReadonlySet<string>>(new Set());
    readonly pendingResolution = signal<ReadonlySet<string>>(new Set());
    readonly counts = computed(() => {
        const notifications = this.notifications();
        return {
            all: notifications.length,
            unread: notifications.filter((n) => !n.isRead).length,
            pending: notifications.filter((n) => this.needsResponse(n)).length,
        };
    });
    readonly visibleNotifications = computed(() =>
        this.notifications().filter(
            (n) =>
                this.filter() === 'all' ||
                (this.filter() === 'unread' ? !n.isRead : this.needsResponse(n)),
        ),
    );
    needsResponse(notification: AppNotification): boolean {
        return (
            notification.type === 'ACCESS_REQUEST' &&
            !notification._resolved &&
            !notification.meta?.resolvedAction
        );
    }

    readonly grantedPermissions = signal<Record<string, string>>({});
    readonly needsPermission = signal<boolean>(
        'Notification' in window && Notification.permission === 'default',
    );

    constructor() {
        this.notificationsService.newNotification$.pipe(takeUntilDestroyed()).subscribe((notif) => {
            this.notifications.update((list) => [notif, ...list.filter((n) => n.id !== notif.id)]);
        });
    }

    async requestPermission() {
        await this.notificationsService.requestNotificationPermission();
        this.needsPermission.set('Notification' in window && Notification.permission === 'default');
    }

    ngOnInit(): void {
        this.loadNotifications();
    }

    async loadNotifications(): Promise<void> {
        this.isLoading.set(true);
        this.error.set(null);

        try {
            const data = await this.notificationsService.getNotifications();

            // Map backend resolved state to UI properties
            const mappedData = data.map((n) => {
                if (n.type === 'ACCESS_REQUEST' && n.meta?.resolvedAction) {
                    const actionText =
                        n.meta.resolvedAction === 'APPROVE'
                            ? `Approved as ${n.meta.resolvedPermission || 'VIEWER'}`
                            : 'Denied';
                    return {
                        ...n,
                        _resolved: true,
                        _resolvedText: actionText,
                    };
                }
                return n;
            });

            this.notifications.set(mappedData);
        } catch (err) {
            this.error.set(extractErrorMessage(err, this.CONSTANTS.errorFetching));
        } finally {
            this.isLoading.set(false);
        }
    }

    async markAsRead(notification: AppNotification) {
        if (notification.isRead || this.pendingRead().has(notification.id)) return;
        this.pendingRead.update((ids) => new Set([...ids, notification.id]));

        try {
            await this.notificationsService.markAsRead(notification.id);
            this.notifications.update((list) =>
                list.map((n) => (n.id === notification.id ? { ...n, isRead: true } : n)),
            );
        } catch (err) {
            this.notifier.showError(extractErrorMessage(err, this.CONSTANTS.errorAction));
        } finally {
            this.pendingRead.update(
                (ids) => new Set([...ids].filter((id) => id !== notification.id)),
            );
        }
    }

    getGrantedPermission(notification: AppNotification): string {
        return (
            this.grantedPermissions()[notification.id] ||
            (notification.meta?.requestedPermission as string) ||
            'VIEWER'
        );
    }

    setGrantedPermission(notification: AppNotification, permission: string): void {
        this.grantedPermissions.update((map) => ({ ...map, [notification.id]: permission }));
    }

    async resolveRequest(notification: AppNotification, action: 'APPROVE' | 'DENY') {
        if (!this.needsResponse(notification) || this.pendingResolution().has(notification.id))
            return;
        this.pendingResolution.update((ids) => new Set([...ids, notification.id]));

        try {
            const grantedPermission = this.getGrantedPermission(notification);
            await this.shareService.resolveAccessRequest(notification.id, {
                action,
                grantedPermission: grantedPermission as 'EDITOR' | 'VIEWER',
            });
            this.notifier.showSuccess(this.CONSTANTS.actionSuccess);

            // Mark as resolved locally so the button changes to a text badge
            this.notifications.update((list) =>
                list.map((n) =>
                    n.id === notification.id
                        ? {
                              ...n,
                              _resolved: true,
                              _resolvedText:
                                  action === 'APPROVE'
                                      ? `Approved as ${grantedPermission}`
                                      : 'Denied',
                          }
                        : n,
                ),
            );

            // Still mark as read so the unread count drops
            if (!this.notifications().find((n) => n.id === notification.id)?.isRead) {
                void this.markAsRead(notification);
            }
        } catch (err) {
            this.notifier.showError(extractErrorMessage(err, this.CONSTANTS.errorAction));
        } finally {
            this.pendingResolution.update(
                (ids) => new Set([...ids].filter((id) => id !== notification.id)),
            );
        }
    }
}
