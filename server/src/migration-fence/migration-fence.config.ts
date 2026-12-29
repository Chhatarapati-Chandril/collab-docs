export const MIGRATION_FENCE_ENV = 'COLLABDOCS_MIGRATION_FENCE';

/** A typo must prevent startup, not silently start a writable process. */
export function parseMigrationFence(value: string | undefined): boolean {
    if (value === undefined || value === 'false') return false;
    if (value === 'true') return true;
    throw new Error(`${MIGRATION_FENCE_ENV} must be exactly true or false when set`);
}

export const MIGRATION_MESSAGE =
    'CollabDocs is temporarily unavailable for database migration. Please retry later.';
export const MIGRATION_RETRY_AFTER_SECONDS = '60';
