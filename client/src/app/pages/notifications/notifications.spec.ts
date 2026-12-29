import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Notifications } from './notifications';
import { Notifications as Service } from '../../core/services/notifications';
import { Notifier } from '../../shared/services/notifier';
import { AppNotification } from '../../core/models/notification.model';
import { environment } from '../../../environments/environment';
import { Auth } from '../../core/services/auth';
import { SOCKET_FACTORY } from '../../core/services/socket-factory';
import type { io } from 'socket.io-client';

describe('Rendered notifications and access request decisions', () => {
    let fixture: ComponentFixture<Notifications>;
    let http: HttpTestingController;
    let service: Service;
    let host: HTMLElement;
    const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
    const socketHandlers = new Map<string, (...args: unknown[]) => void>();
    const socket = {
        on: (event: string, handler: (...args: unknown[]) => void) =>
            socketHandlers.set(event, handler),
        connect: vi.fn(),
        disconnect: vi.fn(),
        removeAllListeners: vi.fn(() => socketHandlers.clear()),
        connected: true,
    };
    const base = `${environment.apiUrl}/notifications`;
    const resolve = `${environment.apiUrl}/share/resolve-request/request`;
    const request: AppNotification = {
        id: 'request',
        type: 'ACCESS_REQUEST',
        docId: 'doc',
        fromUserId: 'requester',
        toUserId: 'owner',
        isRead: false,
        meta: { requestedPermission: 'EDITOR' },
        createdAt: '2026-01-01',
        document: { id: 'doc', title: 'Synthetic document' },
        fromUser: {
            id: 'requester',
            displayName: 'Synthetic Requester',
            email: 'requester@example.test',
        },
    };
    const render = async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        await fixture.whenStable();
        fixture.detectChanges();
    };
    const start = async (data: AppNotification[] = [request]) => {
        fixture = TestBed.createComponent(Notifications);
        host = fixture.nativeElement;
        fixture.detectChanges();
        expect(host.querySelector('.center-spinner')).not.toBeNull();
        http.expectOne(base).flush({ data });
        await render();
    };
    const button = (text: string) =>
        Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(
            (b) => b.textContent?.trim() === text,
        )!;
    beforeEach(() => {
        vi.clearAllMocks();
        socketHandlers.clear();
        TestBed.configureTestingModule({
            imports: [Notifications],
            providers: [
                provideRouter([]),
                provideHttpClient(),
                provideHttpClientTesting(),
                { provide: Notifier, useValue: notifier },
                {
                    provide: SOCKET_FACTORY,
                    useValue: () => socket as unknown as ReturnType<typeof io>,
                },
            ],
        });
        http = TestBed.inject(HttpTestingController);
        service = TestBed.inject(Service);
    });
    afterEach(() => {
        http.verify();
        TestBed.resetTestingModule();
    });
    it('renders failed initial load instead of empty notifications and retries from actual error state', async () => {
        fixture = TestBed.createComponent(Notifications);
        host = fixture.nativeElement;
        fixture.detectChanges();
        http.expectOne(base).flush(
            { error: { message: 'Try again later' } },
            { status: 429, statusText: 'Too Many Requests' },
        );
        await render();
        expect(host.textContent).not.toContain('You have no notifications');
        expect(host.querySelector('[role="alert"]')?.textContent).toContain('Try again later');
        host.querySelector<HTMLButtonElement>('.load-error button')!.click();
        http.expectOne(base).flush({ data: [request] });
        await render();
        expect(host.querySelector('.load-error')).toBeNull();
        expect(host.textContent).toContain('Synthetic Requester');
    });
    it('preserves loaded notifications and unread count after refresh failure then shows a successful empty result', async () => {
        await start();
        const failed = fixture.componentInstance.loadNotifications();
        http.expectOne(base).flush(
            { error: { message: [] } },
            { status: 503, statusText: 'Unavailable' },
        );
        await failed;
        await render();
        expect(host.textContent).toContain('Synthetic Requester');
        expect(service.unreadCount()).toBe(1);
        expect(host.querySelector('[role="alert"]')?.textContent).toContain(
            'Failed to load notifications',
        );
        host.querySelector<HTMLButtonElement>('.load-error button')!.click();
        http.expectOne(base).flush({ data: [] });
        await render();
        expect(host.querySelector('.load-error')).toBeNull();
        expect(host.textContent).toContain('You have no notifications');
        expect(service.unreadCount()).toBe(0);
    });
    it('renders unread access request, marks read once and updates the service counter only on acknowledgement', async () => {
        await start();
        expect(host.textContent).toContain('Synthetic Requester');
        expect(host.querySelector('.doc-link')?.getAttribute('href')).toBe('/editor/doc');
        expect(service.unreadCount()).toBe(1);
        button('Mark as read').click();
        const req = http.expectOne(base + '/request/read');
        expect(req.request.method).toBe('PATCH');
        expect(service.unreadCount()).toBe(1);
        req.flush({ data: { ...request, isRead: true } });
        await render();
        expect(service.unreadCount()).toBe(0);
        expect(host.querySelector('.notification-item.unread')).toBeNull();
        expect(button('Mark as read')).toBeUndefined();
        http.expectNone(base + '/request/read');
    });
    it('keeps a read access request in Needs response and prevents duplicate pending mutations', async () => {
        await start();
        const filter = fixture.componentInstance.filter;
        filter.set('pending');
        fixture.detectChanges();
        button('Mark as read').click();
        const read = http.expectOne(base + '/request/read');
        button('Mark as read').click();
        http.expectNone(base + '/request/read');
        read.flush({ data: { ...request, isRead: true } });
        await render();
        expect(host.textContent).toContain('Synthetic Requester');
        filter.set('unread');
        fixture.detectChanges();
        expect(host.textContent).toContain('You are all caught up');
        filter.set('pending');
        fixture.detectChanges();
        button('Deny').click();
        const denying = http.expectOne(resolve);
        button('Approve').click();
        http.expectNone(resolve);
        denying.flush({ data: null });
        await render();
        expect(host.textContent).toContain('No requests need your response');
        filter.set('all');
        fixture.detectChanges();
        expect(host.querySelector('.resolved-badge')?.textContent).toContain('Denied');
    });
    it('approves selected viewer permission and renders resolved badge after server success', async () => {
        await start();
        fixture.componentInstance.setGrantedPermission(request, 'VIEWER');
        fixture.detectChanges();
        button('Approve').click();
        const req = http.expectOne(resolve);
        expect(req.request.method).toBe('PATCH');
        expect(req.request.body).toEqual({ action: 'APPROVE', grantedPermission: 'VIEWER' });
        req.flush({ data: null });
        await Promise.resolve();
        await Promise.resolve();
        http.expectOne(base + '/request/read').flush({ data: { ...request, isRead: true } });
        await render();
        expect(host.querySelector('.resolved-badge')?.textContent).toContain('Approved as VIEWER');
        expect(button('Approve')).toBeUndefined();
        expect(service.unreadCount()).toBe(0);
        expect(notifier.showSuccess).toHaveBeenCalledTimes(1);
    });
    it('keeps a failed denial actionable and reports the API error without marking read', async () => {
        await start();
        button('Deny').click();
        const req = http.expectOne(resolve);
        expect(req.request.body).toEqual({ action: 'DENY', grantedPermission: 'EDITOR' });
        req.flush(
            { error: { message: 'Request no longer available' } },
            { status: 409, statusText: 'Conflict' },
        );
        await render();
        expect(button('Deny')).toBeDefined();
        expect(host.querySelector('.resolved-badge')).toBeNull();
        expect(notifier.showError).toHaveBeenCalledWith('Request no longer available');
        expect(service.unreadCount()).toBe(1);
        http.expectNone(base + '/request/read');
    });
    it('renders previously resolved requests without new mutation controls', async () => {
        await start([
            { ...request, isRead: true, meta: { resolvedAction: 'DENY' } },
            {
                ...request,
                id: 'accepted',
                isRead: true,
                meta: { resolvedAction: 'APPROVE', resolvedPermission: 'VIEWER' },
            },
        ]);
        expect(
            Array.from(host.querySelectorAll('.resolved-badge'), (el) => el.textContent?.trim()),
        ).toEqual(['Denied', 'Approved as VIEWER']);
        expect(button('Approve')).toBeUndefined();
        expect(button('Deny')).toBeUndefined();
        expect(service.unreadCount()).toBe(0);
    });
    it('prepends new realtime notification and drops component subscription on destroy', async () => {
        await start();
        const next = {
            ...request,
            id: 'new',
            fromUser: { ...request.fromUser, displayName: 'New requester' },
        };
        service.newNotification$.next(next);
        fixture.detectChanges();
        expect(host.querySelector('.notification-item')?.textContent).toContain('New requester');
        const component = fixture.componentInstance;
        fixture.destroy();
        service.newNotification$.next({ ...next, id: 'late' });
        expect(component.notifications().map((n) => n.id)).toEqual(['new', 'request']);
    });
    it('restores missed notifications in the mounted page without undoing an acknowledged access decision', async () => {
        const auth = TestBed.inject(Auth);
        const login = auth.googleLogin('fixture');
        const payload = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 900 }));
        http.expectOne(`${environment.apiUrl}/auth/google`).flush({
            data: { accessToken: `header.${payload}.signature`, user: { id: 'owner' } },
        });
        await login;
        await start();
        service.connectSocket(auth.accessToken!);
        socketHandlers.get('connect')!();
        socketHandlers.get('disconnect')!('transport close');
        socketHandlers.get('connect')!();
        const oldSnapshot = http.expectOne(base);

        // The reconnect list was requested first, but the user approves and
        // marks the request read while that older list is still in flight.
        fixture.componentInstance.setGrantedPermission(request, 'VIEWER');
        fixture.detectChanges();
        button('Approve').click();
        http.expectOne(resolve).flush({ data: null });
        await Promise.resolve();
        await Promise.resolve();
        http.expectOne(base + '/request/read').flush({ data: { ...request, isRead: true } });
        await render();
        expect(host.querySelector('.resolved-badge')?.textContent).toContain('Approved as VIEWER');

        const missed = {
            ...request,
            id: 'missed',
            fromUser: { ...request.fromUser, displayName: 'Missed requester' },
        };
        oldSnapshot.flush({ data: [missed, request] });
        await render();
        const restored = fixture.componentInstance.notifications();
        expect(restored.map((notification) => notification.id)).toEqual(['missed', 'request']);
        expect(restored.find((notification) => notification.id === 'request')).toMatchObject({
            isRead: true,
            _resolved: true,
            _resolvedText: 'Approved as VIEWER',
        });
        expect(host.querySelector('.notification-item')?.textContent).toContain('Missed requester');
        expect(host.querySelector('.resolved-badge')?.textContent).toContain('Approved as VIEWER');
        expect(service.unreadCount()).toBe(1);
        service.newNotification$.next(missed);
        fixture.detectChanges();
        expect(
            fixture.componentInstance.notifications().map((notification) => notification.id),
        ).toEqual(['missed', 'request']);
    });
});
