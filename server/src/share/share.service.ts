import {
    Injectable,
    NotFoundException,
    ForbiddenException,
    BadRequestException,
    ConflictException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ShareEmailDto } from './dto/share-email.dto';
import { NotificationType, Notification, Permission } from '@prisma/client';
import { RequestAccessDto } from './dto/request-access.dto';
import { MyLoggerService } from '../my-logger/my-logger.service';
import { ResolveAccessRequestDto } from './dto/resolve-access-request.dto';
import { SHARE_CONSTANTS } from '../common/constants/share.constants';
import { PENDING_ACCESS_REQUEST } from '../common/constants/notifications.constants';
import { CollabGateway } from '../collab/collab.gateway';
import { NotificationsGateway } from '../notifications/notifications.gateway';

@Injectable()
export class ShareService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly logger: MyLoggerService,
        private readonly collabGateway: CollabGateway,
        private readonly notificationsGateway: NotificationsGateway,
    ) {}

    async shareViaEmail(requesterId: string, dto: ShareEmailDto) {
        const { docId, email, permission } = dto;

        // 1. Verify the document exists and the requester is the OWNER
        const document = await this.prisma.document.findUnique({
            where: { id: docId },
            select: { ownerId: true },
        });

        if (!document) {
            throw new NotFoundException('Document not found');
        }

        if (document.ownerId !== requesterId) {
            throw new ForbiddenException('Only the document owner can share this document');
        }

        // 2. Find the target user by their email
        const targetUser = await this.prisma.user.findUnique({
            where: { email },
            select: { id: true },
        });

        if (!targetUser) {
            throw new NotFoundException(`User with email ${email} not found`);
        }

        // 3. Prevent the owner from sharing the document with themselves
        if (targetUser.id === requesterId) {
            throw new BadRequestException('You cannot share a document with yourself');
        }

        // 4. Upsert the permission (Create if new, Update if changing permission level)
        const docPermission = await this.prisma.docPermission.upsert({
            where: {
                docId_userId: { docId, userId: targetUser.id },
            },
            update: {
                permission,
            },
            create: {
                docId,
                userId: targetUser.id,
                permission,
            },
        });

        await this.collabGateway.refreshDocumentAccess(docId, targetUser.id);

        // 5. Create a notification for the target user so it shows up in their UI
        const notification = await this.prisma.notification.create({
            data: {
                type: NotificationType.PERMISSION_CHANGED,
                docId,
                fromUserId: requesterId,
                toUserId: targetUser.id,
                meta: { grantedPermission: permission },
            },
            include: {
                document: { select: { id: true, title: true } },
                fromUser: { select: { id: true, displayName: true, email: true } },
            },
        });

        this.notificationsGateway.sendNotification(targetUser.id, notification);

        return docPermission;
    }

    async requestAccess(requesterId: string, dto: RequestAccessDto) {
        const { docId, permission } = dto;

        // Serialize pending-request creation for this document so concurrent
        // callers cannot both pass the duplicate check.
        const notification = await this.prisma.$transaction(async (tx) => {
            const locked = await tx.$queryRaw<{ id: string }[]>`
                SELECT id FROM documents WHERE id = ${docId} FOR NO KEY UPDATE
            `;
            if (!locked.length) throw new NotFoundException('Document not found');

            const document = await tx.document.findUniqueOrThrow({
                where: { id: docId },
                select: { ownerId: true },
            });
            if (document.ownerId === requesterId) {
                throw new BadRequestException('You are already the owner of this document');
            }

            const existingRequest = await tx.notification.findFirst({
                where: { ...PENDING_ACCESS_REQUEST, docId, fromUserId: requesterId },
                select: { id: true },
            });
            if (existingRequest) {
                throw new ConflictException(
                    'You already have a pending access request for this document',
                );
            }

            return tx.notification.create({
                data: {
                    type: NotificationType.ACCESS_REQUEST,
                    docId,
                    fromUserId: requesterId,
                    toUserId: document.ownerId,
                    meta: { requestedPermission: permission },
                },
                include: {
                    document: { select: { id: true, title: true } },
                    fromUser: { select: { id: true, displayName: true, email: true } },
                },
            });
        });

        this.notificationsGateway.sendNotification(notification.toUserId, notification);
        return notification;
    }

    async removePermission(requesterId: string, docId: string, targetUserId: string) {
        const document = await this.prisma.document.findUnique({
            where: { id: docId },
            select: { ownerId: true },
        });

        if (!document) throw new NotFoundException('Document not found');

        if (document.ownerId !== requesterId) {
            throw new ForbiddenException('Only the owner can remove permissions');
        }

        if (targetUserId === requesterId) {
            throw new BadRequestException('You cannot remove your own ownership');
        }

        try {
            await this.prisma.docPermission.delete({
                where: {
                    docId_userId: { docId, userId: targetUserId },
                },
            });

            await this.collabGateway.refreshDocumentAccess(docId, targetUserId);

            // Notify the user that their access was revoked
            const notification = await this.prisma.notification.create({
                data: {
                    type: NotificationType.PERMISSION_CHANGED,
                    docId,
                    fromUserId: requesterId,
                    toUserId: targetUserId,
                    meta: { grantedPermission: 'REMOVED' },
                },
                include: {
                    document: { select: { id: true, title: true } },
                    fromUser: { select: { id: true, displayName: true, email: true } },
                },
            });
            this.notificationsGateway.sendNotification(targetUserId, notification);
        } catch (error) {
            // Prisma throws if the record to delete doesn't exist
            this.logger.error(
                `Failed to remove permission for user ${targetUserId} on document ${docId}: ${error instanceof Error ? error.message : String(error)}`,
            );
            throw new NotFoundException('Permission record not found for this user');
        }
    }

    async resolveAccessRequest(
        ownerId: string,
        notificationId: string,
        dto: ResolveAccessRequestDto,
    ): Promise<Notification> {
        // Serialize decisions on this request in PostgreSQL. A second owner
        // action waits until the first commits, then observes its terminal state.
        const result = await this.prisma.$transaction(async (tx) => {
            const locked = await tx.$queryRaw<{ id: string }[]>`
                SELECT id FROM notifications
                WHERE id = ${notificationId}
                  AND "toUserId" = ${ownerId}
                  AND type = 'ACCESS_REQUEST'
                FOR UPDATE
            `;
            if (!locked.length) {
                throw new ForbiddenException('Invalid or unauthorized access request');
            }

            const notification = await tx.notification.findUniqueOrThrow({
                where: { id: notificationId },
                include: { document: { select: { ownerId: true } } },
            });
            if (notification.document.ownerId !== ownerId) {
                throw new ForbiddenException('Only the document owner can resolve access requests');
            }
            const currentMeta =
                notification.meta &&
                typeof notification.meta === 'object' &&
                !Array.isArray(notification.meta)
                    ? notification.meta
                    : {};
            if (currentMeta.resolvedAction != null) {
                throw new ConflictException('This access request has already been resolved');
            }

            const approved = dto.action === SHARE_CONSTANTS.ACCESS_REQUEST_ACTIONS.APPROVE;
            const resolved = await tx.notification.update({
                where: { id: notificationId },
                data: {
                    isRead: true,
                    meta: {
                        ...currentMeta,
                        resolvedAction: dto.action,
                        ...(approved ? { resolvedPermission: dto.grantedPermission } : {}),
                    },
                },
            });
            if (!approved) return { resolved, newNotif: null };

            await tx.docPermission.upsert({
                where: {
                    docId_userId: { docId: notification.docId, userId: notification.fromUserId },
                },
                update: { permission: dto.grantedPermission },
                create: {
                    docId: notification.docId,
                    userId: notification.fromUserId,
                    permission: dto.grantedPermission,
                },
            });
            const newNotif = await tx.notification.create({
                data: {
                    type: NotificationType.PERMISSION_CHANGED,
                    docId: notification.docId,
                    fromUserId: ownerId,
                    toUserId: notification.fromUserId,
                    meta: { grantedPermission: dto.grantedPermission },
                },
                include: {
                    document: { select: { id: true, title: true } },
                    fromUser: { select: { id: true, displayName: true, email: true } },
                },
            });

            return { resolved, newNotif };
        });

        // Emit only after commit: failed transactions must never send a success event.
        if (result.newNotif) {
            await this.collabGateway.refreshDocumentAccess(
                result.resolved.docId,
                result.resolved.fromUserId,
            );
            this.notificationsGateway.sendNotification(result.resolved.fromUserId, result.newNotif);
        }
        return result.resolved;
    }

    async updatePublicAccess(ownerId: string, docId: string, access: Permission | null) {
        // 1. Verify owner
        const doc = await this.prisma.document.findUnique({ where: { id: docId } });
        if (!doc || doc.ownerId !== ownerId) {
            throw new ForbiddenException('Only the owner can change public access settings');
        }

        // 2. Update the setting
        const updated = await this.prisma.document.update({
            where: { id: docId },
            data: { publicAccess: access },
            select: { id: true, title: true, publicAccess: true },
        });
        await this.collabGateway.refreshDocumentAccess(docId);
        return updated;
    }

    async getDocumentUsers(userId: string, docId: string) {
        const document = await this.prisma.document.findUnique({
            where: { id: docId },
            select: { ownerId: true },
        });

        if (!document) {
            throw new NotFoundException('Document not found');
        }

        if (document.ownerId !== userId) {
            throw new ForbiddenException('Only the document owner can view shared users');
        }

        return this.prisma.docPermission.findMany({
            where: { docId },
            include: {
                user: { select: { id: true, displayName: true, email: true } },
            },
            orderBy: { createdAt: 'asc' },
        });
    }
}
