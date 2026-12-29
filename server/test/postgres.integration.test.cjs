const assert = require('node:assert/strict');
const { before, after, test, mock } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { Pool } = require('pg');
const request = require('supertest');
const { io } = require('socket.io-client');
const Y = require('yjs');
const { OAuth2Client } = require('google-auth-library');
const { NestFactory } = require('@nestjs/core');
const { ValidationPipe } = require('@nestjs/common');
const cookieParser = require('cookie-parser');

// Never run against an environment database by default. This suite requires a
// specifically named, disposable local database and refuses non-empty fixtures.
const testUrl = process.env.TEST_DATABASE_URL;
assert.ok(testUrl, 'TEST_DATABASE_URL is required; see test/README.md');
const url = new URL(testUrl);
assert.ok(['postgres:', 'postgresql:'].includes(url.protocol));
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
assert.equal(url.pathname, '/collabdocs_test');
assert.equal(url.search, '', 'connection overrides are not permitted in test database URLs');
assert.equal(url.hash, '');
Object.assign(process.env, {
    DATABASE_URL: testUrl,
    DIRECT_URL: testUrl,
    NODE_ENV: 'test',
    COLLABDOCS_MIGRATION_FENCE: 'false',
    GOOGLE_CLIENT_ID: 'test-client-id',
    JWT_ACCESS_SECRET: 'disposable-ci-access-secret',
    JWT_REFRESH_SECRET: 'disposable-ci-refresh-secret',
    JWT_ACCESS_EXPIRES_IN_MINUTES: '15',
    JWT_REFRESH_TOKEN_EXPIRES_IN_DAYS: '7',
    SALT_ROUNDS: '4',
    CLIENT_URL: 'http://localhost:4200',
    // Blank rather than delete: an existing development .env must not restore these credentials.
    GEMINI_API_KEY: '',
    CLOUDINARY_CLOUD_NAME: '',
    CLOUDINARY_API_KEY: '',
    CLOUDINARY_API_SECRET: '',
});

const { AppModule } = require('../dist/app.module');
const { PrismaService } = require('../dist/prisma/prisma.service');
const { CollabService } = require('../dist/collab/collab.service');
const { TokenService } = require('../dist/auth/token.service');
const clients = new Set();
const users = [];
let app, prisma, server, baseUrl, collab, tokens;

function cookieValue(response) {
    const cookie = response.headers['set-cookie']?.find((value) =>
        value.startsWith('refreshToken='),
    );
    assert.ok(cookie, 'expected refresh cookie');
    assert.match(cookie, /HttpOnly/i);
    return cookie.split(';')[0];
}

function bearer(user) {
    return `Bearer ${user.accessToken}`;
}

function receive(socket, event) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            socket.off(event, listener);
            reject(new Error(`Timed out waiting for ${event}`));
        }, 5000);
        function listener(value) {
            clearTimeout(timer);
            resolve(value);
        }
        socket.once(event, listener);
    });
}

async function openDocument(user, docId) {
    const socket = io(`${baseUrl}/docs`, {
        autoConnect: false,
        reconnection: false,
        transports: ['websocket'],
        auth: { token: user.accessToken, docId },
    });
    clients.add(socket);
    const sync = receive(socket, 'sync');
    const session = receive(socket, 'session');
    socket.connect();
    const [snapshot, role] = await Promise.all([sync, session]);
    return { socket, snapshot, role: role.role };
}

function disconnect(socket) {
    socket.disconnect();
    clients.delete(socket);
}

async function createDocument(owner, title = 'Test document') {
    const response = await request(server)
        .post('/api/v1/docs')
        .set('Authorization', bearer(owner))
        .send({ title })
        .expect(201);
    assert.equal(response.body.data.title, title);
    return response.body.data.id;
}

async function grant(owner, user, docId, permission) {
    const res = await request(server)
        .post('/api/v1/share/email')
        .set('Authorization', bearer(owner))
        .send({
            docId,
            email: user.email,
            permission,
        })
        .expect(200);
    assert.equal(res.body.data.permission, permission);
}

