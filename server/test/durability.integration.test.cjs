const assert = require('node:assert/strict');
const { before, after, test, mock } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { Pool } = require('pg');
const { io } = require('socket.io-client');
const Y = require('yjs');
const { NestFactory } = require('@nestjs/core');
const request = require('supertest');

const testUrl = process.env.TEST_DATABASE_URL;
assert.ok(testUrl, 'TEST_DATABASE_URL is required');
const url = new URL(testUrl);
assert.ok(['postgres:', 'postgresql:'].includes(url.protocol));
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
assert.equal(url.pathname, '/collabdocs_test');
assert.equal(url.search, '');
assert.equal(url.hash, '');
Object.assign(process.env, {
    DATABASE_URL: testUrl,
    DIRECT_URL: testUrl,
    NODE_ENV: 'test',
    COLLABDOCS_MIGRATION_FENCE: 'false',
    GOOGLE_CLIENT_ID: 'test-client-id',
    JWT_ACCESS_SECRET: 'disposable-access-key',
    JWT_REFRESH_SECRET: 'disposable-refresh-key',
    JWT_ACCESS_EXPIRES_IN_MINUTES: '15',
    JWT_REFRESH_TOKEN_EXPIRES_IN_DAYS: '7',
    SALT_ROUNDS: '4',
    GEMINI_API_KEY: '',
    CLOUDINARY_CLOUD_NAME: '',
    CLOUDINARY_API_KEY: '',
    CLOUDINARY_API_SECRET: '',
});
const { AppModule } = require('../dist/app.module');
const { PrismaService } = require('../dist/prisma/prisma.service');
const { CollabService } = require('../dist/collab/collab.service');
const { CollabGateway } = require('../dist/collab/collab.gateway');
const { TokenService } = require('../dist/auth/token.service');
const { HealthService } = require('../dist/health/health.service');
const { installMigrationFence } = require('../dist/migration-fence/migration-fence.http');
let app, prisma, collab, gateway, token, owner, pool, baseUrl;
const sockets = new Set();
const docs = new Set();
function event(socket, name) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            socket.off(name, listener);
            reject(new Error(`Timed out waiting for ${name}`));
        }, 5000);
        const listener = (value) => {
            clearTimeout(timer);
            resolve(value);
        };
        socket.once(name, listener);
    });
}
async function open(docId) {
    const socket = io(`${baseUrl}/docs`, {
        autoConnect: false,
        reconnection: false,
        transports: ['websocket'],
        auth: { token, docId },
    });
    sockets.add(socket);
    const synced = event(socket, 'sync');
    const session = event(socket, 'session');
    socket.connect();
    const snapshot = await synced;
    await session;
    const doc = new Y.Doc();
    Y.applyUpdate(doc, new Uint8Array(snapshot));
    return { socket, doc };
}
async function fixture() {
    const doc = await prisma.document.create({
        data: { title: 'Durability fixture', ownerId: owner.id },
    });
    docs.add(doc.id);
    return doc;
}
async function append(sender, receiver, text) {
    const received = event(receiver.socket, 'update');
    sender.doc.getText('body').insert(sender.doc.getText('body').length, text);
    sender.socket.emit('update', Buffer.from(Y.encodeStateAsUpdate(sender.doc)));
    Y.applyUpdate(receiver.doc, new Uint8Array(await received));
}
function disconnect(...clients) {
    for (const client of clients) {
        client.socket.disconnect();
        sockets.delete(client.socket);
        client.doc.destroy();
    }
}
async function content(docId) {
    const row = await prisma.document.findUniqueOrThrow({ where: { id: docId } });
    const doc = new Y.Doc();
    try {
        if (row.yjsSnapshot) Y.applyUpdate(doc, new Uint8Array(row.yjsSnapshot));
        return doc.getText('body').toString();
    } finally {
        doc.destroy();
    }
}
before(async () => {
    pool = new Pool({ connectionString: testUrl });
    for (const table of [
        'users',
        'documents',
        'doc_permissions',
        'notifications',
        'refresh_tokens',
    ]) {
        const result = await pool.query(`SELECT count(*)::int AS count FROM ${table}`);
        assert.equal(result.rows[0].count, 0, `refusing existing data in ${table}`);
    }
    app = await NestFactory.create(AppModule, { logger: false });
    app.setGlobalPrefix('api/v1');
    installMigrationFence(app, false, 'durability-fixture-boot');
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
    prisma = app.get(PrismaService);
    collab = app.get(CollabService);
    gateway = app.get(CollabGateway);
    owner = await prisma.user.create({
        data: { displayName: 'Durability fixture', email: 'durability@example.invalid' },
    });
    token = app.get(TokenService).generateAccessToken({ sub: owner.id, email: owner.email });
});
after(async () => {
    for (const socket of sockets) socket.disconnect();
    if (app) {
        await delay(5500);
        for (const id of docs) await collab.cleanupDoc(id);
        if (owner) await prisma.user.delete({ where: { id: owner.id } });
        await app.close();
    }
    await pool?.end();
    mock.restoreAll();
});

