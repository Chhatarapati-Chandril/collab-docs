import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        passWithNoTests: false,
        coverage: {
            provider: 'v8',
            reportsDirectory: '../ci-artifacts/frontend/coverage',
        },
    },
});