before(async () => {
    // Check the actual database before booting an app that runs lifecycle jobs.
    const pool = new Pool({ connectionString: testUrl });
    try {
        const result = await pool.query(
            'SELECT current_database() AS name, count(*)::int AS users FROM users',
        );
        assert.equal(result.rows[0].name, 'collabdocs_test');
        assert.equal(result.rows[0].users, 0, 'refusing a database containing user data');
        for (const table of ['documents', 'doc_permissions', 'notifications', 'refresh_tokens']) {
            const rows = await pool.query(`SELECT count(*)::int AS count FROM ${table}`);
            assert.equal(rows.rows[0].count, 0, `refusing a nonempty ${table}`);
        }
    } finally {
        await pool.end();
    }

    // Only the third-party identity verification is stubbed. Application auth,
    // JWT signing, guards, database, HTTP and WebSocket transport are real.
    mock.method(OAuth2Client.prototype, 'verifyIdToken', async ({ idToken }) => {
        if (!['owner', 'editor', 'viewer', 'outsider'].includes(idToken)) {
            throw new Error('Invalid fixture identity');
        }
        return {
            getPayload: () => ({
                sub: `fixture-${idToken}`,
                email: `${idToken}@example.invalid`,
                name: idToken,
            }),
        };
    });
    app = await NestFactory.create(AppModule, { logger: false });
    app.use(cookieParser());
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
        new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    await app.listen(0, '127.0.0.1');
    server = app.getHttpServer();
    baseUrl = await app.getUrl();
    prisma = app.get(PrismaService);
    collab = app.get(CollabService);
    tokens = app.get(TokenService);
    for (const idToken of ['owner', 'editor', 'viewer', 'outsider']) {
        const result = await request(server)
            .post('/api/v1/auth/google')
            .send({ idToken })
            .expect(200);
        assert.ok(result.body.data.accessToken);
        users.push({
            id: result.body.data.user.id,
            email: result.body.data.user.email,
            accessToken: result.body.data.accessToken,
            cookie: cookieValue(result),
        });
    }
});

after(async () => {
    for (const socket of clients) socket.disconnect();
    // The production gateway intentionally defers empty-room cleanup for 5s.
    // Let those callbacks finish while Postgres is still connected.
    if (app) await delay(5500);
    try {
        if (prisma && users.length) {
            await prisma.user.deleteMany({ where: { id: { in: users.map((user) => user.id) } } });
        }
    } finally {
        await app?.close();
        mock.restoreAll();
    }
});

test('database health, Google identity verification and guarded routes', async () => {
    const health = await request(server).get('/api/v1/health').expect(200);
    assert.equal(health.body.checks.database.status, 'ok');
    await request(server).post('/api/v1/auth/google').send({ idToken: 'invalid' }).expect(401);
    await request(server).get('/api/v1/docs').expect(401);
    await request(server).get('/api/v1/docs').set('Authorization', 'Bearer invalid').expect(401);
    const owner = users[0];
    const me = await request(server)
        .get('/api/v1/users/me')
        .set('Authorization', bearer(owner))
        .expect(200);
    assert.equal(me.body.data.email, owner.email);
    assert.ok(!('password' in me.body.data));
});

test('refresh token is hashed at rest, rotated, rejected after rotation and logout', async () => {
    const user = users[3];
    const old = decodeURIComponent(user.cookie.slice('refreshToken='.length));
    const stored = await prisma.refreshToken.findMany({ where: { userId: user.id } });
    assert.equal(stored.length, 1);
    assert.match(stored[0].token, /^[a-f0-9]{64}$/);
    assert.notEqual(stored[0].token, old);
    const refreshed = await request(server)
        .post('/api/v1/auth/refresh')
        .set('Cookie', user.cookie)
        .expect(200);
    const nextCookie = cookieValue(refreshed);
    assert.notEqual(nextCookie, user.cookie);
    assert.equal(tokens.verifyAccessToken(refreshed.body.data.accessToken).sub, user.id);
    await request(server).post('/api/v1/auth/refresh').set('Cookie', user.cookie).expect(401);
    await request(server).post('/api/v1/auth/logout').set('Cookie', nextCookie).expect(200);
    await request(server).post('/api/v1/auth/refresh').set('Cookie', nextCookie).expect(401);
    assert.equal(await prisma.refreshToken.count({ where: { userId: user.id } }), 0);
});