test('cleanup waits for blocked checkpoint and saves newer socket edits before eviction', async () => {
    const row = await fixture();
    const first = await open(row.id),
        second = await open(row.id);
    const lock = await pool.connect();
    let pending,
        cleanup,
        settled = false;
    try {
        await append(first, second, 'first');
        await lock.query('BEGIN');
        await lock.query('SELECT id FROM documents WHERE id=$1 FOR UPDATE', [row.id]);
        pending = collab.saveSnapshot(row.id);
        // Confirm the real PostgreSQL update is blocked by our row lock, without a timing guess.
        for (let attempt = 0; attempt < 100; attempt++) {
            const waiting = await pool.query(
                "SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE '%UPDATE%documents%'",
            );
            if (waiting.rowCount) break;
            if (attempt === 99) assert.fail('checkpoint did not reach blocked UPDATE');
            await delay(20);
        }
        await append(first, second, ' second');
        disconnect(first, second);
        cleanup = collab.cleanupDoc(row.id).then(() => {
            settled = true;
        });
        await delay(50);
        assert.equal(settled, false, 'cleanup must await the in-flight write');
    } finally {
        await lock.query('ROLLBACK');
        lock.release();
        await pending;
        await cleanup;
        if (sockets.has(first.socket)) disconnect(first);
        if (sockets.has(second.socket)) disconnect(second);
    }
    assert.equal(await content(row.id), 'first second');
    const reopened = await open(row.id);
    try {
        assert.equal(reopened.doc.getText('body').toString(), 'first second');
    } finally {
        disconnect(reopened);
    }
});

test('idle document does not write snapshots; real edit advances one checkpoint', async () => {
    const row = await fixture();
    const first = await open(row.id),
        second = await open(row.id);
    try {
        await collab.saveSnapshot(row.id);
        assert.equal(
            (await prisma.document.findUniqueOrThrow({ where: { id: row.id } })).snapshotUpdatedAt,
            null,
        );
        await append(first, second, 'change');
        await collab.saveSnapshot(row.id);
        const saved = await prisma.document.findUniqueOrThrow({ where: { id: row.id } });
        assert.ok(saved.snapshotUpdatedAt);
        await delay(25);
        await collab.saveSnapshot(row.id);
        const unchanged = await prisma.document.findUniqueOrThrow({ where: { id: row.id } });
        assert.deepEqual(unchanged.snapshotUpdatedAt, saved.snapshotUpdatedAt);
        assert.deepEqual(unchanged.updatedAt, saved.updatedAt);
    } finally {
        disconnect(first, second);
    }
});

