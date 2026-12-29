import { provideHttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import type { io } from 'socket.io-client';
import { SOCKET_FACTORY } from './socket-factory';
import * as Y from 'yjs';
import { Auth } from './auth';
import { Collab } from './collab';
import { Maintenance, MAINTENANCE_HEADER } from './maintenance';
import { Notifications } from './notifications';
import { environment } from '../../../environments/environment';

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
            sockets.push({ handshake: options.auth, disconnect, connect, handlers, emit });
            const fake = {
                on: (event: string, handler: (...args: unknown[]) => void) =>
                    handlers.set(event, handler),
                emit,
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
});