test('same-second independent sessions and one-time concurrent refresh', async () => {
    const user = users[0];
    const originalNow = Date.now;
    const time = originalNow();
    Date.now = () => time;
    try {
        const one = await request(server)
            .post('/api/v1/auth/google')
            .send({ idToken: 'owner' })
            .expect(200);
        const two = await request(server)
            .post('/api/v1/auth/google')
            .send({ idToken: 'owner' })
            .expect(200);
        const cookie = cookieValue(one);
        assert.notEqual(cookie, cookieValue(two));
        const attempts = await Promise.all(
            [1, 2].map(() => request(server).post('/api/v1/auth/refresh').set('Cookie', cookie)),
        );
        assert.deepEqual(attempts.map((r) => r.status).sort(), [200, 401]);
        const rotated = cookieValue(attempts.find((r) => r.status === 200));
        assert.notEqual(rotated, cookie);
        await request(server).post('/api/v1/auth/refresh').set('Cookie', cookie).expect(401);
        await request(server).post('/api/v1/auth/logout').set('Cookie', rotated).expect(200);
        await request(server)
            .post('/api/v1/auth/logout')
            .set('Cookie', cookieValue(two))
            .expect(200);
        assert.equal(await prisma.refreshToken.count({ where: { userId: user.id } }), 1);
    } finally {
        Date.now = originalNow;
    }
});

test('document CRUD, list, input validation, authorization and copying', async () => {
    const [owner, editor, viewer, outsider] = users;
    const docId = await createDocument(owner, 'Quarterly plan');
    const list = await request(server)
        .get('/api/v1/docs')
        .set('Authorization', bearer(owner))
        .expect(200);
    assert.ok(list.body.data.myDocuments.documents.some((doc) => doc.id === docId));
    await request(server)
        .post('/api/v1/docs')
        .set('Authorization', bearer(owner))
        .send({ title: 42 })
        .expect(400);
    await request(server)
        .get(`/api/v1/docs/${docId}`)
        .set('Authorization', bearer(outsider))
        .expect(403);
    await grant(owner, editor, docId, 'EDITOR');
    await grant(owner, viewer, docId, 'VIEWER');
    const editorList = await request(server)
        .get('/api/v1/docs')
        .set('Authorization', bearer(editor))
        .expect(200);
    assert.ok(
        editorList.body.data.sharedWithMe.documents.some(
            (doc) => doc.id === docId && doc.permission === 'EDITOR',
        ),
    );
    await request(server)
        .get(`/api/v1/docs/${docId}`)
        .set('Authorization', bearer(viewer))
        .expect(200);
    await request(server)
        .patch(`/api/v1/docs/${docId}`)
        .set('Authorization', bearer(viewer))
        .send({ title: 'Rejected' })
        .expect(403);
    const changed = await request(server)
        .patch(`/api/v1/docs/${docId}`)
        .set('Authorization', bearer(editor))
        .send({ title: 'Revised plan' })
        .expect(200);
    assert.equal(changed.body.data.title, 'Revised plan');
    const copy = await request(server)
        .post(`/api/v1/docs/${docId}/copy`)
        .set('Authorization', bearer(viewer))
        .expect(201);
    assert.notEqual(copy.body.data.id, docId);
    assert.equal(copy.body.data.ownerId, viewer.id);
    await request(server)
        .delete(`/api/v1/docs/${docId}`)
        .set('Authorization', bearer(editor))
        .expect(403);
    await request(server)
        .delete(`/api/v1/docs/${docId}`)
        .set('Authorization', bearer(owner))
        .expect(200);
    await request(server)
        .get(`/api/v1/docs/${docId}`)
        .set('Authorization', bearer(owner))
        .expect(404);
    assert.equal(await prisma.docPermission.count({ where: { docId } }), 0);
});

