import { parseMigrationFence } from './migration-fence.config';

describe('migration fence configuration', () => {
    it('requires an explicit true or false, defaulting only an absent flag to false', () => {
        expect(parseMigrationFence(undefined)).toBe(false);
        expect(parseMigrationFence('false')).toBe(false);
        expect(parseMigrationFence('true')).toBe(true);
        for (const invalid of ['', 'TRUE', 'False', '1', '0', ' true ', 'yes']) {
            expect(() => parseMigrationFence(invalid)).toThrow(/must be exactly true or false/);
        }
    });
});