test('copy stays coherent while a checkpoint is in flight and after room eviction', async () => {
    const row = await fixture();
    const first = await open(row.id),
        second = await open(row.id);
    const lock = await pool.connect();
    let saving;
    const copy = async () => {
        const result = await request(app.getHttpServer())
            .post(`/api/v1/docs/${row.id}/copy`)
            .set('Authorization', `Bearer ${token}`)
            .expect(201);
        docs.add(result.body.data.id);
        return result.body.data.id;
    };
    let liveCopy;
    try {
        await append(first, second, 'first');
        await lock.query('BEGIN');
        await lock.query('SELECT id FROM documents WHERE id=$1 FOR UPDATE', [row.id]);
        saving = collab.saveSnapshot(row.id);
        for (let attempt = 0; attempt < 100; attempt++) {
            const waiting = await pool.query(
                "SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE '%UPDATE%documents%'",
            );
            if (waiting.rowCount) break;
            if (attempt === 99) assert.fail('checkpoint did not reach blocked UPDATE');
            await delay(20);
        }
        await append(first, second, ' second');
        liveCopy = await copy();
        assert.equal(await content(liveCopy), 'first second');
        assert.equal(await content(row.id), '');
        await append(first, second, ' third');
    } finally {
        await lock.query('ROLLBACK');
        lock.release();
        await saving;
        disconnect(first, second);
    }
    await collab.cleanupDoc(row.id);
    const coldCopy = await copy();
    assert.equal(await content(liveCopy), 'first second');
    assert.equal(await content(coldCopy), 'first second third');
    assert.equal(await content(row.id), 'first second third');
    await assert.rejects(collab.snapshotForCopy('missing-fixture'), {
        message: 'Document not found',
    });
});

test('liveness is independent of database probe; readiness keeps its existing response', async () => {
    const server = app.getHttpServer();
    const health = app.get(HealthService);
    const checked = mock.method(health, 'check', () => {
        throw new Error('readiness attempted');
    });
    try {
        for (const path of ['/api/v1/health', '/api/v1/health/live', '/api/v1/health/']) {
            const live = await request(server)
                .get(path)
                .expect(200)
                .expect('X-CollabDocs-Migration-Fence', 'false')
                .expect('Cache-Control', 'no-store');
            assert.equal(live.body.status, 'ok');
            assert.equal('checks' in live.body, false);
            await request(server)
                .head(path)
                .expect(200)
                .expect('X-CollabDocs-Boot-ID', 'durability-fixture-boot');
        }
        await request(server).get('/api/v1/health/ready/').expect(404);
        await request(server).post('/api/v1/health/ready').expect(404);
        assert.equal(checked.mock.callCount(), 0);
    } finally {
        checked.mock.restore();
    }
    const ready = await request(server).get('/api/v1/health/ready').expect(200);
    assert.equal(ready.body.checks.database.status, 'ok');
});

test('room that rejoins during final checkpoint keeps its original active Yjs instance', async () => {
    const row = await fixture();
    const first = await open(row.id),
        second = await open(row.id);
    await append(first, second, 'initial');
    const active = await collab.getOrCreateDoc(row.id);
    const lock = await pool.connect();
    let pending, reopened;
    try {
        await lock.query('BEGIN');
        await lock.query('SELECT id FROM documents WHERE id=$1 FOR UPDATE', [row.id]);
        disconnect(first, second);
        // Explicitly exercise the same occupancy predicate used by the disconnect timer.
        pending = collab.cleanupDoc(row.id, () => gateway.canEvict(row.id));
        for (let attempt = 0; attempt < 100; attempt++) {
            const waiting = await pool.query(
                "SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE '%UPDATE%documents%'",
            );
            if (waiting.rowCount) break;
            if (attempt === 99) assert.fail('checkpoint did not reach blocked UPDATE');
            await delay(20);
        }
        reopened = await open(row.id);
        assert.equal(reopened.doc.getText('body').toString(), 'initial');
    } finally {
        await lock.query('ROLLBACK');
        lock.release();
        await pending;
        if (reopened) disconnect(reopened);
    }
    assert.equal(await collab.getOrCreateDoc(row.id), active);
});