test('access request, duplicate protection, owner approval and revocation', async () => {
    const [owner, , viewer, outsider] = users;
    const docId = await createDocument(owner);
    const created = await request(server)
        .post('/api/v1/share/request-access')
        .set('Authorization', bearer(outsider))
        .send({ docId, permission: 'EDITOR' })
        .expect(201);
    const notificationId = created.body.data.id;
    await request(server)
        .post('/api/v1/share/request-access')
        .set('Authorization', bearer(outsider))
        .send({ docId, permission: 'EDITOR' })
        .expect(409);
    await request(server)
        .patch(`/api/v1/share/resolve-request/${notificationId}`)
        .set('Authorization', bearer(viewer))
        .send({ action: 'APPROVE', grantedPermission: 'VIEWER' })
        .expect(403);
    await request(server)
        .patch(`/api/v1/share/resolve-request/${notificationId}`)
        .set('Authorization', bearer(owner))
        .send({ action: 'APPROVE', grantedPermission: 'VIEWER' })
        .expect(200);
    const notifications = await request(server)
        .get('/api/v1/notifications')
        .set('Authorization', bearer(outsider))
        .expect(200);
    assert.ok(
        notifications.body.data.some(
            (entry) => entry.docId === docId && entry.type === 'PERMISSION_CHANGED',
        ),
    );
    await request(server)
        .get(`/api/v1/docs/${docId}`)
        .set('Authorization', bearer(outsider))
        .expect(200);
    await request(server)
        .delete(`/api/v1/share/${docId}/users/${outsider.id}`)
        .set('Authorization', bearer(owner))
        .expect(200);
    await request(server)
        .get(`/api/v1/docs/${docId}`)
        .set('Authorization', bearer(outsider))
        .expect(403);
});

test('real WebSocket room relays Yjs updates, rejects viewer writes, revokes live access and persists binary snapshots', async () => {
    const [owner, editor, viewer] = users;
    const docId = await createDocument(owner, 'Collaboration test');
    await grant(owner, editor, docId, 'EDITOR');
    await grant(owner, viewer, docId, 'VIEWER');
    const ownerSession = await openDocument(owner, docId);
    const editorSession = await openDocument(editor, docId);
    const viewerSession = await openDocument(viewer, docId);
    assert.deepEqual(
        [ownerSession.role, editorSession.role, viewerSession.role],
        ['OWNER', 'EDITOR', 'VIEWER'],
    );
    const local = new Y.Doc();
    const remote = new Y.Doc();
    try {
        Y.applyUpdate(local, new Uint8Array(ownerSession.snapshot));
        Y.applyUpdate(remote, new Uint8Array(editorSession.snapshot));
        const editorUpdate = receive(editorSession.socket, 'update');
        const viewerUpdate = receive(viewerSession.socket, 'update');
        local.getText('body').insert(0, 'shared text');
        ownerSession.socket.emit('update', Buffer.from(Y.encodeStateAsUpdate(local)));
        const [received, receivedViewer] = await Promise.all([editorUpdate, viewerUpdate]);
        Y.applyUpdate(remote, new Uint8Array(received));
        assert.equal(remote.getText('body').toString(), 'shared text');
        assert.deepEqual(Buffer.from(receivedViewer), Buffer.from(received));

        const rejected = receive(viewerSession.socket, 'error');
        const unauthorized = new Y.Doc();
        unauthorized.getText('body').insert(0, 'forbidden');
        viewerSession.socket.emit('update', Buffer.from(Y.encodeStateAsUpdate(unauthorized)));
        unauthorized.destroy();
        assert.match((await rejected).message, /Viewers cannot edit/);
        assert.equal(
            (await collab.getOrCreateDoc(docId)).getText('body').toString(),
            'shared text',
        );

        const revoked = receive(editorSession.socket, 'access-revoked');
        const closed = receive(editorSession.socket, 'disconnect');
        await request(server)
            .delete(`/api/v1/share/${docId}/users/${editor.id}`)
            .set('Authorization', bearer(owner))
            .expect(200);
        assert.equal((await revoked).docId, docId);
        await closed;
        assert.equal(editorSession.socket.connected, false);

        await collab.saveSnapshot(docId);
        const persisted = await prisma.document.findUniqueOrThrow({ where: { id: docId } });
        assert.ok(persisted.yjsSnapshot.byteLength > 0);
        assert.ok(persisted.snapshotUpdatedAt);
        const restarted = new Y.Doc();
        try {
            Y.applyUpdate(restarted, new Uint8Array(persisted.yjsSnapshot));
            assert.equal(restarted.getText('body').toString(), 'shared text');
        } finally {
            restarted.destroy();
        }
    } finally {
        local.destroy();
        remote.destroy();
        disconnect(ownerSession.socket);
        disconnect(editorSession.socket);
        disconnect(viewerSession.socket);
    }
});

