import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import type { io } from 'socket.io-client';
import { SOCKET_FACTORY } from './socket-factory';
import * as Y from 'yjs';
import { Auth } from './auth';
import { Collab } from './collab';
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
            sockets.push({ handshake: options.auth, disconnect, connect, handlers });
            return {
                on: (event: string, handler: (...args: unknown[]) => void) =>
                    handlers.set(event, handler),
                emit: vi.fn(),
                connect,
                disconnect,
            } as unknown as ReturnType<typeof io>;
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
