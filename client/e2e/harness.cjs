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
    GEMINI_API_KEY: 'disposable-browser-gemini-fixture',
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
    stopping = false,
    switching = false;
const expectedStops = new WeakSet();
const running = (child) => child && child.exitCode === null && child.signalCode === null;
async function stopBackend() {
    const child = backendChild;
    if (!running(child)) return;
    expectedStops.add(child);
    child.kill('SIGTERM');
    for (let i = 0; i < 100 && running(child); i++) await delay(50);
    if (running(child)) {
        child.kill('SIGKILL');
        throw new Error('Backend failed to stop within 5s');
    }
}
const cleanup = async () => {
    if (stopping) return;
    stopping = true;
    if (staticServer) staticServer.close();
    try {
        await stopBackend();
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
};
async function startBackend(fenced) {
    const child = spawn(
        process.execPath,
        ['--require', resolve(__dirname, 'mock-google.cjs'), resolve(backend, 'dist/main.js')],
        {
            cwd: backend,
            env: { ...env, COLLABDOCS_MIGRATION_FENCE: String(fenced) },
            stdio: 'inherit',
        },
    );
    backendChild = child;
    child.once('exit', (status) => {
        if (!stopping && !expectedStops.has(child)) {
            console.error('Backend exited unexpectedly:', status);
            process.exit(1);
        }
    });
    for (let i = 0; i < 100; i++) {
        if (!running(child)) throw new Error('Backend did not start');
        try {
            const response = await fetch('http://127.0.0.1:3000/api/v1/health/live', {
                signal: AbortSignal.timeout(500),
            });
            if (
                response.ok &&
                response.headers.get('X-CollabDocs-Migration-Fence') === String(fenced)
            ) {
                // Only normal-mode setup needs readiness. Fence status is
                // process-only; never wake the DB to detect maintenance.
                if (
                    fenced ||
                    (
                        await fetch('http://127.0.0.1:3000/api/v1/health/ready', {
                            signal: AbortSignal.timeout(500),
                        })
                    ).ok
                )
                    return;
            }
        } catch {
            /* wait for process boot */
        }
        await delay(200);
    }
    throw new Error('Real backend startup failed');
}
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
    await startBackend(false);
    staticServer = createServer(async (req, res) => {
        const pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1:4200').pathname);
        // Test harness only, bound to loopback and never part of the production
        // Angular/Nest runtime. Restart real backend processes, not a fake flag.
        if (req.method === 'POST' && /^\/__e2e\/fence\/(true|false)$/.test(pathname)) {
            if (switching || stopping) {
                res.writeHead(409).end();
                return;
            }
            switching = true;
            try {
                await stopBackend();
                await startBackend(pathname.endsWith('/true'));
                res.writeHead(204).end();
            } catch (error) {
                console.error('E2E backend restart failed:', error.message);
                res.writeHead(500).end();
            } finally {
                switching = false;
            }
            return;
        }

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
