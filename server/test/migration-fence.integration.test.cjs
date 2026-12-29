const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const { spawn } = require('node:child_process');
const { createServer, createConnection } = require('node:net');
const { randomUUID, createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { Pool } = require('pg');
const { JwtService } = require('@nestjs/jwt');
const request = require('supertest');
const { io } = require('socket.io-client');
const WebSocket = require('ws');
const Y = require('yjs');

// Same strict disposable DB boundary as the normal integration suite.
const testUrl = process.env.TEST_DATABASE_URL;
assert.ok(testUrl, 'TEST_DATABASE_URL is required');
const url = new URL(testUrl);
assert.ok(['postgres:', 'postgresql:'].includes(url.protocol));
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
assert.equal(url.pathname, '/collabdocs_test');
assert.equal(url.search, '');
assert.equal(url.hash, '');

const pool = new Pool({ connectionString: testUrl });
const user = { id: randomUUID(), email: 'fence-fixture@example.invalid' };
const accessSecret = 'disposable-fence-access';
const refreshSecret = 'disposable-fence-refresh';
const jwt = new JwtService();
const accessToken = jwt.sign(
    { sub: user.id, email: user.email },
    { secret: accessSecret, expiresIn: 900 },
);
const refreshToken = jwt.sign(
    { sub: user.id, email: user.email },
    { secret: refreshSecret, expiresIn: 3600 },
);
const bearer = `Bearer ${accessToken}`;
const tables = ['users', 'documents', 'doc_permissions', 'notifications', 'refresh_tokens'];
const processes = new Set();

async function availablePort() {
    const server = createServer();
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    const port = server.address().port;
    await new Promise((resolve) => server.close(resolve));
    return port;
}

// Genuine PostgreSQL traffic through a disposable loopback TCP proxy. Count
// outbound bytes and connections without inspecting query payloads/credentials.
// Closing this proxy makes the DB unavailable to the app, not the fixture pool.
async function databaseProxy() {
    let connections = 0, bytes = 0;
    const sockets = new Set();
    const proxy = createServer((client) => {
        connections++;
        const upstream = createConnection({ host: '127.0.0.1', port: Number(url.port) });
        sockets.add(client);
        sockets.add(upstream);
        client.on('data', (chunk) => { bytes += chunk.length; });
        client.on('error', () => upstream.destroy());
        upstream.on('error', () => client.destroy());
        client.on('close', () => { sockets.delete(client); upstream.destroy(); });
        upstream.on('close', () => { sockets.delete(upstream); client.destroy(); });
        client.pipe(upstream);
        upstream.pipe(client);
    });
    await new Promise((resolve, reject) => {
        proxy.once('error', reject);
        proxy.listen(0, '127.0.0.1', resolve);
    });
    const dbUrl = new URL(testUrl);
    dbUrl.hostname = '127.0.0.1';
    dbUrl.port = String(proxy.address().port);
    return {
        url: dbUrl.toString(),
        traffic: () => ({ connections, bytes }),
        async stop() {
            for (const socket of sockets) socket.destroy();
            if (proxy.listening) await new Promise((resolve) => proxy.close(resolve));
        },
    };
}

async function launch(flag, options = {}) {
    const port = await availablePort();
    const env = {
        ...process.env,
        NODE_ENV: 'production',
        PORT: String(port),
        DATABASE_URL: testUrl,
        DIRECT_URL: testUrl,
        CLIENT_URL: 'http://localhost:4200',
        GOOGLE_CLIENT_ID: 'fence-google-fixture',
        JWT_ACCESS_SECRET: accessSecret,
        JWT_REFRESH_SECRET: refreshSecret,
        JWT_ACCESS_EXPIRES_IN_MINUTES: '15',
        JWT_REFRESH_TOKEN_EXPIRES_IN_DAYS: '7',
        SALT_ROUNDS: '4',
        GEMINI_API_KEY: '',
        CLOUDINARY_CLOUD_NAME: '',
        CLOUDINARY_API_KEY: '',
        CLOUDINARY_API_SECRET: '',
        COLLABDOCS_MIGRATION_FENCE: flag,
        ...options,
    };
    const child = spawn(process.execPath, ['dist/main.js'], {
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let log = '';
    child.stdout.on('data', (chunk) => {
        log += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
        log += chunk.toString();
    });
    const exit = new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', (code, signal) => resolve({ code, signal }));
    });
    const processState = { child, exit, baseUrl: `http://127.0.0.1:${port}`, logs: () => log };
    processes.add(processState);
    return processState;
}

async function waitLive(proc) {
    for (let i = 0; i < 150; i++) {
        assert.equal(proc.child.exitCode, null, `startup exited: ${proc.logs()}`);
        try {
            const res = await request(proc.baseUrl).get('/api/v1/health/live').timeout(300);
            if (res.status === 200) return res;
        } catch {
            /* booting */
        }
        await delay(100);
    }
    assert.fail(`startup did not become live: ${proc.logs()}`);
}

async function stop(proc) {
    if (proc.child.exitCode === null && proc.child.signalCode === null) proc.child.kill('SIGTERM');
    const exited = await Promise.race([proc.exit, delay(10000, null, { ref: false })]);
    if (!exited) {
        proc.child.kill('SIGKILL');
        await proc.exit;
        assert.fail(`application did not drain: ${proc.logs()}`);
    }
    processes.delete(proc);
    return exited;
}

function event(socket, name) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${name}`)), 4000);
        socket.once(name, (value) => {
            clearTimeout(timer);
            resolve(value);
        });
    });
}

async function openDoc(baseUrl, docId) {
    const socket = io(`${baseUrl}/docs`, {
        forceNew: true,
        autoConnect: false,
        reconnection: false,
        transports: ['websocket'],
        auth: { token: accessToken, docId },
    });
    const session = event(socket, 'session');
    const sync = event(socket, 'sync');
    socket.connect();
    try {
        await Promise.all([session, sync]);
        return socket;
    } catch (e) {
        socket.disconnect();
        throw e;
    }
}

async function rejectSocket(baseUrl, namespace, transport, docId) {
    const socket = io(`${baseUrl}${namespace}`, {
        forceNew: true,
        autoConnect: false,
        reconnection: false,
        timeout: 2000,
        transports: [transport],
        auth: { token: accessToken, docId },
    });
    let connected = false;
    let session = false;
    socket.on('connect', () => {
        connected = true;
    });
    socket.on('session', () => {
        session = true;
    });
    try {
        const rejected = event(socket, 'connect_error');
        socket.connect();
        assert.ok(await rejected);
        assert.equal(connected, false);
        assert.equal(session, false);
    } finally {
        socket.disconnect();
    }
}

async function rejectedUpgrade(baseUrl) {
    return new Promise((resolve, reject) => {
        const socket = new WebSocket(
            baseUrl.replace('http:', 'ws:') + '/socket.io/?EIO=4&transport=websocket',
        );
        const timeout = setTimeout(() => {
            socket.terminate();
            reject(new Error('upgrade timed out'));
        }, 4000);
        socket.on('open', () => {
            clearTimeout(timeout);
            socket.close();
            reject(new Error('fenced upgrade unexpectedly opened'));
        });
        socket.on('error', (err) => {
            clearTimeout(timeout);
            reject(err);
        });
        socket.on('unexpected-response', (_request, response) => {
            clearTimeout(timeout);
            response.resume();
            resolve({ status: response.statusCode, headers: response.headers });
        });
    });
}

async function snapshot() {
    const rows = {};
    for (const table of [...tables, '_prisma_migrations']) {
        const result = await pool.query(
            `SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.id), '[]'::jsonb) AS rows FROM "${table}" t`,
        );
        rows[table] = result.rows[0].rows;
    }
    return rows;
}

before(async () => {
    assert.equal(
        (await pool.query('SELECT current_database() AS name')).rows[0].name,
        'collabdocs_test',
    );
    for (const table of tables) {
        assert.equal(
            (await pool.query(`SELECT count(*)::int AS count FROM "${table}"`)).rows[0].count,
            0,
            `refusing nonempty ${table}`,
        );
    }
    await pool.query(
        'INSERT INTO users (id, email, "displayName", "updatedAt") VALUES ($1,$2,$3,now())',
        [user.id, user.email, 'Fence fixture'],
    );
    for (const [token, expires] of [
        [refreshToken, '1 hour'],
        ['expired-fixture-token', '-1 hour'],
    ]) {
        await pool.query(
            'INSERT INTO refresh_tokens (id,token,"userId","expiresAt") VALUES ($1,$2,$3,now()+$4::interval)',
            [randomUUID(), createHash('sha256').update(token).digest('hex'), user.id, expires],
        );
    }
});

after(async () => {
    try {
        for (const proc of processes) {
            try {
                await stop(proc);
            } catch {
                /* killed by stop */
            }
        }
    } finally {
        await pool.query('DELETE FROM users WHERE id=$1', [user.id]);
        await pool.end();
    }
});

test(
    'actual normal process drains and exits before a fenced startup; no HTTP/socket mutation survives',
    { timeout: 45000 },
    async () => {
        const normal = await launch('false');
        const normalLive = await waitLive(normal);
        assert.equal(normalLive.headers['x-collabdocs-migration-fence'], 'false');
        // The browser's credential-free probe relies on the explicit exposed
        // header, not readiness, generic 503s or the process status body.
        const browserNormal = await request(normal.baseUrl)
            .get('/api/v1/health/live')
            .set('Origin', 'http://localhost:4200')
            .expect(200)
            .expect('X-CollabDocs-Migration-Fence', 'false')
            .expect('Cache-Control', 'no-store')
            .expect('Access-Control-Allow-Origin', 'http://localhost:4200');
        assert.match(browserNormal.headers['access-control-expose-headers'], /X-CollabDocs-Migration-Fence/i);

        const oldBootId = normalLive.headers['x-collabdocs-boot-id'];
        assert.ok(oldBootId);
        await request(normal.baseUrl).get('/api/v1/health/ready').expect(200);
        // Ordinary app authentication and preflight must be untouched by the
        // health-specific method gate. Actual production exception filter.
        const denied = await request(normal.baseUrl).get('/api/v1/docs').expect(401);
        assert.deepEqual(denied.body, { statusCode: 401, message: 'Unauthorized' });
        await request(normal.baseUrl).options('/api/v1/docs')
            .set('Origin', 'http://localhost:4200')
            .set('Access-Control-Request-Method', 'POST')
            .expect(204)
            .expect('Access-Control-Allow-Origin', 'http://localhost:4200');
        const created = await request(normal.baseUrl)
            .post('/api/v1/docs')
            .set('Authorization', bearer)
            .send({ title: 'Drain fixture' })
            .expect(201);
        const docId = created.body.data.id;
        await pool.query(
            'INSERT INTO notifications (id,type,"docId","fromUserId","toUserId","isRead","createdAt") VALUES ($1,\'DOC_DELETED\',$2,$3,$3,true,now()-interval \'10 days\')',
            [randomUUID(), docId, user.id],
        );

        const writer = await openDoc(normal.baseUrl, docId);
        const observer = await openDoc(normal.baseUrl, docId);
        const document = new Y.Doc();
        try {
            document.getText('body').insert(0, 'must be flushed before freeze');
            const updated = event(observer, 'update');
            writer.emit('update', Buffer.from(Y.encodeStateAsUpdate(document)));
            await updated; // real server has accepted update into its active Y.Doc
            const exited = await stop(normal);
            assert.ok(exited.signal === 'SIGTERM' || exited.code === 0, normal.logs());
            assert.match(normal.logs(), /Collaboration drain complete/);
            assert.match(normal.logs(), /Database disconnected/);
            await assert.rejects(request(normal.baseUrl).get('/api/v1/health/live').timeout(500));
        } finally {
            writer.disconnect();
            observer.disconnect();
            document.destroy();
        }
        const saved = await pool.query('SELECT "yjsSnapshot" FROM documents WHERE id=$1', [docId]);
        const check = new Y.Doc();
        Y.applyUpdate(check, new Uint8Array(saved.rows[0].yjsSnapshot));
        assert.equal(check.getText('body').toString(), 'must be flushed before freeze');
        check.destroy();
        const frozen = await snapshot();

        // Deliberately omit credentials needed by the normal app. Health-only
        // startup must not instantiate Google auth, JWT, or any normal gateway.
        const fenced = await launch('true', {
            GOOGLE_CLIENT_ID: '',
            JWT_ACCESS_SECRET: '',
            JWT_REFRESH_SECRET: '',
            SALT_ROUNDS: '',
        });
        try {
            const live = await waitLive(fenced);
            const bootId = live.headers['x-collabdocs-boot-id'];
            assert.equal(live.headers['x-collabdocs-migration-fence'], 'true');
            const browserProbe = await request(fenced.baseUrl)
                .get('/api/v1/health/live')
                .set('Origin', 'http://localhost:4200')
                .expect(200)
                .expect('X-CollabDocs-Migration-Fence', 'true')
                .expect('Cache-Control', 'no-store')
                .expect('Access-Control-Allow-Origin', 'http://localhost:4200');
            assert.match(browserProbe.headers['access-control-expose-headers'], /X-CollabDocs-Migration-Fence/i);

            assert.notEqual(bootId, oldBootId);
            const ready = await request(fenced.baseUrl).get('/api/v1/health/ready').expect(200);
            assert.equal(ready.body.checks.database.status, 'ok');
            assert.equal(ready.headers['x-collabdocs-boot-id'], bootId);
            await request(fenced.baseUrl)
                .head('/api/v1/health/live')
                .expect(200)
                .expect('X-CollabDocs-Migration-Fence', 'true');
            await request(fenced.baseUrl).head('/api/v1/health').expect(200);
            await request(fenced.baseUrl).head('/api/v1/health/ready').expect(200);
            const rejected = [
                ['get', '/'],
                ['head', '/api/v1/docs'],
                ['get', '/api/v1/health/live/'],
                ['get', '/api/v1/health/ready/'],
                ['options', '/api/v1/health/live'],
                ['get', '/api/v1/docs'],
                ['get', '/api/docs'],
                ['post', '/api/v1/health/live'],
                ['delete', '/api/v1/health'],
                ['post', '/api/v1/auth/google'],
                ['post', '/api/v1/auth/refresh'],
                ['post', '/api/v1/auth/logout'],
                ['post', '/api/v1/docs'],
                ['patch', `/api/v1/docs/${docId}`],
                ['delete', `/api/v1/docs/${docId}`],
                ['post', '/api/v1/share/email'],
                ['patch', '/api/v1/notifications/fixture/read'],
                ['get', '/socket.io/?EIO=4&transport=polling'],
                ['post', '/socket.io/?EIO=4&transport=polling&sid=fixture'],
            ];
            for (const [method, path] of rejected) {
                await request(fenced.baseUrl)
                    [method](path)
                    .set('Authorization', bearer)
                    .set('Cookie', `refreshToken=${refreshToken}`)
                    .expect(503)
                    .expect('Retry-After', '60')
                    .expect('X-CollabDocs-Migration-Fence', 'true')
                    .expect('X-CollabDocs-Boot-ID', bootId);
            }
            const denial = await request(fenced.baseUrl).get('/api/v1/docs').expect(503);
            assert.match(denial.body.message, /database migration/);
            assert.equal(denial.headers['cache-control'], 'no-store');
            await request(fenced.baseUrl)
                .post('/api/v1/docs')
                .set('Content-Type', 'application/json')
                .send('{invalid')
                .expect(503); // fence precedes body parser
            await request(fenced.baseUrl)
                .options('/api/v1/docs')
                .set('Origin', 'http://localhost:4200')
                .set('Access-Control-Request-Method', 'POST')
                .expect(503)
                .expect('Access-Control-Allow-Origin', 'http://localhost:4200')
                .expect('Access-Control-Allow-Credentials', 'true');
            for (const namespace of ['/docs', '/user']) {
                for (const transport of ['polling', 'websocket'])
                    await rejectSocket(fenced.baseUrl, namespace, transport, docId);
            }
            const upgrade = await rejectedUpgrade(fenced.baseUrl);
            assert.equal(upgrade.status, 503);
            assert.equal(upgrade.headers['retry-after'], '60');
            assert.equal(upgrade.headers['x-collabdocs-boot-id'], bootId);
            assert.match(fenced.logs(), /mode=fenced/);
            assert.doesNotMatch(
                fenced.logs(),
                /CollabService|AuthModule|ScheduleModule|NotificationsGateway/,
            );
            assert.deepEqual(await snapshot(), frozen); // all six public tables incl migration history, expiry fixtures and Yjs bytes
        } finally {
            await stop(fenced);
        }
        assert.deepEqual(await snapshot(), frozen);

        // Explicit fresh normal startup restores normal operations; old fence
        // process cannot be remotely switched via a request.
        const resumed = await launch('false');
        try {
            const live = await waitLive(resumed);
            assert.equal(live.headers['x-collabdocs-migration-fence'], 'false');
            await request(resumed.baseUrl).get('/api/v1/health/live')
                .set('Origin', 'http://localhost:4200')
                .expect(200)
                .expect('X-CollabDocs-Migration-Fence', 'false')
                .expect('Cache-Control', 'no-store')
                .expect('Access-Control-Expose-Headers', /X-CollabDocs-Migration-Fence/i);

            await request(resumed.baseUrl)
                .get('/api/v1/docs')
                .set('Authorization', bearer)
                .expect(200);
            await request(resumed.baseUrl)
                .post('/api/v1/docs')
                .set('Authorization', bearer)
                .send({ title: 'After resume' })
                .expect(201);
        } finally {
            await stop(resumed);
        }
    },
);

test(
    'fenced liveness is independent of unavailable PostgreSQL, and malformed flag refuses boot',
    { timeout: 20000 },
    async () => {
        const unavailablePort = await availablePort();
        const down = await launch('true', {
            DATABASE_URL: `postgresql://test:test@127.0.0.1:${unavailablePort}/collabdocs_test`,
        });
        try {
            const live = await waitLive(down);
            assert.equal(live.headers['x-collabdocs-migration-fence'], 'true');
            await request(down.baseUrl).get('/api/v1/health/ready').expect(503);
            await request(down.baseUrl).get('/api/v1/health/live').expect(200);
            await request(down.baseUrl)
                .post('/api/v1/docs')
                .expect(503)
                .expect('Retry-After', '60');
        } finally {
            await stop(down);
        }
        const invalid = await launch('TRUE');
        const result = await Promise.race([invalid.exit, delay(10000, null, { ref: false })]);
        assert.ok(result, invalid.logs());
        assert.notEqual(result.code, 0);
        assert.match(invalid.logs(), /COLLABDOCS_MIGRATION_FENCE must be exactly true or false/);
        await assert.rejects(request(invalid.baseUrl).get('/api/v1/health/live').timeout(500));
        processes.delete(invalid);
    },
);


