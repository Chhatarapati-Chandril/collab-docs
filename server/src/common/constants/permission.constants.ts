import { Permission } from '@prisma/client';

export const PERMISSION_LEVELS: Record<Permission, number> = {
    [Permission.VIEWER]: 1,
    [Permission.EDITOR]: 2,
    [Permission.OWNER]: 3,
};
export const PERMISSION_MESSAGES: Record<Permission, string> = {
    VIEWER: 'You need at least viewer permission to access this document',
    EDITOR: 'You need at least editor permission to perform this action',
    OWNER: 'You must be the document owner to perform this action',
} as const;

/** Owners are implicit; explicit grants override link access, even when weaker. */
export function effectiveDocumentPermission(
    userId: string,
    ownerId: string,
    explicitPermission: Permission | null | undefined,
    publicAccess: Permission | null,
): Permission | null {
    if (userId === ownerId) return Permission.OWNER;
    const permission = explicitPermission ?? publicAccess;
    // OWNER is not a valid non-owner grant (including legacy malformed records).
    return permission === Permission.EDITOR || permission === Permission.VIEWER ? permission : null;
}
