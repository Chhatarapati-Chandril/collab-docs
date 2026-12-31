import { provideHttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import type { io } from 'socket.io-client';
import { SOCKET_FACTORY } from './socket-factory';
import * as Y from 'yjs';
import {
    Awareness,
    applyAwarenessUpdate,
    encodeAwarenessUpdate,
    removeAwarenessStates,
} from 'y-protocols/awareness';
import { Auth } from './auth';
import { Collab } from './collab';
import { Maintenance, MAINTENANCE_HEADER } from './maintenance';
import { Notifications } from './notifications';
import { REPORT_HTTP_ERROR_LOCALLY } from '../utils/http-error.util';
import { environment } from '../../../environments/environment';
import { AppNotification } from '../models/notification.model';

function notice(id: string, isRead = false): AppNotification {
    return {
        id,
        type: 'PERMISSION_CHANGED',
        docId: 'doc',
        fromUserId: 'peer',
        toUserId: 'user',
        isRead,
        meta: null,
        createdAt: '2026-01-01T00:00:00Z',
        document: { id: 'doc', title: 'Synthetic document' },
        fromUser: { id: 'peer', displayName: 'Peer', email: 'peer@example.invalid' },
    };
}

function token(exp: number): string {
    return `header.${btoa(JSON.stringify({ exp }))}.signature`;
}

type Handshake = (callback: (credentials: Record<string, unknown>) => void) => void;

describe('Socket authentication on reconnect', () => {
    let http: HttpTestingController;
    let auth: Auth;
    let collab: Collab;
    let notifications: Notifications;
    const socketFactory = vi.fn<typeof io>();
    const sockets: {
        handshake: Handshake;
        disconnect: ReturnType<typeof vi.fn>;
        connect: ReturnType<typeof vi.fn>;
        emit: ReturnType<typeof vi.fn>;
        removeAllListeners: ReturnType<typeof vi.fn>;
        handlers: Map<string, (...args: unknown[]) => void>;
    }[] = [];
    const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
    const fresh = token(Math.floor(Date.now() / 1000) + 900);

    beforeEach(async () => {
        vi.clearAllMocks();
        sockets.length = 0;
        socketFactory.mockImplementation((...args: unknown[]) => {
            const options = args[1] as { auth: Handshake };
            const handlers = new Map<string, (...args: unknown[]) => void>();
            const disconnect = vi.fn();
            const connect = vi.fn();
            const emit = vi.fn();
            const removeAllListeners = vi.fn(() => handlers.clear());
            sockets.push({
                handshake: options.auth,
                disconnect,
                connect,
                handlers,
                emit,
                removeAllListeners,
            });
            const fake = {
                on: (event: string, handler: (...args: unknown[]) => void) =>
                    handlers.set(event, handler),
                emit,
                get volatile() {
                    return fake;
                },
                removeAllListeners,
                connect,
                disconnect,
                connected: true,
                timeout: () => fake,
            };
            return fake as unknown as ReturnType<typeof io>;
        });
        TestBed.configureTestingModule({
            providers: [
                provideHttpClient(),
                provideHttpClientTesting(),
                { provide: SOCKET_FACTORY, useValue: socketFactory },
            ],
        });
        auth = TestBed.inject(Auth);
        http = TestBed.inject(HttpTestingController);
        collab = TestBed.inject(Collab);
        notifications = TestBed.inject(Notifications);
        const login = auth.googleLogin('fixture');
        http.expectOne(`${environment.apiUrl}/auth/google`).flush({
            data: { accessToken: token(Math.floor(Date.now() / 1000) - 5), user: { id: 'user' } },
        });
        await login;
    });

    afterEach(() => {
        collab.disconnect();
        notifications.disconnectSocket();
        try {
            http.verify();
        } finally {
            TestBed.resetTestingModule();
        }
    });

    it('reconnects both namespaces with one refreshed token and no duplicate notification socket', async () => {
        collab.connect('doc');
        notifications.connectSocket(auth.accessToken!);
        const docs = vi.fn();
        const user = vi.fn();
        sockets[0].handshake(docs);
        sockets[1].handshake(user);
        http.expectOne(`${environment.apiUrl}/auth/refresh`).flush({
            data: { accessToken: fresh },
        });
        http.expectOne(`${environment.apiUrl}/users/me`).flush({ data: { id: 'user' } });
        await turn();
        expect(docs).toHaveBeenCalledWith({ token: fresh, docId: 'doc' });
        expect(user).toHaveBeenCalledWith({ token: fresh });
        notifications.connectSocket(fresh);
        expect(socketFactory).toHaveBeenCalledTimes(2);
        sockets[1].handshake(user);
        await turn();
        expect(user).toHaveBeenCalledTimes(2);
        http.expectNone(`${environment.apiUrl}/auth/refresh`);
    });

    it('does not complete a disconnected socket handshake after refresh', async () => {
        collab.connect('doc');
        notifications.connectSocket(auth.accessToken!);
        const docs = vi.fn();
        const user = vi.fn();
        sockets[0].handshake(docs);
        sockets[1].handshake(user);
        const pending = http.expectOne(`${environment.apiUrl}/auth/refresh`);
        collab.disconnect();
        notifications.disconnectSocket();
        pending.flush({ data: { accessToken: fresh } });
        http.expectOne(`${environment.apiUrl}/users/me`).flush({ data: { id: 'user' } });
        await turn();
        expect(docs).not.toHaveBeenCalled();
        expect(user).not.toHaveBeenCalled();
    });
    it('retries an explicit auth rejection once, not a revoked document', async () => {
        collab.connect('doc');
        notifications.connectSocket(auth.accessToken!);
        const docs = vi.fn();
        const user = vi.fn();
        sockets[0].handshake(docs);
        sockets[1].handshake(user);
        http.expectOne(`${environment.apiUrl}/auth/refresh`).flush({
            data: { accessToken: fresh },
        });
        http.expectOne(`${environment.apiUrl}/users/me`).flush({ data: { id: 'user' } });
        await turn();
        sockets[0].handlers.get('error')!({ message: 'Invalid or expired token' });
        sockets[0].handlers.get('disconnect')!('io server disconnect');
        sockets[1].handlers.get('disconnect')!('io server disconnect');
        const newer = token(Math.floor(Date.now() / 1000) + 1800);
        http.expectOne(`${environment.apiUrl}/auth/refresh`).flush({
            data: { accessToken: newer },
        });
        http.expectOne(`${environment.apiUrl}/users/me`).flush({ data: { id: 'user' } });
        await turn();
        expect(sockets[0].connect).toHaveBeenCalledTimes(2);
        expect(sockets[1].connect).toHaveBeenCalledTimes(2);
        sockets[0].handshake(docs);
        sockets[1].handshake(user);
        await turn();
        sockets[0].handlers.get('error')!({ message: 'Invalid or expired token' });
        sockets[0].handlers.get('disconnect')!('io server disconnect');
        sockets[1].handlers.get('disconnect')!('io server disconnect');
        http.expectNone(`${environment.apiUrl}/auth/refresh`);
        sockets[0].handlers.get('access-revoked')!({ message: 'revoked' });
        expect(sockets[0].disconnect).toHaveBeenCalled();
        expect(sockets[0].connect).toHaveBeenCalledTimes(2);
    });
    it('keeps unacknowledged Yjs edits through transient authorization failure and replays after authorized sync', async () => {
        vi.useFakeTimers();
        const local = collab.connect('synthetic');
        const socket = sockets[0];
        const remote = new Y.Doc();
        try {
            const initial = Y.encodeStateAsUpdate(remote);
            socket.handlers.get('connect')!();
            socket.handlers.get('sync')!(initial);
            socket.handlers.get('session')!({ role: 'OWNER', isAnonymous: false });
            local.getText('body').insert(0, 'pending');
            expect(collab.hasPendingChanges()).toBe(true);
            socket.handlers.get('access-unavailable')!({ message: 'Temporarily unavailable' });
            socket.handlers.get('disconnect')!('io server disconnect');
            expect(collab.accessRevoked()).toBe(false);
            expect(collab.canEdit()).toBe(false);
            expect(local.getText('body').toString()).toBe('pending');
            const before = socket.emit.mock.calls.filter((x) => x[0] === 'update').length;
            await vi.advanceTimersByTimeAsync(1000);
            expect(socket.connect).toHaveBeenCalledTimes(2);
            socket.handlers.get('connect')!();
            socket.handlers.get('sync')!(initial);
            expect(socket.emit.mock.calls.filter((x) => x[0] === 'update').length).toBe(before);
            socket.handlers.get('session')!({ role: 'OWNER', isAnonymous: false });
            const replay = socket.emit.mock.calls.filter((x) => x[0] === 'update').at(-1)!;
            Y.applyUpdate(remote, replay[1] as Uint8Array);
            expect(remote.getText('body').toString()).toBe('pending');
            expect(collab.hasPendingChanges()).toBe(true);
            const ack = replay[2] as (error: Error | null, accepted: boolean) => void;
            ack(null, true);
            expect(collab.hasPendingChanges()).toBe(false);
            expect(collab.status()).toBe('connected');
            socket.handlers.get('access-revoked')!({ message: 'revoked' });
            await vi.advanceTimersByTimeAsync(60000);
            expect(socket.connect).toHaveBeenCalledTimes(2);
            expect(collab.accessRevoked()).toBe(true);
        } finally {
            remote.destroy();
            vi.useRealTimers();
        }
    });
    it('applies remote Yjs updates idempotently without echoing them to the server', () => {
        const local = collab.connect('synthetic');
        const socket = sockets[0];
        const remote = new Y.Doc();
        try {
            remote.getText('body').insert(0, 'initial');
            socket.handlers.get('connect')!();
            socket.handlers.get('sync')!(Y.encodeStateAsUpdate(remote));
            expect(collab.status()).toBe('connecting');
            socket.handlers.get('session')!({ role: 'EDITOR', isAnonymous: false });
            expect(collab.status()).toBe('connected');
            expect(local.getText('body').toString()).toBe('initial');
            const vector = Y.encodeStateVector(remote);
            remote.getText('body').insert(7, ' plus');
            const update = Y.encodeStateAsUpdate(remote, vector);
            socket.handlers.get('update')!(update);
            socket.handlers.get('update')!(update);
            expect(local.getText('body').toString()).toBe('initial plus');
            expect(socket.emit.mock.calls.filter((call) => call[0] === 'update')).toHaveLength(0);
            expect(collab.hasPendingChanges()).toBe(false);
        } finally {
            remote.destroy();
        }
    });

    it('never sends local Yjs updates from a viewer and stops reconnect after document deletion', async () => {
        vi.useFakeTimers();
        const local = collab.connect('synthetic');
        const socket = sockets[0];
        const remote = new Y.Doc();
        try {
            socket.handlers.get('connect')!();
            socket.handlers.get('session')!({ role: 'VIEWER', isAnonymous: false });
            socket.handlers.get('sync')!(Y.encodeStateAsUpdate(remote));
            expect(collab.canEdit()).toBe(false);
            local.getText('body').insert(0, 'must not leave this tab');
            expect(socket.emit.mock.calls.filter((call) => call[0] === 'update')).toHaveLength(0);
            socket.handlers.get('document-deleted')!({ message: 'Deleted' });
            socket.handlers.get('disconnect')!('io server disconnect');
            expect(collab.documentDeleted()).toBe(true);
            expect(collab.canEdit()).toBe(false);
            await vi.advanceTimersByTimeAsync(60000);
            expect(socket.connect).toHaveBeenCalledTimes(1);
            expect(socket.disconnect).toHaveBeenCalled();
        } finally {
            remote.destroy();
            vi.useRealTimers();
        }
    });

    it('retains pending local revisions when an acknowledgement is lost and replays idempotently', async () => {
        vi.useFakeTimers();
        const local = collab.connect('synthetic');
        const socket = sockets[0];
        const remote = new Y.Doc();
        try {
            socket.handlers.get('connect')!();
            socket.handlers.get('sync')!(Y.encodeStateAsUpdate(remote));
            socket.handlers.get('session')!({ role: 'EDITOR', isAnonymous: false });
            local.getText('body').insert(0, 'once');
            const sent = socket.emit.mock.calls.filter((call) => call[0] === 'update').at(-1)!;
            // The server accepted the operation but its acknowledgement was lost.
            Y.applyUpdate(remote, sent[1] as Uint8Array);
            (sent[2] as (error: Error, accepted: boolean) => void)(new Error('timeout'), false);
            expect(collab.hasPendingChanges()).toBe(true);
            expect(collab.status()).toBe('disconnected');
            await vi.advanceTimersByTimeAsync(1000);
            socket.handlers.get('connect')!();
            socket.handlers.get('sync')!(Y.encodeStateAsUpdate(remote));
            socket.handlers.get('session')!({ role: 'EDITOR', isAnonymous: false });
            const replay = socket.emit.mock.calls.filter((call) => call[0] === 'update').at(-1)!;
            Y.applyUpdate(remote, replay[1] as Uint8Array);
            expect(remote.getText('body').toString()).toBe('once');
            (replay[2] as (error: null, accepted: boolean) => void)(null, true);
            expect(collab.hasPendingChanges()).toBe(false);
            expect(collab.status()).toBe('connected');
        } finally {
            remote.destroy();
            vi.useRealTimers();
        }
    });
    it('pauses transport during confirmed maintenance and replays local edits without destroying the Y.Doc', async () => {
        const maintenance = TestBed.inject(Maintenance);
        const local = collab.connect('fixture-maintenance');
        const socket = sockets[0];
        const remote = new Y.Doc();
        try {
            TestBed.tick();
            socket.handlers.get('connect')!();
            socket.handlers.get('sync')!(Y.encodeStateAsUpdate(remote));
            socket.handlers.get('session')!({ role: 'OWNER', isAnonymous: false });
            local.getText('body').insert(0, 'pending');
            expect(collab.hasPendingChanges()).toBe(true);
            const before = socket.emit.mock.calls.filter((call) => call[0] === 'update').length;
            maintenance.observeError(
                new HttpErrorResponse({
                    status: 503,
                    headers: new HttpHeaders({ [MAINTENANCE_HEADER]: 'true' }),
                }),
            );
            TestBed.tick();
            expect(collab.canEdit()).toBe(false);
            expect(collab.ready()).toBe(false);
            expect(socket.disconnect).toHaveBeenCalledTimes(1);
            expect(local.getText('body').toString()).toBe('pending');
            expect(collab.hasPendingChanges()).toBe(true);
            socket.handshake(vi.fn());
            http.expectNone(`${environment.apiUrl}/auth/refresh`);
            expect(socket.connect).toHaveBeenCalledTimes(1);
            local.getText('body').insert(7, ' held locally');
            expect(socket.emit.mock.calls.filter((call) => call[0] === 'update')).toHaveLength(
                before,
            );
            const check = maintenance.retry();
            http.expectOne(`${environment.apiUrl}/health/live`).flush(
                {},
                { headers: { [MAINTENANCE_HEADER]: 'false' } },
            );
            await check;
            TestBed.tick();
            expect(socket.connect).toHaveBeenCalledTimes(2);
            expect(collab.connect('fixture-maintenance')).toBe(local);
            socket.handlers.get('connect')!();
            socket.handlers.get('sync')!(Y.encodeStateAsUpdate(remote));
            socket.handlers.get('session')!({ role: 'OWNER', isAnonymous: false });
            const replay = socket.emit.mock.calls.filter((call) => call[0] === 'update').at(-1)!;
            Y.applyUpdate(remote, replay[1] as Uint8Array);
            expect(remote.getText('body').toString()).toBe('pending held locally');
            expect(collab.ready()).toBe(false);
            (replay[2] as (error: null, accepted: boolean) => void)(null, true);
            expect(collab.hasPendingChanges()).toBe(false);
            expect(collab.ready()).toBe(true);
        } finally {
            remote.destroy();
        }
    });
    it('requires both synchronized state and authorized session on every connection', () => {
        collab.connect('doc');
        const handlers = sockets[0].handlers;
        handlers.get('connect')!();
        expect(collab.ready()).toBe(false);
        handlers.get('session')!({ role: 'EDITOR', isAnonymous: false });
        expect(collab.ready()).toBe(false);
        const remote = new Y.Doc();
        handlers.get('sync')!(Y.encodeStateAsUpdate(remote));
        remote.destroy();
        expect(collab.ready()).toBe(true);
        expect(collab.canEdit()).toBe(true);
        handlers.get('session')!({ role: 'VIEWER', isAnonymous: false });
        expect(collab.canEdit()).toBe(false);
        handlers.get('disconnect')!('transport close');
        expect(collab.ready()).toBe(false);
        handlers.get('connect')!();
        expect(collab.ready()).toBe(false);
        const next = new Y.Doc();
        handlers.get('sync')!(Y.encodeStateAsUpdate(next));
        next.destroy();
        expect(collab.ready()).toBe(false);
        handlers.get('session')!({ role: 'EDITOR', isAnonymous: false });
        expect(collab.ready()).toBe(true);
        handlers.get('access-revoked')!({ message: 'revoked' });
        expect(collab.ready()).toBe(false);
    });
    it('only announces the latest local presence after admission and never relays a remote timeout', () => {
        const local = collab.connect('presence');
        const socket = sockets[0];
        const awareness = collab.getAwareness()!;
        const remote = new Y.Doc();
        const peer = new Awareness(remote);
        const observerDoc = new Y.Doc();
        const observer = new Awareness(observerDoc);
        const packets = () =>
            socket.emit.mock.calls.filter((call) => call[0] === 'awareness-update');
        try {
            // An identity/cursor change during handshake is not a room event.
            awareness.setLocalStateField('cursor', { index: 1 });
            expect(packets()).toHaveLength(0);
            socket.handlers.get('connect')!();
            socket.handlers.get('session')!({ role: 'OWNER', isAnonymous: false });
            awareness.setLocalStateField('cursor', { index: 2 });
            expect(packets()).toHaveLength(0);
            socket.handlers.get('sync')!(Y.encodeStateAsUpdate(remote));
            expect(packets()).toHaveLength(1);
            applyAwarenessUpdate(observer, packets()[0][1] as Uint8Array, 'fixture');
            expect(observer.getStates().get(local.clientID)?.['cursor']).toEqual({ index: 2 });

            peer.setLocalStateField('user', { name: 'Peer' });
            socket.handlers.get('awareness-update')!(
                encodeAwarenessUpdate(peer, [remote.clientID]),
            );
            expect(awareness.getStates().get(remote.clientID)?.['user']).toEqual({ name: 'Peer' });
            removeAwarenessStates(awareness, [remote.clientID], 'timeout');
            expect(packets()).toHaveLength(1);

            awareness.setLocalStateField('cursor', { index: 3 });
            expect(packets()).toHaveLength(2);
            peer.setLocalStateField('user', { name: 'Peer again' });
            socket.handlers.get('awareness-update')!(
                encodeAwarenessUpdate(peer, [remote.clientID]),
            );
            expect(awareness.getStates().has(remote.clientID)).toBe(true);
            socket.handlers.get('disconnect')!('transport close');
            expect(awareness.getStates().has(remote.clientID)).toBe(false);
            awareness.setLocalStateField('cursor', { index: 4 });
            awareness.setLocalStateField('cursor', { index: 5 });
            expect(packets()).toHaveLength(2);
            socket.handlers.get('connect')!();
            socket.handlers.get('sync')!(Y.encodeStateAsUpdate(remote));
            socket.handlers.get('session')!({ role: 'OWNER', isAnonymous: false });
            expect(packets()).toHaveLength(3);
            applyAwarenessUpdate(observer, packets()[2][1] as Uint8Array, 'fixture');
            expect(observer.getStates().get(local.clientID)?.['cursor']).toEqual({ index: 5 });
        } finally {
            remote.destroy();
            observerDoc.destroy();
        }
    });

    it('cannot let a retired document socket alter the replacement document or its status', () => {
        collab.connect('old');
        const old = sockets[0];
        const late = new Map(old.handlers);
        const next = collab.connect('new');
        const socket = sockets[1];
        const remote = new Y.Doc();
        try {
            socket.handlers.get('connect')!();
            socket.handlers.get('sync')!(Y.encodeStateAsUpdate(remote));
            socket.handlers.get('session')!({ role: 'OWNER', isAnonymous: false });
            remote.getText('body').insert(0, 'old-world');
            late.get('sync')!(Y.encodeStateAsUpdate(remote));
            late.get('session')!({ role: 'VIEWER', isAnonymous: true });
            late.get('access-revoked')!({ message: 'old revocation' });
            late.get('disconnect')!('transport close');
            expect(collab.ready()).toBe(true);
            expect(collab.role()).toBe('OWNER');
            expect(collab.accessRevoked()).toBe(false);
            expect(next.getText('body').toString()).toBe('');
            expect(old.removeAllListeners).toHaveBeenCalledTimes(1);
        } finally {
            remote.destroy();
        }
    });

    it('does not complete a superseded handshake with the same socket after shared refresh', async () => {
        collab.connect('doc');
        const socket = sockets[0];
        const stale = vi.fn();
        const live = vi.fn();
        socket.handshake(stale);
        socket.handshake(live);
        http.expectOne(`${environment.apiUrl}/auth/refresh`).flush({
            data: { accessToken: fresh },
        });
        http.expectOne(`${environment.apiUrl}/users/me`).flush({ data: { id: 'user' } });
        await turn();
        expect(stale).not.toHaveBeenCalled();
        expect(live).toHaveBeenCalledExactlyOnceWith({ token: fresh, docId: 'doc' });
    });

    it('does not reset the document retry backoff until pending edits are accepted', async () => {
        vi.useFakeTimers();
        const local = collab.connect('backoff');
        const socket = sockets[0];
        const remote = new Y.Doc();
        const join = () => {
            socket.handlers.get('connect')!();
            socket.handlers.get('sync')!(Y.encodeStateAsUpdate(remote));
            socket.handlers.get('session')!({ role: 'EDITOR', isAnonymous: false });
        };
        const lastAck = () =>
            socket.emit.mock.calls.filter((call) => call[0] === 'update').at(-1)![2] as (
                error: Error | null,
                accepted: boolean,
            ) => void;
        try {
            join();
            local.getText('body').insert(0, 'pending');
            lastAck()(new Error('timeout'), false);
            await vi.advanceTimersByTimeAsync(1000);
            expect(socket.connect).toHaveBeenCalledTimes(2);
            join();
            lastAck()(null, false);
            expect(collab.hasPendingChanges()).toBe(true);
            await vi.advanceTimersByTimeAsync(1999);
            expect(socket.connect).toHaveBeenCalledTimes(2);
            await vi.advanceTimersByTimeAsync(1);
            expect(socket.connect).toHaveBeenCalledTimes(3);
            join();
            lastAck()(null, true);
            expect(collab.ready()).toBe(true);
            local.getText('body').insert(7, ' more');
            lastAck()(new Error('timeout'), false);
            await vi.advanceTimersByTimeAsync(999);
            expect(socket.connect).toHaveBeenCalledTimes(3);
            await vi.advanceTimersByTimeAsync(1);
            expect(socket.connect).toHaveBeenCalledTimes(4);
        } finally {
            remote.destroy();
            vi.useRealTimers();
        }
    });
    it('tears down a document when a different account replaces the active session', async () => {
        TestBed.tick();
        collab.connect('user-one');
        const socket = sockets[0];
        const late = new Map(socket.handlers);
        const login = auth.googleLogin('replacement');
        http.expectOne(`${environment.apiUrl}/auth/google`).flush({
            data: { accessToken: fresh, user: { id: 'user-two' } },
        });
        await login;
        TestBed.tick();
        expect(socket.disconnect).toHaveBeenCalledTimes(1);
        expect(socket.removeAllListeners).toHaveBeenCalledTimes(1);
        expect(collab.getAwareness()).toBeNull();
        late.get('session')!({ role: 'OWNER', isAnonymous: false });
        expect(collab.role()).toBeNull();
        expect(collab.ready()).toBe(false);
    });

    it('ignores superseded notification authentication and notifications from a retired account', async () => {
        notifications.connectSocket(auth.accessToken!);
        const old = sockets[0];
        const obsolete = vi.fn();
        const active = vi.fn();
        old.handshake(obsolete);
        old.handshake(active);
        http.expectOne(`${environment.apiUrl}/auth/refresh`).flush({
            data: { accessToken: fresh },
        });
        http.expectOne(`${environment.apiUrl}/users/me`).flush({ data: { id: 'user' } });
        await turn();
        expect(obsolete).not.toHaveBeenCalled();
        expect(active).toHaveBeenCalledExactlyOnceWith({ token: fresh });
        const late = old.handlers.get('notification')!;

        const login = auth.googleLogin('replacement');
        http.expectOne(`${environment.apiUrl}/auth/google`).flush({
            data: {
                accessToken: token(Math.floor(Date.now() / 1000) + 1800),
                user: { id: 'user-two' },
            },
        });
        await login;
        notifications.connectSocket(auth.accessToken!);
        expect(sockets).toHaveLength(2);
        expect(old.removeAllListeners).toHaveBeenCalledTimes(1);
        expect(old.disconnect).toHaveBeenCalledTimes(1);
        const notice = { id: 'late', type: 'PERMISSION_CHANGED', isRead: false };
        late(notice);
        expect(notifications.unreadCount()).toBe(0);
        sockets[1].handlers.get('notification')!(notice);
        expect(notifications.unreadCount()).toBe(1);
    });
    it('retries a transient notification token-refresh failure without requiring an app reload or new token signal', async () => {
        vi.useFakeTimers();
        try {
            const existing = auth.accessToken;
            notifications.connectSocket(existing!);
            const socket = sockets[0];
            socket.handshake(vi.fn());
            http.expectOne(`${environment.apiUrl}/auth/refresh`).flush(
                {},
                { status: 503, statusText: 'Temporary database outage' },
            );
            await vi.advanceTimersByTimeAsync(0);
            expect(auth.accessToken).toBe(existing);
            expect(socket.connect).toHaveBeenCalledTimes(1);

            await vi.advanceTimersByTimeAsync(999);
            expect(socket.connect).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(1);
            expect(socket.connect).toHaveBeenCalledTimes(2);
            const next = vi.fn();
            socket.handshake(next);
            http.expectOne(`${environment.apiUrl}/auth/refresh`).flush(
                {},
                { status: 429, statusText: 'Retry later' },
            );
            await vi.advanceTimersByTimeAsync(0);
            await vi.advanceTimersByTimeAsync(1999);
            expect(socket.connect).toHaveBeenCalledTimes(2);
            await vi.advanceTimersByTimeAsync(1);
            expect(socket.connect).toHaveBeenCalledTimes(3);

            socket.handshake(next);
            http.expectOne(`${environment.apiUrl}/auth/refresh`).flush({
                data: { accessToken: fresh },
            });
            http.expectOne(`${environment.apiUrl}/users/me`).flush({ data: { id: 'user' } });
            await vi.advanceTimersByTimeAsync(0);
            expect(next).toHaveBeenCalledExactlyOnceWith({ token: fresh });
            socket.handlers.get('connect')!();
            const request = http.expectOne(`${environment.apiUrl}/notifications`);
            request.flush({ data: [notice('missed')] });
            await vi.advanceTimersByTimeAsync(0);
            expect(notifications.unreadCount()).toBe(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('reconciles missed unread notifications after a transport reconnect', async () => {
        notifications.connectSocket(auth.accessToken!);
        const socket = sockets[0];
        const initial = notifications.getNotifications();
        http.expectOne(`${environment.apiUrl}/notifications`).flush({ data: [notice('first')] });
        await initial;
        expect(notifications.unreadCount()).toBe(1);
        socket.handlers.get('connect')?.();
        socket.handlers.get('disconnect')!('transport close');
        socket.handlers.get('connect')?.();
        http.expectOne(`${environment.apiUrl}/notifications`).flush({
            data: [notice('missed'), notice('first')],
        });
        await turn();
        expect(notifications.unreadCount()).toBe(2);
    });

    it('does not overwrite concurrent live or acknowledged read changes with an older unread snapshot', async () => {
        const initial = notifications.getNotifications();
        http.expectOne(`${environment.apiUrl}/notifications`).flush({ data: [notice('first')] });
        await initial;
        notifications.connectSocket(auth.accessToken!);
        const snapshot = notifications.getNotifications();
        const request = http.expectOne(`${environment.apiUrl}/notifications`);
        sockets[0].handlers.get('notification')!(notice('live'));
        const marking = notifications.markAsRead('first');
        const markingRequest = http.expectOne(`${environment.apiUrl}/notifications/first/read`);
        expect(markingRequest.request.context.get(REPORT_HTTP_ERROR_LOCALLY)).toBe(true);
        markingRequest.flush({
            data: notice('first', true),
        });
        await marking;
        request.flush({ data: [notice('first')] });
        expect(await snapshot).toEqual([notice('live'), notice('first', true)]);
        expect(notifications.unreadCount()).toBe(1);
        sockets[0].handlers.get('notification')!(notice('live'));
        expect(notifications.unreadCount()).toBe(1);
    });
    it('cancels a scheduled notification retry during maintenance', async () => {
        vi.useFakeTimers();
        try {
            TestBed.tick();
            notifications.connectSocket(auth.accessToken!);
            const socket = sockets[0];
            socket.handshake(vi.fn());
            http.expectOne(`${environment.apiUrl}/auth/refresh`).flush(
                {},
                { status: 503, statusText: 'Temporary outage' },
            );
            await vi.advanceTimersByTimeAsync(0);
            const maintenance = TestBed.inject(Maintenance);
            maintenance.observeError(
                new HttpErrorResponse({
                    status: 503,
                    headers: new HttpHeaders({ [MAINTENANCE_HEADER]: 'true' }),
                }),
            );
            TestBed.tick();
            await vi.advanceTimersByTimeAsync(60000);
            expect(socket.connect).toHaveBeenCalledTimes(1);
            expect(socket.removeAllListeners).toHaveBeenCalledTimes(1);
            http.expectNone(`${environment.apiUrl}/auth/refresh`);
        } finally {
            vi.useRealTimers();
        }
    });

    it('does not retry a terminal notification refresh rejection or retain the old account badge', async () => {
        vi.useFakeTimers();
        try {
            TestBed.tick();
            notifications.connectSocket(auth.accessToken!);
            const socket = sockets[0];
            socket.handlers.get('notification')!(notice('old-account'));
            expect(notifications.unreadCount()).toBe(1);
            socket.handshake(vi.fn());
            http.expectOne(`${environment.apiUrl}/auth/refresh`).flush(
                {},
                { status: 401, statusText: 'Expired refresh session' },
            );
            await vi.advanceTimersByTimeAsync(0);
            TestBed.tick();
            expect(auth.accessToken).toBeNull();
            expect(notifications.unreadCount()).toBe(0);
            expect(socket.removeAllListeners).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(60000);
            expect(socket.connect).toHaveBeenCalledTimes(1);
            http.expectNone(`${environment.apiUrl}/auth/refresh`);
        } finally {
            vi.useRealTimers();
        }
    });

    it('retains the previous unread badge and retries a transient reconnect snapshot on the live socket', async () => {
        vi.useFakeTimers();
        const recovered = vi.fn();
        const subscription = notifications.recoveredNotifications$.subscribe(recovered);
        try {
            const initial = notifications.getNotifications();
            // Two simultaneous UI requests use one authenticated snapshot.
            expect(notifications.getNotifications()).toBe(initial);
            http.expectOne(`${environment.apiUrl}/notifications`).flush({
                data: [notice('first')],
            });
            await initial;
            notifications.connectSocket(auth.accessToken!);
            const socket = sockets[0];
            socket.handlers.get('connect')!();
            socket.handlers.get('disconnect')!('transport close');
            socket.handlers.get('connect')!();
            http.expectOne(`${environment.apiUrl}/notifications`).flush(
                {},
                { status: 503, statusText: 'Unavailable' },
            );
            await vi.advanceTimersByTimeAsync(0);
            expect(notifications.unreadCount()).toBe(1);
            expect(recovered).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(999);
            http.expectNone(`${environment.apiUrl}/notifications`);
            await vi.advanceTimersByTimeAsync(1);
            const snapshot = [notice('missed'), notice('first')];
            http.expectOne(`${environment.apiUrl}/notifications`).flush({ data: snapshot });
            await vi.advanceTimersByTimeAsync(0);
            expect(notifications.unreadCount()).toBe(2);
            expect(recovered).toHaveBeenCalledExactlyOnceWith(snapshot);
            expect(socket.connect).toHaveBeenCalledTimes(1); // transport unaffected
        } finally {
            subscription.unsubscribe();
            vi.useRealTimers();
        }
    });

    it('never publishes unread data from an in-flight list belonging to a retired account', async () => {
        TestBed.tick();
        const pending = notifications.getNotifications();
        const request = http.expectOne(`${environment.apiUrl}/notifications`);
        const rejected = expect(pending).rejects.toThrow('Session changed');
        const login = auth.googleLogin('another-user');
        http.expectOne(`${environment.apiUrl}/auth/google`).flush({
            data: { accessToken: fresh, user: { id: 'replacement' } },
        });
        await login;
        TestBed.tick();
        request.flush({ data: [notice('private-previous-account')] });
        await rejected;
        expect(notifications.unreadCount()).toBe(0);
        const freshList = notifications.getNotifications();
        http.expectOne(`${environment.apiUrl}/notifications`).flush({
            data: [notice('replacement')],
        });
        await freshList;
        expect(notifications.unreadCount()).toBe(1);
    });
});