test('failed checkpoint leaves unsaved data in memory for retry and successful cleanup', async () => {
    const row = await fixture();
    const first = await open(row.id),
        second = await open(row.id);
    await append(first, second, 'retained edit');
    disconnect(first, second);
    const active = await collab.getOrCreateDoc(row.id);
    // Inject the transient failure in the actual disposable PostgreSQL instance.
    await pool.query(`CREATE FUNCTION durability_fail_checkpoint() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'injected temporary database failure'; END; $$`);
    await pool.query(`CREATE TRIGGER durability_fail_checkpoint BEFORE UPDATE ON documents
        FOR EACH ROW EXECUTE FUNCTION durability_fail_checkpoint()`);
    try {
        await assert.rejects(collab.cleanupDoc(row.id), /temporary database failure/);
        assert.equal(await collab.getOrCreateDoc(row.id), active);
        assert.equal(active.getText('body').toString(), 'retained edit');
    } finally {
        await pool.query('DROP TRIGGER durability_fail_checkpoint ON documents');
        await pool.query('DROP FUNCTION durability_fail_checkpoint()');
    }
    await collab.cleanupDoc(row.id);
    assert.equal(await content(row.id), 'retained edit');
});

test('pending admission pins the current Yjs instance across cleanup and an abandoned join releases it', async () => {
    const row = await fixture();
    const first = await open(row.id),
        second = await open(row.id);
    await append(first, second, 'pending admission checkpoint');
    const active = await collab.getOrCreateDoc(row.id);
    disconnect(first, second);
    const original = collab.authorizeUserForDocument.bind(collab);
    const entered = Promise.withResolvers(),
        resume = Promise.withResolvers(),
        completed = Promise.withResolvers();
    let calls = 0;
    const stub = mock.method(collab, 'authorizeUserForDocument', async (userId, docId) => {
        if (docId === row.id && ++calls === 2) {
            entered.resolve();
            await resume.promise;
            try {
                return await original(userId, docId);
            } finally {
                completed.resolve();
            }
        }
        return original(userId, docId);
    });
    const pending = io(`${baseUrl}/docs`, {
        autoConnect: false,
        reconnection: false,
        transports: ['websocket'],
        auth: { token, docId: row.id },
    });
    sockets.add(pending);
    try {
        pending.connect();
        await Promise.race([
            entered.promise,
            delay(5000).then(() => {
                throw Error('Pending admission not reached');
            }),
        ]);
        assert.equal(gateway.server.adapter.rooms.get(row.id), undefined);
        const error = event(pending, 'error');
        assert.equal(await pending.timeout(5000).emitWithAck('update', Buffer.from([0])), false);
        assert.match((await error).message, /uninitialized/);
        await collab.cleanupDoc(row.id, () => gateway.canEvict(row.id));
        assert.equal(await collab.getOrCreateDoc(row.id), active);
        assert.equal(await content(row.id), 'pending admission checkpoint');
        const socket = gateway.server.sockets.get(pending.id);
        const closed = event(socket, 'disconnect');
        pending.disconnect();
        await closed;
        resume.resolve();
        await completed.promise;
        await new Promise(setImmediate);
        assert.equal(gateway.canEvict(row.id), true);
        await collab.cleanupDoc(row.id, () => gateway.canEvict(row.id));
        const checkpoint = await prisma.document.findUniqueOrThrow({ where: { id: row.id } });
        // Repeated disconnect/grace callbacks must be harmless after eviction.
        // Assert idempotent cleanup explicitly, rather than depending on timer interleaving.
        await collab.cleanupDoc(row.id, () => gateway.canEvict(row.id));
        assert.deepEqual(
            (await prisma.document.findUniqueOrThrow({ where: { id: row.id } })).snapshotUpdatedAt,
            checkpoint.snapshotUpdatedAt,
        );
        assert.notEqual(await collab.getOrCreateDoc(row.id), active);
        const reopened = await open(row.id);
        try {
            assert.equal(reopened.doc.getText('body').toString(), 'pending admission checkpoint');
        } finally {
            disconnect(reopened);
        }
    } finally {
        resume.resolve();
        stub.mock.restore();
        pending.disconnect();
        sockets.delete(pending);
    }
});