test('public link roles match REST and live sessions, including restriction and explicit precedence', async () => {
    const [owner, editor, viewer, outsider] = users;
    const docId = await createDocument(owner, 'Public link roles');
    const publicRole = (publicAccess) =>
        request(server)
            .patch(`/api/v1/share/${docId}/public-access`)
            .set('Authorization', bearer(owner))
            .send({ publicAccess })
            .expect(200);
    await publicRole('VIEWER');
    await request(server)
        .get(`/api/v1/docs/${docId}`)
        .set('Authorization', bearer(outsider))
        .expect(200);
    await request(server)
        .patch(`/api/v1/docs/${docId}`)
        .set('Authorization', bearer(outsider))
        .send({ title: 'Rejected' })
        .expect(403);
    const outside = await openDocument(outsider, docId);
    assert.equal(outside.role, 'VIEWER');
    const upgraded = receive(outside.socket, 'session');
    await publicRole('EDITOR');
    assert.equal((await upgraded).role, 'EDITOR');
    await request(server)
        .patch(`/api/v1/docs/${docId}`)
        .set('Authorization', bearer(outsider))
        .send({ title: 'Allowed' })
        .expect(200);
    await grant(owner, viewer, docId, 'VIEWER');
    await grant(owner, editor, docId, 'EDITOR');
    const v = await openDocument(viewer, docId);
    const e = await openDocument(editor, docId);
    const o = await openDocument(owner, docId);
    assert.deepEqual([v.role, e.role, o.role], ['VIEWER', 'EDITOR', 'OWNER']);
    await request(server)
        .patch(`/api/v1/docs/${docId}`)
        .set('Authorization', bearer(viewer))
        .send({ title: 'Rejected' })
        .expect(403);
    const revoked = receive(outside.socket, 'access-revoked');
    const closed = receive(outside.socket, 'disconnect');
    await publicRole(null);
    await revoked;
    await closed;
    assert.equal(outside.socket.connected, false);
    assert.equal(v.socket.connected, true);
    assert.equal(e.socket.connected, true);
    assert.equal(o.socket.connected, true);
    await request(server)
        .get(`/api/v1/docs/${docId}`)
        .set('Authorization', bearer(outsider))
        .expect(403);
    for (const s of [outside, v, e, o]) disconnect(s.socket);
});

