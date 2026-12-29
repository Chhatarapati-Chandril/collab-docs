import { Permission } from '@prisma/client';
import { effectiveDocumentPermission, PERMISSION_LEVELS } from './permission.constants';

describe('effective document permission', () => {
    it('always recognizes the actual owner without any grant', () => {
        expect(effectiveDocumentPermission('owner', 'owner', null, null)).toBe(Permission.OWNER);
        expect(
            effectiveDocumentPermission('owner', 'owner', Permission.VIEWER, Permission.VIEWER),
        ).toBe(Permission.OWNER);
    });

    it('gives an explicit viewer precedence over an editor link', () => {
        expect(
            effectiveDocumentPermission('user', 'owner', Permission.VIEWER, Permission.EDITOR),
        ).toBe(Permission.VIEWER);
    });

    it('falls back to public access only when no explicit grant exists', () => {
        expect(effectiveDocumentPermission('user', 'owner', undefined, Permission.EDITOR)).toBe(
            Permission.EDITOR,
        );
        expect(effectiveDocumentPermission('user', 'owner', null, Permission.VIEWER)).toBe(
            Permission.VIEWER,
        );
        expect(effectiveDocumentPermission('user', 'owner', null, null)).toBeNull();
    });

    it('fails closed on legacy non-owner OWNER grants and invalid public OWNER', () => {
        expect(
            effectiveDocumentPermission('user', 'owner', Permission.OWNER, Permission.EDITOR),
        ).toBeNull();
        expect(
            effectiveDocumentPermission('user', 'owner', undefined, Permission.OWNER),
        ).toBeNull();
    });

    it('orders owner, editor and viewer from most to least privilege', () => {
        expect(PERMISSION_LEVELS.OWNER).toBeGreaterThan(PERMISSION_LEVELS.EDITOR);
        expect(PERMISSION_LEVELS.EDITOR).toBeGreaterThan(PERMISSION_LEVELS.VIEWER);
    });
});