test(
    'legacy and explicit liveness never contact PostgreSQL; explicit readiness does in both boot modes',
    { timeout: 60000 },
    async () => {
        for (const flag of ['false', 'true']) {
            const proxy = await databaseProxy();
            const proc = await launch(flag, { DATABASE_URL: proxy.url });
            try {
                const live = await waitLive(proc);
                const boot = live.headers['x-collabdocs-boot-id'];
                const paths = ['/api/v1/health', '/api/v1/health/live'];
                // Normal routing preserves previously harmless trailing slash/case.
                if (flag === 'false') paths.push('/api/v1/health/', '/api/v1/HEALTH/LIVE/');
                const assertProcessOnly = async () => {
                    const before = proxy.traffic();
                    for (const route of paths) {
                        for (let i = 0; i < 3; i++) {
                            const result = await request(proc.baseUrl).get(route)
                                .expect(200).expect('X-CollabDocs-Migration-Fence', flag)
                                .expect('X-CollabDocs-Boot-ID', boot)
                                .expect('Cache-Control', 'no-store');
                            assert.deepEqual(proxy.traffic(), before, 'liveness GET sent PostgreSQL traffic');
                            assert.equal(result.body.status, 'ok');
                            assert.equal(typeof result.body.uptimeSeconds, 'number');
                            assert.equal('checks' in result.body, false, 'process-only health must not attest DB readiness');
                            await request(proc.baseUrl).head(route)
                                .expect(200).expect('X-CollabDocs-Migration-Fence', flag)
                                .expect('X-CollabDocs-Boot-ID', boot)
                                .expect('Cache-Control', 'no-store');
                            assert.deepEqual(proxy.traffic(), before, 'liveness HEAD sent PostgreSQL traffic');
                        }
                    }
                    // Actual database transport observer, not a mocked service.
                    assert.deepEqual(proxy.traffic(), before, 'liveness sent PostgreSQL traffic');
                };
                await assertProcessOnly();
                const beforeReady = proxy.traffic();
                const ready = await request(proc.baseUrl).get('/api/v1/health/ready')
                    .expect(200).expect('X-CollabDocs-Migration-Fence', flag)
                    .expect('X-CollabDocs-Boot-ID', boot).expect('Cache-Control', 'no-store');
                assert.equal(ready.body.status, 'ok');
                assert.equal(ready.body.service, 'collab-docs-api');
                assert.equal(ready.body.checks.database.status, 'ok');
                assert.equal(typeof ready.body.checks.database.latencyMs, 'number');
                assert.ok(proxy.traffic().bytes > beforeReady.bytes, 'readiness did not contact PostgreSQL');
                const beforeHead = proxy.traffic();
                await request(proc.baseUrl).head('/api/v1/health/ready')
                    .expect(200).expect('X-CollabDocs-Migration-Fence', flag)
                    .expect('X-CollabDocs-Boot-ID', boot);
                assert.ok(proxy.traffic().bytes > beforeHead.bytes, 'HEAD readiness did not contact PostgreSQL');
                await assertProcessOnly();

                const rejected = flag === 'true' ? 503 : 404;
                const beforeInvalid = proxy.traffic();
                for (const path of ['/api/v1/health/ready/', '/api/v1/HEALTH/READY', '/api/v1/health/unknown']) {
                    await request(proc.baseUrl).get(path).expect(rejected);
                }
                for (const path of ['/api/v1/health', '/api/v1/health/live', '/api/v1/health/ready']) {
                    await request(proc.baseUrl).post(path).expect(rejected);
                    await request(proc.baseUrl).options(path)
                        .set('Origin', 'http://localhost:4200')
                        .set('Access-Control-Request-Method', 'GET')
                        .expect(rejected);
                }
                assert.deepEqual(proxy.traffic(), beforeInvalid, 'invalid health route contacted PostgreSQL');

                await proxy.stop();
                await assertProcessOnly(); // DB connectivity genuinely unavailable to app.
                const down = await request(proc.baseUrl).get('/api/v1/health/ready')
                    .expect(503).expect('X-CollabDocs-Migration-Fence', flag)
                    .expect('X-CollabDocs-Boot-ID', boot).expect('Cache-Control', 'no-store');
                assert.equal(down.body.status, 'down');
                assert.equal(down.body.checks.database.status, 'down');
                assert.equal(down.body.checks.database.error, 'Database unavailable');
                await request(proc.baseUrl).head('/api/v1/health/ready').expect(503);
                await assertProcessOnly();
            } finally {
                await stop(proc);
                await proxy.stop();
            }
        }
    },
);
