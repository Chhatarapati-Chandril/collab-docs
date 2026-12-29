const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createRequire } = require('node:module');
const { createServer } = require('node:http');
const { createReadStream, existsSync, statSync } = require('node:fs');
const { resolve, extname, sep } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const backend = resolve(__dirname, '../../server');
const frontend = resolve(__dirname, '../dist/frontend/browser');
const requireServer = createRequire(resolve(backend, 'package.json'));
const { Pool } = requireServer('pg');
const testUrl = process.env.TEST_DATABASE_URL;
assert.ok(testUrl, 'TEST_DATABASE_URL is required');
const url = new URL(testUrl);
assert.ok(['postgres:', 'postgresql:'].includes(url.protocol));
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
assert.equal(url.pathname, '/collabdocs_test');
assert.equal(url.search, '');
assert.equal(url.hash, '');
assert.ok(existsSync(resolve(frontend, 'index.html')), 'Built E2E frontend missing');
const env = {
    ...process.env,
    DATABASE_URL: testUrl,
    DIRECT_URL: testUrl,
    NODE_ENV: 'test',
    PORT: '3000',
    CLIENT_URL: 'http://127.0.0.1:4200',
    COLLABDOCS_MIGRATION_FENCE: 'false',
    COLLABDOCS_BROWSER_FIXTURES: 'true',
    GOOGLE_CLIENT_ID: 'synthetic-browser-fixture',
    JWT_ACCESS_SECRET: 'disposable-browser-access-secret',
    JWT_REFRESH_SECRET: 'disposable-browser-refresh-secret',
    JWT_ACCESS_EXPIRES_IN_MINUTES: '15',
    JWT_REFRESH_TOKEN_EXPIRES_IN_DAYS: '7',
    SALT_ROUNDS: '4',
    GEMINI_API_KEY: '',
    CLOUDINARY_CLOUD_NAME: '',
    CLOUDINARY_API_KEY: '',
    CLOUDINARY_API_SECRET: '',
};
const mime = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2',
    '.png': 'image/png',
};
let backendChild,
    staticServer,
    stopping = false;
const cleanup = async () => {
    if (stopping) return;
    stopping = true;
    if (staticServer) staticServer.close();
    if (backendChild && backendChild.exitCode === null) {
        backendChild.kill('SIGTERM');
        for (let i = 0; i < 100 && backendChild.exitCode === null; i++) await delay(50);
        if (backendChild.exitCode === null) {
            console.error('Backend failed to stop within 5s');
            backendChild.kill('SIGKILL');
            process.exitCode = 1;
        }
    }
};
async function start() {
    const pool = new Pool({ connectionString: testUrl });
    try {
        const result = await pool.query('SELECT current_database() AS name');
        assert.equal(result.rows[0].name, 'collabdocs_test');
        for (const table of [
            'users',
            'documents',
            'doc_permissions',
            'notifications',
            'refresh_tokens',
        ]) {
            const result = await pool.query('SELECT count(*)::int AS count FROM ' + table);
            assert.equal(result.rows[0].count, 0, 'Refusing a non-empty test database');
        }
    } finally {
        await pool.end();
    }
    backendChild = spawn(
        process.execPath,
        ['--require', resolve(__dirname, 'mock-google.cjs'), resolve(backend, 'dist/main.js')],
        {
            cwd: backend,
            env,
            stdio: 'inherit',
        },
    );
    backendChild.once('exit', (status) => {
        if (!stopping) {
            console.error('Backend exited unexpectedly:', status);
            process.exit(1);
        }
    });
    let ready = false;
    for (let i = 0; i < 100; i++) {
        if (backendChild.exitCode !== null) throw new Error('Backend did not start');
        try {
            ready = (await fetch('http://127.0.0.1:3000/api/v1/health')).ok;
            if (ready) break;
        } catch {
            /* wait for process boot */
        }
        await delay(200);
    }
    assert.ok(ready, 'Real backend readiness failed');
    staticServer = createServer((req, res) => {
        const pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1:4200').pathname);
        let file = resolve(frontend, '.' + pathname);
        if (!file.startsWith(frontend + sep) && file !== frontend) {
            res.writeHead(403).end();
            return;
        }
        if (!existsSync(file) || !statSync(file).isFile()) file = resolve(frontend, 'index.html');
        res.setHeader('Content-Type', mime[extname(file)] || 'application/octet-stream');
        createReadStream(file).pipe(res);
    });
    await new Promise((resolve, reject) => {
        staticServer.once('error', reject);
        staticServer.listen(4200, '127.0.0.1', resolve);
    });
    console.log('Real browser test app ready on loopback only');
}
process.on('SIGTERM', () => {
    void cleanup().then(() => process.exit(process.exitCode || 0));
});
process.on('SIGINT', () => {
    void cleanup().then(() => process.exit(process.exitCode || 0));
});
start().catch(async (error) => {
    console.error(error.message);
    await cleanup();
    process.exit(1);
});