test('an authorization outage leaves the existing checkpoint intact and replay persists exactly once after recovery', async () => {
    const row = await fixture();
    const first = await open(row.id),
        peer = await open(row.id);
    await append(first, peer, 'committed checkpoint');
    await collab.saveSnapshot(row.id);
    const before = await prisma.document.findUniqueOrThrow({ where: { id: row.id } });
    first.doc.getText('body').insert(first.doc.getText('body').length, ' retained edit');
    const pending = Buffer.from(Y.encodeStateAsUpdate(first.doc));
    // A real temporary PostgreSQL authorization lookup failure, isolated to this fixture.
    await pool.query('ALTER TABLE documents RENAME TO durability_auth_unavailable');
    try {
        const unavailable = event(first.socket, 'access-unavailable');
        const closed = event(first.socket, 'disconnect');
        let revoked = false;
        first.socket.once('access-revoked', () => (revoked = true));
        first.socket.emit('update', pending);
        assert.equal((await unavailable).docId, row.id);
        await closed;
        assert.equal(revoked, false);
        assert.equal(
            (await collab.getOrCreateDoc(row.id)).getText('body').toString(),
            'committed checkpoint',
        );
        assert.equal(peer.doc.getText('body').toString(), 'committed checkpoint');
    } finally {
        await pool.query('ALTER TABLE durability_auth_unavailable RENAME TO documents');
        disconnect(first);
    }
    const after = await prisma.document.findUniqueOrThrow({ where: { id: row.id } });
    assert.deepEqual(after.yjsSnapshot, before.yjsSnapshot);
    assert.deepEqual(after.snapshotUpdatedAt, before.snapshotUpdatedAt);
    const recovered = await open(row.id);
    try {
        const relay = event(peer.socket, 'update');
        assert.equal(await recovered.socket.timeout(5000).emitWithAck('update', pending), true);
        Y.applyUpdate(peer.doc, new Uint8Array(await relay));
        assert.equal(peer.doc.getText('body').toString(), 'committed checkpoint retained edit');
        assert.equal(await recovered.socket.timeout(5000).emitWithAck('update', pending), true);
        await collab.saveSnapshot(row.id);
        assert.equal(await content(row.id), 'committed checkpoint retained edit');
    } finally {
        disconnect(peer, recovered);
    }
    await collab.cleanupDoc(row.id);
    const rehydrated = await open(row.id);
    try {
        assert.equal(
            rehydrated.doc.getText('body').toString(),
            'committed checkpoint retained edit',
        );
    } finally {
        disconnect(rehydrated);
    }
});

test('graceful shutdown checkpoints unsaved active edits before disconnecting PostgreSQL', async () => {
    const row = await fixture();
    const first = await open(row.id),
        second = await open(row.id);
    await append(first, second, 'shutdown content');
    // Trigger Nest shutdown with active sockets still connected, not a manual save.
    await app.close();
    app = undefined;
    for (const client of [first, second]) {
        client.doc.destroy();
        sockets.delete(client.socket);
    }
    const result = await pool.query('SELECT "yjsSnapshot" AS snapshot FROM documents WHERE id=$1', [
        row.id,
    ]);
    const ydoc = new Y.Doc();
    try {
        assert.ok(result.rows[0].snapshot);
        Y.applyUpdate(ydoc, new Uint8Array(result.rows[0].snapshot));
        assert.equal(ydoc.getText('body').toString(), 'shutdown content');
    } finally {
        ydoc.destroy();
        await pool.query('DELETE FROM users WHERE id=$1', [owner.id]);
    }
});