test('role downgrade immediately rejects Yjs writes; removal falls back to public viewer', async () => {
    const [owner, editor] = users;
    const docId = await createDocument(owner, 'Live downgrade');
    await grant(owner, editor, docId, 'EDITOR');
    const o = await openDocument(owner, docId);
    const e = await openDocument(editor, docId);
    const changed = receive(e.socket, 'session');
    await grant(owner, editor, docId, 'VIEWER');
    assert.equal((await changed).role, 'VIEWER');
    const local = new Y.Doc();
    try {
        local.getText('body').insert(0, 'forbidden');
        const rejected = receive(e.socket, 'error');
        e.socket.emit('update', Buffer.from(Y.encodeStateAsUpdate(local)));
        assert.match((await rejected).message, /Viewers cannot edit/);
        assert.equal((await collab.getOrCreateDoc(docId)).getText('body').toString(), '');
        await request(server)
            .patch(`/api/v1/share/${docId}/public-access`)
            .set('Authorization', bearer(owner))
            .send({ publicAccess: 'VIEWER' })
            .expect(200);
        const promoted = receive(e.socket, 'session');
        await grant(owner, editor, docId, 'EDITOR');
        assert.equal((await promoted).role, 'EDITOR');
        const fallback = receive(e.socket, 'session');
        await request(server)
            .delete(`/api/v1/share/${docId}/users/${editor.id}`)
            .set('Authorization', bearer(owner))
            .expect(200);
        assert.equal((await fallback).role, 'VIEWER');
        assert.equal(e.socket.connected, true);
        assert.equal(o.socket.connected, true);
    } finally {
        local.destroy();
        disconnect(e.socket);
        disconnect(o.socket);
    }
});

test('access requests resolve exactly once even when read and when decisions race', async () => {
    const [owner, editor, , outsider] = users;
    const docId = await createDocument(owner, 'One decision only');
    const makeRequest = (user) =>
        request(server)
            .post('/api/v1/share/request-access')
            .set('Authorization', bearer(user))
            .send({ docId, permission: 'EDITOR' });
    const first = await makeRequest(editor).expect(201);
    const id = first.body.data.id;
    await request(server)
        .patch(`/api/v1/notifications/${id}/read`)
        .set('Authorization', bearer(owner))
        .expect(200);
    await makeRequest(editor).expect(409);
    const decide = (id, action, permission) =>
        request(server)
            .patch(`/api/v1/share/resolve-request/${id}`)
            .set('Authorization', bearer(owner))
            .send({ action, grantedPermission: permission });
    const approve = await decide(id, 'APPROVE', 'VIEWER').expect(200);
    assert.equal(approve.body.data.meta.resolvedAction, 'APPROVE');
    await decide(id, 'APPROVE', 'EDITOR').expect(409);
    await decide(id, 'DENY', 'EDITOR').expect(409);
    const explicit = await prisma.docPermission.findUnique({
        where: { docId_userId: { docId, userId: editor.id } },
    });
    assert.equal(explicit.permission, 'VIEWER');
    assert.equal(
        await prisma.notification.count({
            where: { docId, toUserId: editor.id, type: 'PERMISSION_CHANGED' },
        }),
        1,
    );

    const second = await makeRequest(outsider).expect(201);
    const sid = second.body.data.id;
    const outcomes = await Promise.all([
        decide(sid, 'APPROVE', 'EDITOR'),
        decide(sid, 'DENY', 'VIEWER'),
    ]);
    assert.deepEqual(outcomes.map((x) => x.status).sort(), [200, 409]);
    const stored = await prisma.notification.findUniqueOrThrow({ where: { id: sid } });
    const winner = outcomes.find((x) => x.status === 200).body.data.meta.resolvedAction;
    assert.equal(stored.meta.resolvedAction, winner);
    const grant = await prisma.docPermission.findUnique({
        where: { docId_userId: { docId, userId: outsider.id } },
    });
    const notes = await prisma.notification.count({
        where: { docId, toUserId: outsider.id, type: 'PERMISSION_CHANGED' },
    });
    if (winner === 'APPROVE') {
        assert.equal(grant.permission, 'EDITOR');
        assert.equal(notes, 1);
    } else {
        assert.equal(grant, null);
        assert.equal(notes, 0);
    }
});

