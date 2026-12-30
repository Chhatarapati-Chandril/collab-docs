import {
    ConnectedSocket,
    MessageBody,
    OnGatewayConnection,
    OnGatewayDisconnect,
    SubscribeMessage,
    WebSocketGateway,
    WebSocketServer,
} from '@nestjs/websockets';
import { ConfigService } from '@nestjs/config';
import {
    Logger,
    NotFoundException,
    ServiceUnavailableException,
    UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Namespace, Socket } from 'socket.io';
import * as Y from 'yjs';
import { Permission } from '@prisma/client';

import { JwtPayload } from '../auth/types/jwt-payload.type';
import { CollabService } from './collab.service';
import { CollabSocketData } from './types/collab-socket-data.type';
import { COLLAB_CONSTANTS } from '../common/constants/collab.constants';

type CollabSocket = Socket<any, any, any, CollabSocketData>;

@WebSocketGateway({
    namespace: '/docs',
    cors: {
        origin: process.env.CLIENT_URL || 'http://localhost:4200',
        credentials: true,
    },
})
export class CollabGateway implements OnGatewayConnection, OnGatewayDisconnect {
    @WebSocketServer()
    server!: Namespace;

    private readonly logger = new Logger(CollabGateway.name);
    private readonly pendingAdmissions = new Map<string, number>();

    constructor(
        private readonly jwtService: JwtService,
        private readonly collabService: CollabService,
        private readonly configService: ConfigService,
    ) {}

