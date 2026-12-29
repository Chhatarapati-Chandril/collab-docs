import { NotificationType, Prisma } from '@prisma/client';

export const NOTIFICATION_CONSTANTS = {
    NOTIFICATION_RETENTION_DAYS: 7,
} as const;

/** Pending access decisions remain actionable independently of read/unread state. */
export const PENDING_ACCESS_REQUEST: Prisma.NotificationWhereInput = {
    type: NotificationType.ACCESS_REQUEST,
    meta: { path: ['resolvedAction'], equals: Prisma.AnyNull },
};
