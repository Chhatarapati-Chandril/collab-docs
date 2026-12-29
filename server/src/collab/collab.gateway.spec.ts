import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Permission } from '@prisma/client';
import * as Y from 'yjs';
import { CollabGateway } from './collab.gateway';
import { CollabService } from './collab.service';

describe('CollabGateway session admission', () => {
    const jwt = new JwtService();
    const config = new ConfigService({ JWT_ACCESS_SECRET: 'fixture-access-secret' });
    const token = jwt.sign(
        { sub: 'owner', email: 'owner@example.invalid' },
        {
            secret: 'fixture-access-secret',
        },
    );
    let gateway: CollabGateway;
    let doc: Y.Doc;
    const authorize = jest.fn();
    const load = jest.fn();

    function client(auth: Record<string, unknown> = { token, docId: 'doc' }) {
        const socket = {
            id: 'synthetic',
            connected: true,
            handshake: { auth, headers: {}, query: {} },
            data: {},
            join: jest.fn(),
            emit: jest.fn<void, [string, ...unknown[]]>(),
            disconnect: jest.fn(),
            to: jest.fn(),
        };
        return {
            socket,
            typed: socket as unknown as Parameters<CollabGateway['handleConnection']>[0],
        };
    }

    beforeEach(() => {
        jest.resetAllMocks();
        jest.useFakeTimers();
        doc = new Y.Doc();
        doc.getText('body').insert(0, 'fixture content');
        authorize.mockResolvedValue({ role: Permission.OWNER, isAnonymous: false });
        load.mockResolvedValue(doc);
        gateway = new CollabGateway(
            jwt,
            {
                authorizeUserForDocument: authorize,
                getOrCreateDoc: load,
            } as unknown as CollabService,
            config,
        );
    });

    afterEach(() => {
        doc.destroy();
        jest.clearAllTimers();
        jest.useRealTimers();
    });

    it.each([
        ['non-string document ID', { token, docId: ['multiple'] }, 'Document ID is required'],
        ['missing token', { docId: 'doc' }, 'Authentication token is required'],
        ['invalid token', { token: 'invalid', docId: 'doc' }, 'Invalid or expired token'],
    ])('rejects %s before DB access', async (_case, auth, message) => {
        const { socket, typed } = client(auth);
        await gateway.handleConnection(typed);
        expect(socket.emit).toHaveBeenCalledWith('error', { message });
        expect(socket.disconnect).toHaveBeenCalledWith(true);
        expect(authorize).not.toHaveBeenCalled();
        expect(load).not.toHaveBeenCalled();
        expect(socket.join).not.toHaveBeenCalled();
    });

    it('admits only the updated permission and emits sync before session', async () => {
        authorize
            .mockResolvedValueOnce({ role: Permission.EDITOR, isAnonymous: false })
            .mockResolvedValueOnce({ role: Permission.VIEWER, isAnonymous: true });
        const { socket, typed } = client();
        await gateway.handleConnection(typed);
        expect(authorize).toHaveBeenCalledTimes(2);
        expect(socket.join).toHaveBeenCalledTimes(1);
        expect(socket.join).toHaveBeenCalledWith('doc');
        expect(socket.emit.mock.calls.map(([event]) => event)).toEqual(['sync', 'session']);
        expect(socket.emit).toHaveBeenLastCalledWith('session', {
            role: Permission.VIEWER,
            isAnonymous: true,
        });
        expect(typed.data.ready).toBe(true);
    });

    it('does not hydrate denied or disconnected clients', async () => {
        const denied = client();
        authorize.mockRejectedValueOnce(new UnauthorizedException());
        await gateway.handleConnection(denied.typed);
        expect(denied.socket.emit).toHaveBeenCalledWith('access-revoked', expect.anything());
        const disconnected = client();
        authorize.mockImplementationOnce(() => {
            disconnected.socket.connected = false;
            return Promise.resolve({ role: Permission.OWNER, isAnonymous: false });
        });
        await gateway.handleConnection(disconnected.typed);
        expect(disconnected.socket.join).not.toHaveBeenCalled();
        expect(disconnected.socket.emit).not.toHaveBeenCalled();
        expect(load).not.toHaveBeenCalled();
    });

    it('distinguishes transient final authorization failure from terminal revocation', async () => {
        const { socket, typed } = client();
        authorize
            .mockResolvedValueOnce({ role: Permission.EDITOR, isAnonymous: false })
            .mockRejectedValueOnce(new Error('fixture database outage'));
        await gateway.handleConnection(typed);
        expect(socket.join).not.toHaveBeenCalled();
        expect(socket.emit.mock.calls.map(([event]) => event)).toEqual(['access-unavailable']);
        expect(socket.disconnect).toHaveBeenCalledWith(true);
    });
});