    public async handleConnection(client: CollabSocket): Promise<void> {
        try {
            const { userId, docId } = this.authenticateHandshake(client);
            await this.admitDocument(client, userId, docId);
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error);
            this.logger.error(`Connection refused for client ${client.id}: ${message}`);
            client.emit('error', { message });
            client.disconnect(true);
        }
    }

    private authenticateHandshake(client: CollabSocket): { userId: string; docId: string } {
        const header = client.handshake.headers.authorization;
        const token: unknown = client.handshake.auth?.token || header?.split(' ')[1];
        const docId: unknown = client.handshake.auth?.docId || client.handshake.query?.docId;
        if (typeof docId !== 'string' || !docId) {
            throw new UnauthorizedException('Document ID is required');
        }
        if (typeof token !== 'string' || !token) {
            throw new UnauthorizedException('Authentication token is required');
        }
        try {
            const payload = this.jwtService.verify<JwtPayload>(token, {
                secret: this.configService.getOrThrow<string>('JWT_ACCESS_SECRET'),
            });
            return { userId: payload.sub, docId };
        } catch (error: unknown) {
            this.logger.error(
                `JWT verification failed: ${error instanceof Error ? error.message : String(error)}`,
            );
            throw new UnauthorizedException('Invalid or expired token');
        }
    }

    private async admitDocument(
        client: CollabSocket,
        userId: string,
        docId: string,
    ): Promise<void> {
        let pinned = false;
        try {
            await this.collabService.authorizeUserForDocument(userId, docId);
            if (!client.connected) return;
            this.pendingAdmissions.set(docId, (this.pendingAdmissions.get(docId) ?? 0) + 1);
            pinned = true;

            // Keep the document warm while loading, but do not subscribe to broadcasts
            // or expose any write/session metadata until the final access check succeeds.
            const doc = await this.collabService.getOrCreateDoc(docId);
            const { role, isAnonymous } = await this.collabService.authorizeUserForDocument(
                userId,
                docId,
            );
            if (!client.connected) return;

            // The current in-memory Socket.IO adapter joins synchronously. Avoid an
            // unnecessary yield between joining, capturing the latest state and sync.
            const joined = client.join(docId);
            if (joined) await joined;
            if (!client.connected) return;

            client.data = {
                userId,
                docId,
                userRole: role,
                isAnonymousDoc: isAnonymous,
                accessRevoked: false,
                ready: true,
            };
            client.emit('sync', Buffer.from(Y.encodeStateAsUpdate(doc)));
            client.emit('session', { role, isAnonymous });
            this.logger.log(`User ${userId} successfully joined document ${docId} as ${role}`);
        } catch (error: unknown) {
            if (client.connected) this.handleAuthorizationFailure(client, docId, error);
        } finally {
            if (pinned) {
                const remaining = (this.pendingAdmissions.get(docId) ?? 1) - 1;
                if (remaining > 0) this.pendingAdmissions.set(docId, remaining);
                else this.pendingAdmissions.delete(docId);
                // Hydration can finish after a client disappears; unpin and arrange
                // the ordinary grace period even if no room disconnect occurred.
                if (!client.data.ready) this.scheduleCleanup(docId);
            }
        }
    }

    public handleDisconnect(client: CollabSocket): void {
        this.logger.log(`Client disconnected: ${client.id}`);
        const { docId, userId, ready } = client.data;
        client.data.ready = false;
        if (!docId || !userId || !ready) return;

        client.to(docId).emit('user-left', { userId });
        this.scheduleCleanup(docId);
    }

    private canEvict(docId: string): boolean {
        return !this.pendingAdmissions.has(docId) && !this.server.adapter.rooms.get(docId)?.size;
    }

    private scheduleCleanup(docId: string): void {
        setTimeout(() => {
            if (!this.canEvict(docId)) return;
            this.collabService
                .cleanupDoc(docId, () => this.canEvict(docId))
                .catch((err: unknown) => {
                    const message = err instanceof Error ? err.stack : String(err);
                    this.logger.error(`Failed to cleanup document ${docId}: ${message}`);
                });
        }, COLLAB_CONSTANTS.DISCONNECT_GRACE_PERIOD_MS).unref();
    }

    // Recompute effective permissions for active sessions after any committed sharing change.
    public async refreshDocumentAccess(docId: string, userId?: string): Promise<void> {
        const sockets = (await this.server.in(docId).fetchSockets()) as unknown as CollabSocket[];
        await Promise.all(
            sockets
                .filter((socket) => !userId || socket.data.userId === userId)
                .map((socket) => this.refreshSocketAccess(socket)),
        );
    }

    private async refreshSocketAccess(socket: CollabSocket): Promise<boolean> {
        const { docId, userId, accessRevoked, ready } = socket.data;
        if (!docId || !userId || accessRevoked || !ready) return false;
        try {
            const { role, isAnonymous } = await this.collabService.authorizeUserForDocument(
                userId,
                docId,
            );
            if (socket.data.accessRevoked || !socket.data.ready) return false;
            if (socket.data.userRole !== role || socket.data.isAnonymousDoc !== isAnonymous) {
                socket.data.userRole = role;
                socket.data.isAnonymousDoc = isAnonymous;
                socket.emit('session', { role, isAnonymous });
            }
            return true;
        } catch (error: unknown) {
            this.handleAuthorizationFailure(socket, docId, error);
            return false;
        }
    }

    private handleAuthorizationFailure(socket: CollabSocket, docId: string, error: unknown): void {
        // Close the room connection while authorization is uncertain, never apply a write.
        // Only a genuine permission/document denial is a terminal revocation.
        if (error instanceof UnauthorizedException || error instanceof NotFoundException) {
            socket.data.accessRevoked = true;
            socket.emit('access-revoked', {
                docId,
                message: 'Your access to this document has been revoked.',
            });
        } else {
            socket.emit('access-unavailable', {
                docId,
                message:
                    'Collaboration is temporarily unavailable. Keep this tab open while local changes retry.',
            });
            this.logger.warn('Collaboration authorization temporarily unavailable');
        }
        socket.disconnect(true);
    }

    // Broadcasts a deletion event and disconnects all users in a document room.
    public async handleDocumentDeleted(docId: string): Promise<void> {
        this.server.in(docId).emit('document-deleted', {
            message: 'This document has been deleted by the owner.',
        });

        const sockets = (await this.server.in(docId).fetchSockets()) as unknown as CollabSocket[];

        for (const socket of sockets) {
            this.logger.log(`Disconnecting socket ${socket.id}, user ${socket.data?.userId}`);

            socket.disconnect(true);
        }

        await this.collabService.cleanupDoc(docId);

        this.logger.log(`Document ${docId} deleted: All users disconnected and memory cleared.`);
    }

    @SubscribeMessage('update')
    public async handleUpdate(
        @ConnectedSocket() client: CollabSocket,
        @MessageBody() updateBuffer: Buffer,
    ): Promise<boolean> {
        const { docId, userRole, accessRevoked, ready } = client.data;

        if (!docId || !userRole || !ready) {
            client.emit('error', { message: 'Socket state is uninitialized' });
            return false;
        }

        if (accessRevoked) {
            client.emit('error', { message: 'Access has been revoked' });
            return false;
        }

        // A write cannot rely solely on the role cached at connection time.
        if (!(await this.refreshSocketAccess(client))) return false;

        if (client.data.userRole === Permission.VIEWER) {
            client.emit('error', { message: 'Viewers cannot edit this document' });
            return false;
        }

        if (!Buffer.isBuffer(updateBuffer)) {
            client.emit('error', { message: 'Invalid payload structure' });
            return false;
        }

        try {
            const updateArray = new Uint8Array(updateBuffer);
            await this.collabService.applyUpdate(docId, updateArray);

            // Broadcast binary changes to all active room peers except sender
            client.to(docId).emit('update', updateBuffer);
            return true;
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error);
            this.logger.error(`Failed handling update for doc ${docId}: ${message}`);
            if (error instanceof ServiceUnavailableException) {
                this.handleAuthorizationFailure(client, docId, error);
            } else {
                client.emit('error', { message: 'Failed to process document update' });
            }
            return false;
        }
    }

    @SubscribeMessage('awareness-update')
    public handleAwarenessUpdate(
        @ConnectedSocket() client: CollabSocket,
        @MessageBody() update: Buffer,
    ): void {
        const { docId, accessRevoked, ready } = client.data;
        if (!docId || accessRevoked || !ready || !Buffer.isBuffer(update)) return;

        client.to(docId).emit('awareness-update', update);
    }
}