test('pending requests survive read retention, duplicate creation is serialized, and failed approval rolls back', async () => {
    const [owner, , viewer] = users;
    const docId = await createDocument(owner, 'Pending retention');
    const makeRequest = () =>
        request(server)
            .post('/api/v1/share/request-access')
            .set('Authorization', bearer(viewer))
            .send({ docId, permission: 'VIEWER' });
    const created = await Promise.all([makeRequest(), makeRequest()]);
    assert.deepEqual(created.map((x) => x.status).sort(), [201, 409]);
    const id = created.find((x) => x.status === 201).body.data.id;
    await request(server)
        .patch(`/api/v1/notifications/${id}/read`)
        .set('Authorization', bearer(owner))
        .expect(200);
    await prisma.notification.update({
        where: { id },
        data: { createdAt: new Date(Date.now() - 10 * 86400000) },
    });
    const list = await request(server)
        .get('/api/v1/notifications')
        .set('Authorization', bearer(owner))
        .expect(200);
    assert.ok(list.body.data.some((x) => x.id === id));
    const { DatabaseSweeperService } = require('../dist/common/services/database-sweeper.service');
    await new DatabaseSweeperService(prisma).performNightlyCleanup();
    assert.ok(await prisma.notification.findUnique({ where: { id } }));

    // Disposable test database only: force notification INSERT failure after the
    // transaction attempts to transition the request and upsert the grant.
    await prisma.$executeRaw`ALTER TABLE notifications ADD CONSTRAINT test_reject_permission_change CHECK (type <> 'PERMISSION_CHANGED') NOT VALID`;
    const approve = () =>
        request(server)
            .patch(`/api/v1/share/resolve-request/${id}`)
            .set('Authorization', bearer(owner))
            .send({ action: 'APPROVE', grantedPermission: 'VIEWER' });
    try {
        await approve().expect(500);
        const pending = await prisma.notification.findUniqueOrThrow({ where: { id } });
        assert.equal(pending.meta.resolvedAction, undefined);
        assert.equal(
            await prisma.docPermission.findUnique({
                where: { docId_userId: { docId, userId: viewer.id } },
            }),
            null,
        );
        assert.equal(
            await prisma.notification.count({
                where: { docId, toUserId: viewer.id, type: 'PERMISSION_CHANGED' },
            }),
            0,
        );
    } finally {
        await prisma.$executeRaw`ALTER TABLE notifications DROP CONSTRAINT test_reject_permission_change`;
    }
    await approve().expect(200);
    assert.equal(
        await prisma.notification.count({
            where: { docId, toUserId: viewer.id, type: 'PERMISSION_CHANGED' },
        }),
        1,
    );
});

test('temporary PG permission lookup failure disconnects without revocation and permits authorized replay', async () => {
    const [owner] = users;
    const docId = await createDocument(owner, 'Temporary authorization failure');
    const initial = await openDocument(owner, docId);
    const local = new Y.Doc();
    local.getText('body').insert(0, 'synthetic pending edit');
    const update = Buffer.from(Y.encodeStateAsUpdate(local));
    // Isolated disposable PG only, always restore before continuing.
    await prisma.$executeRaw`ALTER TABLE documents RENAME TO documents_temporarily_unavailable`;
    try {
        const unavailable = receive(initial.socket, 'access-unavailable');
        const closed = receive(initial.socket, 'disconnect');
        let revoked = false;
        initial.socket.once('access-revoked', () => (revoked = true));
        initial.socket.emit('update', update);
        assert.equal((await unavailable).docId, docId);
        await closed;
        assert.equal(revoked, false);
        assert.equal((await collab.getOrCreateDoc(docId)).getText('body').toString(), '');
    } finally {
        await prisma.$executeRaw`ALTER TABLE documents_temporarily_unavailable RENAME TO documents`;
    }
    const recovered = await openDocument(owner, docId);
    try {
        assert.equal(recovered.role, 'OWNER');
        const ack = await recovered.socket.timeout(5000).emitWithAck('update', update);
        assert.equal(ack, true);
        const duplicate = await recovered.socket.timeout(5000).emitWithAck('update', update);
        assert.equal(duplicate, true);
        await collab.saveSnapshot(docId);
        const row = await prisma.document.findUniqueOrThrow({ where: { id: docId } });
        const verified = new Y.Doc();
        try {
            Y.applyUpdate(verified, new Uint8Array(row.yjsSnapshot));
            assert.equal(verified.getText('body').toString(), 'synthetic pending edit');
        } finally {
            verified.destroy();
        }
    } finally {
        local.destroy();
        disconnect(initial.socket);
        disconnect(recovered.socket);
    }
});
