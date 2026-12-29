const { defineConfig } = require('@playwright/test');
const { resolve } = require('node:path');
module.exports = defineConfig({
    testDir: __dirname,
    testMatch: 'journeys.spec.cjs',
    workers: 1,
    retries: 0,
    forbidOnly: true,
    timeout: 60000,
    expect: { timeout: 10000 },
    reporter: [
        ['list'],
        ['json', { outputFile: resolve(__dirname, '../../ci-artifacts/browser/results.json') }],
    ],
    use: {
        baseURL: 'http://127.0.0.1:4200',
        browserName: 'chromium',
        headless: true,
        trace: 'off',
        screenshot: 'off',
        video: 'off',
    },
    webServer: {
        command: 'node e2e/harness.cjs',
        cwd: resolve(__dirname, '..'),
        url: 'http://127.0.0.1:4200/',
        reuseExistingServer: false,
        timeout: 30000,
    },
});
