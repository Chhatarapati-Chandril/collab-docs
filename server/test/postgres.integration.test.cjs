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
        const identities = {
            'reissued-email': { sub: 'different-google-subject', email: 'owner@example.invalid' },
            'owner-renamed-email': { sub: 'fixture-owner', email: 'owner-new@example.invalid' },
            'legacy-login': { sub: 'legacy-provider-subject', email: 'legacy@example.invalid' },
            'conflict-a': { sub: 'conflict-subject-a', email: 'conflict@example.invalid' },
            'conflict-b': { sub: 'conflict-subject-b', email: 'conflict@example.invalid' },
            unverified: {
                sub: 'unverified-subject',
                email: 'unverified@example.invalid',
                email_verified: false,
            },
            'first-login-race': { sub: 'first-login-subject', email: 'race@example.invalid' },
            'second-login-race': { sub: 'second-login-subject', email: 'race@example.invalid' },
        };
        if (identities[idToken]) {
            return {
                getPayload: () => ({ name: idToken, email_verified: true, ...identities[idToken] }),
            };
        }
        if (!['owner', 'editor', 'viewer', 'outsider'].includes(idToken)) {
            throw new Error('Invalid fixture identity');
        }
        return {
            getPayload: () => ({
                sub: `fixture-${idToken}`,
                email: `${idToken}@example.invalid`,
                name: idToken,
                email_verified: true,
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
    const health = await request(server).get('/api/v1/health/ready').expect(200);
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

test('Google identity cannot replace the subject bound to an existing account', async () => {
    const [owner] = users;
    const before = await prisma.refreshToken.count({ where: { userId: owner.id } });
    const docId = await createDocument(owner, 'Private existing account');
    const conflicting = await request(server)
        .post('/api/v1/auth/google')
        .send({ idToken: 'reissued-email' });
    // Same email, different verified subject: must never receive an existing user's session.
    assert.equal(conflicting.status, 401);
    assert.equal(conflicting.headers['set-cookie'], undefined);
    assert.equal(
        (await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })).googleId,
        'fixture-owner',
    );
    assert.equal(await prisma.refreshToken.count({ where: { userId: owner.id } }), before);

    const original = await request(server)
        .post('/api/v1/auth/google')
        .send({ idToken: 'owner-renamed-email' })
        .expect(200);
    assert.equal(original.body.data.user.id, owner.id);
    await request(server)
        .get(`/api/v1/docs/${docId}`)
        .set('Authorization', `Bearer ${original.body.data.accessToken}`)
        .expect(200);
    await request(server)
        .post('/api/v1/auth/logout')
        .set('Cookie', cookieValue(original))
        .expect(200);
    await request(server).post('/api/v1/auth/google').send({ idToken: 'unverified' }).expect(401);
    assert.equal(await prisma.user.count({ where: { googleId: 'unverified-subject' } }), 0);
});

test('Google identity cannot replace a legacy account without a linked provider subject', async () => {
    const legacy = await prisma.user.create({
        data: {
            email: 'legacy@example.invalid',
            displayName: 'Legacy fixture',
            password: 'not-a-real-password-hash',
        },
    });
    try {
        const result = await request(server)
            .post('/api/v1/auth/google')
            .send({ idToken: 'legacy-login' })
            .expect(401);
        assert.equal(result.headers['set-cookie'], undefined);
        const unchanged = await prisma.user.findUniqueOrThrow({ where: { id: legacy.id } });
        assert.equal(unchanged.googleId, null);
        assert.equal(await prisma.refreshToken.count({ where: { userId: legacy.id } }), 0);
    } finally {
        await prisma.user.delete({ where: { id: legacy.id } });
    }
});

// Force both login requests past their read and into real competing INSERTs.
async function raceFirstGoogleLogins(idTokens) {
    const observer = new Pool({ connectionString: testUrl });
    const lock = await observer.connect();
    let pending;
    try {
        await lock.query('BEGIN');
        await lock.query('LOCK TABLE users IN SHARE MODE');
        pending = Promise.all(
            idTokens.map((idToken) =>
                request(server).post('/api/v1/auth/google').send({ idToken }),
            ),
        );
        for (let attempt = 0; attempt < 100; attempt++) {
            const { rows } = await observer.query(
                "SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query ILIKE '%INSERT%users%'",
            );
            if (rows[0].waiting === idTokens.length) break;
            if (attempt === 99) assert.fail('Both initial account INSERTs did not reach the lock');
            await delay(20);
        }
    } finally {
        await lock.query('ROLLBACK');
        lock.release();
        await observer.end();
        if (pending) await pending;
    }
    return pending;
}

test('concurrent first Google logins create one identity and never rebind a conflicting subject', async () => {
    const login = (idToken) => request(server).post('/api/v1/auth/google').send({ idToken });
    const [a, b] = await raceFirstGoogleLogins(['first-login-race', 'first-login-race']);
    // Two tabs completing first-time login must both reach the same user.
    assert.deepEqual([a.status, b.status], [200, 200]);
    assert.equal(a.body.data.user.id, b.body.data.user.id);
    const ownerId = a.body.data.user.id;
    try {
        await login('second-login-race').then((result) => assert.equal(result.status, 401));
        const saved = await prisma.user.findUniqueOrThrow({
            where: { email: 'race@example.invalid' },
        });
        assert.equal(saved.googleId, 'first-login-subject');
        assert.equal(saved.id, ownerId);
        assert.equal(await prisma.refreshToken.count({ where: { userId: ownerId } }), 2);
    } finally {
        await prisma.user.delete({ where: { id: ownerId } });
    }
});

test('concurrent first Google logins with different subjects and one email produce only one account', async () => {
    try {
        const responses = await raceFirstGoogleLogins(['conflict-a', 'conflict-b']);
        assert.deepEqual(responses.map((r) => r.status).sort(), [200, 401]);
        const winner = responses.findIndex((r) => r.status === 200);
        const user = await prisma.user.findUniqueOrThrow({
            where: { email: 'conflict@example.invalid' },
        });
        assert.equal(user.googleId, ['conflict-subject-a', 'conflict-subject-b'][winner]);
        assert.equal(await prisma.refreshToken.count({ where: { userId: user.id } }), 1);
        assert.equal(responses[1 - winner].headers['set-cookie'], undefined);
    } finally {
        await prisma.user.deleteMany({ where: { email: 'conflict@example.invalid' } });
    }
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

test('copy preserves accepted live Yjs edits before a source checkpoint and remains independent', async () => {
    const [owner, , viewer, outsider] = users;
    const docId = await createDocument(owner, 'Live copy source');
    await grant(owner, viewer, docId, 'VIEWER');
    await request(server)
        .post(`/api/v1/docs/${docId}/copy`)
        .set('Authorization', bearer(outsider))
        .expect(403);
    const local = new Y.Doc();
    const source = await openDocument(owner, docId);
    let copySocket;
    try {
        local.getText('content').insert(0, 'Newest accepted edit');
        assert.equal(
            await source.socket
                .timeout(5000)
                .emitWithAck('update', Buffer.from(Y.encodeStateAsUpdate(local))),
            true,
        );
        assert.equal(
            (await prisma.document.findUniqueOrThrow({ where: { id: docId } })).yjsSnapshot,
            null,
            'fixture has not checkpointed yet',
        );
        const copy = await request(server)
            .post(`/api/v1/docs/${docId}/copy`)
            .set('Authorization', bearer(viewer))
            .expect(201);
        const copyId = copy.body.data.id;
        assert.equal(copy.body.data.ownerId, viewer.id);
        assert.notEqual(copyId, docId);
        const copiedSession = await openDocument(viewer, copyId);
        copySocket = copiedSession.socket;
        const saved = await prisma.document.findUniqueOrThrow({ where: { id: copyId } });
        const decoded = new Y.Doc();
        try {
            if (saved.yjsSnapshot) Y.applyUpdate(decoded, new Uint8Array(saved.yjsSnapshot));
            assert.equal(decoded.getText('content').toString(), 'Newest accepted edit');
            const hydratedCopy = new Y.Doc();
            try {
                Y.applyUpdate(hydratedCopy, new Uint8Array(copiedSession.snapshot));
                assert.equal(hydratedCopy.getText('content').toString(), 'Newest accepted edit');
            } finally {
                hydratedCopy.destroy();
            }
            local.getText('content').insert(0, 'Later source edit: ');
            assert.equal(
                await source.socket
                    .timeout(5000)
                    .emitWithAck('update', Buffer.from(Y.encodeStateAsUpdate(local))),
                true,
            );
            const after = await prisma.document.findUniqueOrThrow({ where: { id: copyId } });
            assert.deepEqual(after.yjsSnapshot, saved.yjsSnapshot);
            assert.equal(
                (await prisma.document.findUniqueOrThrow({ where: { id: docId } })).yjsSnapshot,
                null,
                'copy must not force a source write',
            );
        } finally {
            decoded.destroy();
        }
    } finally {
        local.destroy();
        disconnect(source.socket);
        if (copySocket) disconnect(copySocket);
    }
});

test('copy preserves accepted edits from a persisted inactive source without creating a room', async () => {
    const [owner] = users;
    const docId = await createDocument(owner, 'Persisted source');
    const fixture = new Y.Doc();
    try {
        fixture.getText('content').insert(0, 'Persisted content');
        const bytes = Buffer.from(Y.encodeStateAsUpdate(fixture));
        await prisma.document.update({ where: { id: docId }, data: { yjsSnapshot: bytes } });
        const result = await request(server)
            .post(`/api/v1/docs/${docId}/copy`)
            .set('Authorization', bearer(owner))
            .expect(201);
        const copied = await prisma.document.findUniqueOrThrow({
            where: { id: result.body.data.id },
        });
        assert.deepEqual(copied.yjsSnapshot, new Uint8Array(bytes));
        assert.equal(collab.activeDocs.has(docId), false);
    } finally {
        fixture.destroy();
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

test('authentication rejects missing and wrong-kind tokens; database-expired refresh session is consumed safely', async () => {
    const { createHash } = require('node:crypto');
    const [owner] = users;
    await request(server).post('/api/v1/auth/google').send({}).expect(400);
    await request(server)
        .post('/api/v1/auth/google')
        .send({ idToken: 'owner', extra: 'forbidden' })
        .expect(400);
    await request(server).post('/api/v1/auth/refresh').expect(401);
    await request(server)
        .post('/api/v1/auth/refresh')
        .set('Cookie', 'refreshToken=invalid')
        .expect(401);
    await request(server)
        .post('/api/v1/auth/refresh')
        .set('Cookie', `refreshToken=${owner.accessToken}`)
        .expect(401);
    const refreshedIdentity = await request(server)
        .post('/api/v1/auth/google')
        .send({ idToken: 'owner' })
        .expect(200);
    assert.equal(refreshedIdentity.body.data.user.id, owner.id);
    const cookie = cookieValue(refreshedIdentity);
    const raw = decodeURIComponent(cookie.slice('refreshToken='.length));
    await request(server).get('/api/v1/docs').set('Authorization', `Bearer ${raw}`).expect(401);
    const hash = createHash('sha256').update(raw).digest('hex');
    await prisma.refreshToken.update({
        where: { token: hash },
        data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await request(server).post('/api/v1/auth/refresh').set('Cookie', cookie).expect(401);
    assert.equal(await prisma.refreshToken.findUnique({ where: { token: hash } }), null);
    await request(server).post('/api/v1/auth/logout').expect(200);
    assert.equal(await prisma.user.count({ where: { googleId: 'fixture-owner' } }), 1);
});

test('authenticated profile update and email search validate input, exclude self and hide stored credentials', async () => {
    const [owner, editor] = users;
    await request(server).patch('/api/v1/users/me').send({ displayName: 'Forbidden' }).expect(401);
    await request(server)
        .patch('/api/v1/users/me')
        .set('Authorization', bearer(owner))
        .send({ displayName: '   ' })
        .expect(400);
    await request(server)
        .patch('/api/v1/users/me')
        .set('Authorization', bearer(owner))
        .send({ displayName: 'x' })
        .expect(400);
    await request(server)
        .patch('/api/v1/users/me')
        .set('Authorization', bearer(owner))
        .send({ email: 'other@example.invalid' })
        .expect(400);
    const changed = await request(server)
        .patch('/api/v1/users/me')
        .set('Authorization', bearer(owner))
        .send({ displayName: '  Fixture Owner  ' })
        .expect(200);
    assert.equal(changed.body.data.displayName, 'Fixture Owner');
    assert.ok(!('password' in changed.body.data));
    const saved = await prisma.user.findUniqueOrThrow({ where: { id: owner.id } });
    assert.equal(saved.displayName, 'Fixture Owner');
    assert.equal(saved.email, owner.email);
    const search = await request(server)
        .get('/api/v1/users/search')
        .query({ email: 'EXAMPLE.INVALID' })
        .set('Authorization', bearer(owner))
        .expect(200);
    assert.ok(search.body.data.some((u) => u.id === editor.id));
    assert.ok(!search.body.data.some((u) => u.id === owner.id));
    assert.ok(search.body.data.every((u) => !('password' in u)));
    const empty = await request(server)
        .get('/api/v1/users/search')
        .query({ email: '   ' })
        .set('Authorization', bearer(owner))
        .expect(200);
    assert.deepEqual(empty.body.data, []);
});

test('sharing enforces owner-only management and rejects malformed or elevated grants', async () => {
    const [owner, editor, viewer, outsider] = users;
    const docId = await createDocument(owner, 'Share validation');
    await grant(owner, editor, docId, 'EDITOR');
    const share = (user, data) =>
        request(server).post('/api/v1/share/email').set('Authorization', bearer(user)).send(data);
    await share(editor, { docId, email: viewer.email, permission: 'VIEWER' }).expect(403);
    await share(owner, { docId, email: viewer.email, permission: 'OWNER' }).expect(400);
    await share(owner, { docId: 'invalid', email: viewer.email, permission: 'VIEWER' }).expect(400);
    await share(owner, { docId, email: 'not-an-email', permission: 'VIEWER' }).expect(400);
    await share(owner, { docId, email: owner.email, permission: 'VIEWER' }).expect(400);
    await share(owner, { docId, email: 'absent@example.invalid', permission: 'VIEWER' }).expect(
        404,
    );
    await request(server)
        .patch(`/api/v1/share/${docId}/public-access`)
        .set('Authorization', bearer(owner))
        .send({ publicAccess: 'OWNER' })
        .expect(400);
    await request(server)
        .get(`/api/v1/share/${docId}/users`)
        .set('Authorization', bearer(editor))
        .expect(403);
    await request(server)
        .get(`/api/v1/share/${docId}/users`)
        .set('Authorization', bearer(outsider))
        .expect(403);
    const list = await request(server)
        .get(`/api/v1/share/${docId}/users`)
        .set('Authorization', bearer(owner))
        .expect(200);
    assert.equal(list.body.data.length, 1);
    assert.equal(list.body.data[0].user.id, editor.id);
    assert.equal(list.body.data[0].permission, 'EDITOR');
});

test('user notification sockets deliver only to the recipient and REST read mutation is owner scoped', async () => {
    const [owner, editor, viewer, outsider] = users;
    const { NotificationsGateway } = require('../dist/notifications/notifications.gateway');
    const gateway = app.get(NotificationsGateway);
    async function userSocket(user) {
        const socket = io(`${baseUrl}/user`, {
            autoConnect: false,
            reconnection: false,
            transports: ['websocket'],
            auth: { token: user.accessToken },
        });
        clients.add(socket);
        const connected = receive(socket, 'connect');
        socket.connect();
        await connected;
        for (let i = 0; i < 100; i++) {
            if (gateway.server.adapter.rooms.get(user.id)?.has(socket.id)) return socket;
            await delay(10);
        }
        assert.fail('notification socket did not join user room');
    }
    const recipient = await userSocket(editor),
        unrelated = await userSocket(viewer),
        attacker = await userSocket(outsider);
    const unexpected = [];
    unrelated.on('notification', (value) => unexpected.push(value));
    attacker.on('notification', (value) => unexpected.push(value));
    const docId = await createDocument(owner, 'Notification isolation');
    try {
        const received = receive(recipient, 'notification');
        await grant(owner, editor, docId, 'EDITOR');
        const note = await received;
        assert.equal(note.docId, docId);
        assert.equal(note.toUserId, editor.id);
        assert.equal(note.type, 'PERMISSION_CHANGED');
        await delay(50);
        assert.deepEqual(unexpected, []);
        const others = await request(server)
            .get('/api/v1/notifications')
            .set('Authorization', bearer(outsider))
            .expect(200);
        assert.ok(!others.body.data.some((n) => n.id === note.id));
        await request(server)
            .patch(`/api/v1/notifications/${note.id}/read`)
            .set('Authorization', bearer(owner))
            .expect(403);
        assert.equal(
            (await prisma.notification.findUniqueOrThrow({ where: { id: note.id } })).isRead,
            false,
        );
        const marked = await request(server)
            .patch(`/api/v1/notifications/${note.id}/read`)
            .set('Authorization', bearer(editor))
            .expect(200);
        assert.equal(marked.body.data.isRead, true);
        await request(server)
            .patch('/api/v1/notifications/nonexistent-fixture/read')
            .set('Authorization', bearer(editor))
            .expect(404);
    } finally {
        disconnect(recipient);
        disconnect(unrelated);
        disconnect(attacker);
    }
});

test('nightly cleanup removes expired sessions and old resolved notifications but retains unread and recent records', async () => {
    const { DatabaseSweeperService } = require('../dist/common/services/database-sweeper.service');
    const [owner, editor] = users;
    const docId = await createDocument(owner, 'Sweeper fixture');
    const oldDate = new Date(Date.now() - 10 * 86400000);
    const old = await prisma.notification.create({
        data: {
            type: 'PERMISSION_CHANGED',
            docId,
            toUserId: owner.id,
            fromUserId: editor.id,
            isRead: true,
            createdAt: oldDate,
        },
    });
    const unread = await prisma.notification.create({
        data: {
            type: 'PERMISSION_CHANGED',
            docId,
            toUserId: owner.id,
            fromUserId: editor.id,
            isRead: false,
            createdAt: oldDate,
        },
    });
    const recent = await prisma.notification.create({
        data: {
            type: 'PERMISSION_CHANGED',
            docId,
            toUserId: owner.id,
            fromUserId: editor.id,
            isRead: true,
        },
    });
    const expired = await prisma.refreshToken.create({
        data: { token: 'fixture-expired-hash', userId: owner.id, expiresAt: oldDate },
    });
    const valid = await prisma.refreshToken.create({
        data: {
            token: 'fixture-future-hash',
            userId: owner.id,
            expiresAt: new Date(Date.now() + 86400000),
        },
    });
    const list = await request(server)
        .get('/api/v1/notifications')
        .set('Authorization', bearer(owner))
        .expect(200);
    assert.ok(!list.body.data.some((x) => x.id === old.id));
    assert.ok(list.body.data.some((x) => x.id === unread.id));
    assert.ok(list.body.data.some((x) => x.id === recent.id));
    await new DatabaseSweeperService(prisma).performNightlyCleanup();
    assert.equal(await prisma.notification.findUnique({ where: { id: old.id } }), null);
    assert.ok(await prisma.notification.findUnique({ where: { id: unread.id } }));
    assert.ok(await prisma.notification.findUnique({ where: { id: recent.id } }));
    assert.equal(await prisma.refreshToken.findUnique({ where: { id: expired.id } }), null);
    assert.ok(await prisma.refreshToken.findUnique({ where: { id: valid.id } }));
});

test('normal Nest scheduler registers exactly one nightly cleanup job and fenced startup registers none', async () => {
    const { SchedulerRegistry } = require('@nestjs/schedule');
    const { DatabaseSweeperService } = require('../dist/common/services/database-sweeper.service');
    const { MigrationFenceModule } = require('../dist/migration-fence/migration-fence.module');

    const registry = app.get(SchedulerRegistry);
    const jobs = [...registry.getCronJobs().values()];
    assert.equal(jobs.length, 1, 'exactly one registered nightly cron');
    assert.ok(app.get(DatabaseSweeperService) instanceof DatabaseSweeperService);
    const [job] = jobs;
    assert.equal(job.cronTime.source, '0 3 * * *');
    assert.equal(job.isActive, true, 'Nest starts the scheduled callback');

    const [owner, editor] = users;
    const docId = await createDocument(owner, 'Scheduled cleanup fixture');
    const oldDate = new Date(Date.now() - 10 * 86400000);
    const notification = (data) =>
        prisma.notification.create({
            data: {
                docId,
                toUserId: owner.id,
                fromUserId: editor.id,
                isRead: true,
                createdAt: oldDate,
                type: 'ACCESS_REQUEST',
                ...data,
            },
        });
    const [pending, resolved, unread, recent] = await Promise.all([
        notification({ meta: { requestedPermission: 'VIEWER' } }),
        notification({ meta: { resolvedAction: 'DENY' } }),
        notification({ isRead: false, meta: { resolvedAction: 'DENY' } }),
        notification({ createdAt: new Date(), meta: { resolvedAction: 'APPROVE' } }),
    ]);
    const [expired, valid] = await Promise.all([
        prisma.refreshToken.create({
            data: { token: 'fixture-cron-expired', userId: owner.id, expiresAt: oldDate },
        }),
        prisma.refreshToken.create({
            data: {
                token: 'fixture-cron-valid',
                userId: owner.id,
                expiresAt: new Date(Date.now() + 86400000),
            },
        }),
    ]);

    // Invoke the actual registered cron callback, not the service directly,
    // enabling completion waiting on this test instance instead of sleeping until 03:00.
    const previousWait = job.waitForCompletion;
    job.waitForCompletion = true;
    try {
        await job.fireOnTick();
    } finally {
        job.waitForCompletion = previousWait;
    }
    assert.equal(await prisma.refreshToken.findUnique({ where: { id: expired.id } }), null);
    assert.deepEqual(await prisma.refreshToken.findUnique({ where: { id: valid.id } }), valid);
    assert.equal(await prisma.notification.findUnique({ where: { id: resolved.id } }), null);
    for (const retained of [pending, unread, recent]) {
        assert.deepEqual(
            await prisma.notification.findUnique({ where: { id: retained.id } }),
            retained,
        );
    }

    // The real fence module's dependency graph excludes both the service and
    // scheduling infrastructure, even though normal startup has them.
    const previousFence = process.env.COLLABDOCS_MIGRATION_FENCE;
    process.env.COLLABDOCS_MIGRATION_FENCE = 'true';
    let fenced;
    try {
        fenced = await NestFactory.createApplicationContext(MigrationFenceModule, {
            logger: false,
            abortOnError: false,
        });
        assert.throws(() => fenced.get(DatabaseSweeperService), /could not find/i);
        assert.throws(() => fenced.get(SchedulerRegistry), /could not find/i);
        assert.deepEqual(
            await prisma.notification.findUnique({ where: { id: pending.id } }),
            pending,
        );
    } finally {
        await fenced?.close();
        process.env.COLLABDOCS_MIGRATION_FENCE = previousFence;
    }
});

test('document and user socket namespaces reject unauthorized handshakes without disclosing snapshots', async () => {
    const [owner, , , outsider] = users;
    const docId = await createDocument(owner, 'Private socket fixture');
    async function rejected(namespace, auth, expectedEvent) {
        const socket = io(`${baseUrl}/${namespace}`, {
            autoConnect: false,
            reconnection: false,
            transports: ['websocket'],
            auth,
        });
        clients.add(socket);
        let seenSync = false;
        socket.on('sync', () => {
            seenSync = true;
        });
        const closed = receive(socket, 'disconnect');
        const failure = expectedEvent ? receive(socket, expectedEvent) : null;
        socket.connect();
        try {
            if (failure) assert.ok(await failure);
            await closed;
            assert.equal(seenSync, false);
            assert.equal(socket.connected, false);
        } finally {
            disconnect(socket);
        }
    }
    await rejected('docs', { docId, token: 'bad-token' }, 'error');
    await rejected('docs', { docId, token: outsider.accessToken }, 'access-revoked');
    await rejected('docs', { token: owner.accessToken }, 'error');
    await rejected('user', { token: 'bad-token' });
});

test('concurrent Yjs edits converge, replay is idempotent, and delete-only updates survive snapshot rehydration', async () => {
    const [owner, editor] = users;
    const docId = await createDocument(owner, 'Concurrent mutations');
    await grant(owner, editor, docId, 'EDITOR');
    const a = await openDocument(owner, docId),
        b = await openDocument(editor, docId);
    const left = new Y.Doc(),
        right = new Y.Doc();
    try {
        Y.applyUpdate(left, new Uint8Array(a.snapshot));
        Y.applyUpdate(right, new Uint8Array(b.snapshot));
        left.getText('body').insert(0, 'alpha ');
        right.getText('body').insert(0, 'beta ');
        const leftUpdate = Buffer.from(Y.encodeStateAsUpdate(left)),
            rightUpdate = Buffer.from(Y.encodeStateAsUpdate(right));
        const aRemote = receive(a.socket, 'update'),
            bRemote = receive(b.socket, 'update');
        assert.deepEqual(
            await Promise.all([
                a.socket.timeout(5000).emitWithAck('update', leftUpdate),
                b.socket.timeout(5000).emitWithAck('update', rightUpdate),
            ]),
            [true, true],
        );
        Y.applyUpdate(left, new Uint8Array(await aRemote));
        Y.applyUpdate(right, new Uint8Array(await bRemote));
        const converged = left.getText('body').toString();
        assert.equal(right.getText('body').toString(), converged);
        assert.ok(converged.includes('alpha'));
        assert.ok(converged.includes('beta'));
        await collab.saveSnapshot(docId);
        const checkpoint = await prisma.document.findUniqueOrThrow({ where: { id: docId } });
        await delay(25);
        assert.equal(await a.socket.timeout(5000).emitWithAck('update', leftUpdate), true);
        await collab.saveSnapshot(docId);
        assert.deepEqual(
            (await prisma.document.findUniqueOrThrow({ where: { id: docId } })).snapshotUpdatedAt,
            checkpoint.snapshotUpdatedAt,
        );
        const reference = Y.encodeStateVector(right);
        left.getText('body').delete(0, 2);
        const deleteOnly = Buffer.from(Y.encodeStateAsUpdate(left, reference));
        const updated = new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                b.socket.off('update', listener);
                reject(new Error('Delete update not relayed'));
            }, 5000);
            function listener(value) {
                if (!Buffer.from(value).equals(deleteOnly)) return; // Ignore unrelated replay frames.
                clearTimeout(timer);
                b.socket.off('update', listener);
                resolve(value);
            }
            b.socket.on('update', listener);
        });
        assert.equal(await a.socket.timeout(5000).emitWithAck('update', deleteOnly), true);
        Y.applyUpdate(right, new Uint8Array(await updated));
        assert.equal(right.getText('body').toString(), left.getText('body').toString());
        await collab.saveSnapshot(docId);
        const saved = await prisma.document.findUniqueOrThrow({ where: { id: docId } });
        const hydrated = new Y.Doc();
        try {
            Y.applyUpdate(hydrated, new Uint8Array(saved.yjsSnapshot));
            assert.equal(hydrated.getText('body').toString(), left.getText('body').toString());
        } finally {
            hydrated.destroy();
        }
    } finally {
        left.destroy();
        right.destroy();
        disconnect(a.socket);
        disconnect(b.socket);
    }
});

test('awareness relays binary presence only inside its document and does not write document data', async () => {
    const [owner, editor] = users;
    const docId = await createDocument(owner, 'Presence fixture'),
        different = await createDocument(owner, 'Separate room');
    await grant(owner, editor, docId, 'EDITOR');
    const a = await openDocument(owner, docId),
        b = await openDocument(editor, docId),
        c = await openDocument(owner, different);
    try {
        const encoding = require('lib0/encoding');
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, 1);
        encoding.writeVarUint(encoder, 12345);
        encoding.writeVarUint(encoder, 1);
        encoding.writeVarString(
            encoder,
            JSON.stringify({ user: { name: 'Synthetic' }, cursor: null }),
        );
        const presence = Buffer.from(encoding.toUint8Array(encoder));
        const unexpected = [];
        c.socket.on('awareness-update', (x) => unexpected.push(x));
        const received = receive(b.socket, 'awareness-update');
        a.socket.emit('awareness-update', presence);
        assert.deepEqual(Buffer.from(await received), presence);
        await delay(50);
        assert.deepEqual(unexpected, []);
        await collab.saveSnapshot(docId);
        assert.equal(
            (await prisma.document.findUniqueOrThrow({ where: { id: docId } })).yjsSnapshot,
            null,
        );
        assert.equal(
            (await prisma.document.findUniqueOrThrow({ where: { id: different } })).yjsSnapshot,
            null,
        );
    } finally {
        disconnect(a.socket);
        disconnect(b.socket);
        disconnect(c.socket);
    }
});

test('document deletion disconnects active peers and cascades permissions and notifications', async () => {
    const [owner, editor] = users;
    const docId = await createDocument(owner, 'Delete fixture');
    await grant(owner, editor, docId, 'EDITOR');
    const a = await openDocument(owner, docId),
        b = await openDocument(editor, docId);
    const deletionCounts = [0, 0];
    a.socket.on('document-deleted', () => deletionCounts[0]++);
    b.socket.on('document-deleted', () => deletionCounts[1]++);
    const events = [
        receive(a.socket, 'document-deleted'),
        receive(b.socket, 'document-deleted'),
        receive(a.socket, 'disconnect'),
        receive(b.socket, 'disconnect'),
    ];
    try {
        await request(server)
            .delete(`/api/v1/docs/${docId}`)
            .set('Authorization', bearer(owner))
            .expect(200);
        await Promise.all(events);
        assert.deepEqual(deletionCounts, [1, 1]);
        assert.equal(a.socket.connected, false);
        assert.equal(b.socket.connected, false);
        assert.equal(await prisma.document.findUnique({ where: { id: docId } }), null);
        assert.equal(await prisma.docPermission.count({ where: { docId } }), 0);
        assert.equal(await prisma.notification.count({ where: { docId } }), 0);
        await request(server)
            .get(`/api/v1/docs/${docId}`)
            .set('Authorization', bearer(owner))
            .expect(404);
    } finally {
        disconnect(a.socket);
        disconnect(b.socket);
    }
});

test('AI API validates and authorizes before contacting the provider; handles missing provider and model fallback', async () => {
    const { AiService } = require('../dist/ai/ai.service');
    const ai = app.get(AiService);
    const [owner, , viewer, outsider] = users;
    const docId = await createDocument(owner, 'AI access fixture');
    const call = (user, data) =>
        request(server).post('/api/v1/ai/action').set('Authorization', bearer(user)).send(data);
    const body = { docId, action: 'SUMMARIZE', selectedText: 'Fixture material' };
    await call(owner, body).expect(503); // no credentials or provider in this environment
    let providerCalls = [];
    const previous = ai.client;
    ai.client = {
        models: {
            generateContent: async (config) => {
                providerCalls.push(config);
                if (providerCalls.length === 1) throw Error('503 model unavailable');
                return { text: 'fixture summary' };
            },
        },
    };
    try {
        await call(outsider, body).expect(403);
        await call(owner, { ...body, docId: 'bad-uuid' }).expect(400);
        await call(owner, { ...body, action: 'INVALID' }).expect(400);
        await call(owner, { ...body, selectedText: 'x'.repeat(30001) }).expect(400);
        await request(server)
            .post('/api/v1/ai/chat')
            .set('Authorization', bearer(owner))
            .send({
                docId,
                message: 'question',
                history: [{ role: 'system', content: 'bad role' }],
            })
            .expect(400);
        assert.equal(providerCalls.length, 0);
        await grant(owner, viewer, docId, 'VIEWER');
        const response = await call(viewer, body).expect(200);
        assert.equal(response.body.data.text, 'fixture summary');
        assert.equal(response.body.data.action, 'SUMMARIZE');
        assert.equal(providerCalls.length, 2);
        assert.notEqual(providerCalls[0].model, providerCalls[1].model);
        assert.equal(response.body.data.model, providerCalls[1].model);
        providerCalls = [];
        ai.client.models.generateContent = async (config) => {
            providerCalls.push(config);
            throw Error('429 quota');
        };
        await call(owner, body).expect(429);
        assert.equal(providerCalls.length, 1);
    } finally {
        ai.client = previous;
    }
});

test('AI SSE streams ordered provider chunks and marks partial failures without replay or false completion', async () => {
    const { AiService } = require('../dist/ai/ai.service');
    const ai = app.get(AiService);
    const [owner, , , outsider] = users;
    const docId = await createDocument(owner, 'AI streaming fixture');
    let calls = 0;
    const previous = ai.client;
    ai.client = {
        models: {
            generateContentStream: async () => {
                calls++;
                return (async function* () {
                    yield { text: 'one ' };
                    yield { text: 'two' };
                })();
            },
        },
    };
    const stream = (user) =>
        request(server)
            .post('/api/v1/ai/chat/stream')
            .set('Authorization', bearer(user))
            .send({ docId, message: 'fixture question' })
            .buffer(true)
            .parse((res, done) => {
                let text = '';
                res.setEncoding('utf8');
                res.on('data', (chunk) => {
                    text += chunk;
                });
                res.on('end', () => done(null, text));
            });
    try {
        const denied = await stream(outsider).expect(201);
        assert.match(denied.body, /"error"/);
        assert.ok(!denied.body.includes('[DONE]'));
        assert.equal(calls, 0);
        const success = await stream(owner).expect(201);
        assert.match(success.headers['content-type'], /text\/event-stream/);
        assert.deepEqual(success.body.split('\n\n').filter(Boolean), [
            'data: {"text":"one "}',
            'data: {"text":"two"}',
            'data: [DONE]',
        ]);
        assert.equal(calls, 1);
        ai.client.models.generateContentStream = async () => {
            calls++;
            return (async function* () {
                yield { text: 'partial' };
                throw Error('503 overloaded');
            })();
        };
        const partial = await stream(owner).expect(201);
        assert.match(partial.body, /"text":"partial"/);
        assert.match(partial.body, /"error"/);
        assert.ok(!partial.body.includes('[DONE]'));
        assert.equal(calls, 2);
    } finally {
        ai.client = previous;
    }
});

test('malformed socket updates fail safely without changing persisted state; a later valid edit still succeeds', async () => {
    const [owner, editor] = users;
    const docId = await createDocument(owner, 'Malformed binary fixture');
    await grant(owner, editor, docId, 'EDITOR');
    const a = await openDocument(owner, docId),
        b = await openDocument(editor, docId);
    const local = new Y.Doc();
    try {
        const malformed = receive(a.socket, 'error');
        assert.equal(await a.socket.timeout(5000).emitWithAck('update', { not: 'binary' }), false);
        assert.match((await malformed).message, /Invalid payload structure/);
        const corrupt = receive(a.socket, 'error');
        assert.equal(
            await a.socket.timeout(5000).emitWithAck('update', Buffer.from([255, 255])),
            false,
        );
        assert.match((await corrupt).message, /Failed to process document update/);
        assert.equal(a.socket.connected, true);
        await collab.saveSnapshot(docId);
        assert.equal(
            (await prisma.document.findUniqueOrThrow({ where: { id: docId } })).yjsSnapshot,
            null,
        );
        local.getText('body').insert(0, 'subsequent valid edit');
        const valid = Buffer.from(Y.encodeStateAsUpdate(local));
        const relayed = receive(b.socket, 'update');
        assert.equal(await a.socket.timeout(5000).emitWithAck('update', valid), true);
        assert.deepEqual(Buffer.from(await relayed), valid);
        await collab.saveSnapshot(docId);
        const hydrated = new Y.Doc();
        try {
            Y.applyUpdate(
                hydrated,
                new Uint8Array(
                    (await prisma.document.findUniqueOrThrow({ where: { id: docId } })).yjsSnapshot,
                ),
            );
            assert.equal(hydrated.getText('body').toString(), 'subsequent valid edit');
        } finally {
            hydrated.destroy();
        }
    } finally {
        local.destroy();
        disconnect(a.socket);
        disconnect(b.socket);
    }
});

test('AI nonstream chat uses structured history and streaming action retries before output only', async () => {
    const { AiService } = require('../dist/ai/ai.service');
    const ai = app.get(AiService);
    const [owner] = users;
    const docId = await createDocument(owner, 'AI provider fixture');
    const previous = ai.client;
    const calls = [];
    ai.client = {
        models: {
            generateContent: async (config) => {
                calls.push(config);
                return { text: 'chat fixture answer' };
            },
            generateContentStream: async (config) => {
                calls.push(config);
                if (calls.length === 2) throw Error('503 unavailable');
                return (async function* () {
                    yield { text: 'fallback text' };
                })();
            },
        },
    };
    try {
        const response = await request(server)
            .post('/api/v1/ai/chat')
            .set('Authorization', bearer(owner))
            .send({
                docId,
                message: 'new question',
                documentContent: 'fixture context',
                history: [
                    { role: 'user', content: 'old question' },
                    { role: 'model', content: 'old answer' },
                ],
            })
            .expect(200);
        assert.equal(response.body.data.action, 'CHAT');
        assert.equal(response.body.data.text, 'chat fixture answer');
        assert.equal(calls[0].contents[1].role, 'model');
        assert.equal(calls[0].contents[1].parts[0].text, 'old answer');
        assert.match(calls[0].contents[0].parts[0].text, /fixture context/);
        const stream = await request(server)
            .post('/api/v1/ai/action/stream')
            .set('Authorization', bearer(owner))
            .send({ docId, action: 'REWRITE', selectedText: 'fixture selection' })
            .buffer(true)
            .parse((res, done) => {
                let text = '';
                res.setEncoding('utf8');
                res.on('data', (chunk) => {
                    text += chunk;
                });
                res.on('end', () => done(null, text));
            })
            .expect(201);
        assert.deepEqual(stream.body.split('\n\n').filter(Boolean), [
            'data: {"text":"fallback text"}',
            'data: [DONE]',
        ]);
        assert.equal(calls.length, 3);
        assert.notEqual(calls[1].model, calls[2].model);
        assert.match(calls[2].contents, /fixture selection/);
    } finally {
        ai.client = previous;
    }
});

test('joining peer receives no room traffic or accepts writes before final authorization and syncs latest state', async () => {
    const { CollabGateway } = require('../dist/collab/collab.gateway');
    const gateway = app.get(CollabGateway);
    const [owner, editor] = users;
    const docId = await createDocument(owner, 'Admission barrier fixture');
    await grant(owner, editor, docId, 'EDITOR');
    const active = await openDocument(owner, docId);
    const joining = io(`${baseUrl}/docs`, {
        autoConnect: false,
        reconnection: false,
        transports: ['websocket'],
        auth: { token: editor.accessToken, docId },
    });
    clients.add(joining);
    const original = collab.authorizeUserForDocument.bind(collab);
    const entered = Promise.withResolvers();
    const resume = Promise.withResolvers();
    let calls = 0;
    const stub = mock.method(collab, 'authorizeUserForDocument', async (userId, id) => {
        if (userId === editor.id && id === docId && ++calls === 2) {
            entered.resolve();
            await resume.promise;
        }
        return original(userId, id);
    });
    const observed = [];
    for (const event of ['sync', 'session', 'update', 'awareness-update']) {
        joining.on(event, (data) => observed.push([event, data]));
    }
    const input = new Y.Doc();
    const unexpected = new Y.Doc();
    const hydrated = new Y.Doc();
    try {
        const synced = receive(joining, 'sync');
        const session = receive(joining, 'session');
        // Attach rejection handlers even if an assertion fails before release.
        const admission = Promise.all([synced, session]);
        void admission.catch(() => {});
        joining.connect();
        await Promise.race([
            entered.promise,
            delay(5000).then(() => {
                throw Error('Admission barrier not reached');
            }),
        ]);
        input.getText('body').insert(0, 'latest authorized state');
        assert.equal(
            await active.socket
                .timeout(5000)
                .emitWithAck('update', Buffer.from(Y.encodeStateAsUpdate(input))),
            true,
        );
        active.socket.emit('awareness-update', Buffer.from([0]));
        unexpected.getText('body').insert(0, 'pre-admission forbidden');
        const preReadyAck = await joining
            .timeout(5000)
            .emitWithAck('update', Buffer.from(Y.encodeStateAsUpdate(unexpected)));
        // Marker on the exact socket, after owner ACK and pre-ready ACK: Socket.IO
        // ordering guarantees that any earlier room update already arrived.
        const marker = receive(joining, 'test-admission-marker');
        gateway.server.to(joining.id).emit('test-admission-marker', true);
        await marker;
        assert.deepEqual(
            {
                admitted: gateway.server.adapter.rooms.get(docId)?.has(joining.id),
                preReadyAck,
                events: observed.map(([event]) => event),
            },
            { admitted: false, preReadyAck: false, events: [] },
        );
        await grant(owner, editor, docId, 'VIEWER');
        resume.resolve();
        const [snapshot, role] = await admission;
        assert.equal(role.role, 'VIEWER');
        assert.deepEqual(
            observed.map(([event]) => event),
            ['sync', 'session'],
        );
        Y.applyUpdate(hydrated, new Uint8Array(snapshot));
        assert.equal(hydrated.getText('body').toString(), 'latest authorized state');
        assert.equal(
            await joining
                .timeout(5000)
                .emitWithAck('update', Buffer.from(Y.encodeStateAsUpdate(unexpected))),
            false,
        );
        const relayed = receive(joining, 'update');
        input.getText('body').insert(input.getText('body').length, ' + live');
        assert.equal(
            await active.socket
                .timeout(5000)
                .emitWithAck('update', Buffer.from(Y.encodeStateAsUpdate(input))),
            true,
        );
        Y.applyUpdate(hydrated, new Uint8Array(await relayed));
        assert.equal(hydrated.getText('body').toString(), 'latest authorized state + live');
        await collab.saveSnapshot(docId);
        const persisted = await prisma.document.findUniqueOrThrow({ where: { id: docId } });
        const disk = new Y.Doc();
        try {
            Y.applyUpdate(disk, new Uint8Array(persisted.yjsSnapshot));
            assert.equal(disk.getText('body').toString(), hydrated.getText('body').toString());
        } finally {
            disk.destroy();
        }
    } finally {
        resume.resolve();
        stub.mock.restore();
        disconnect(joining);
        disconnect(active.socket);
        input.destroy();
        unexpected.destroy();
        hydrated.destroy();
    }
});

test('revoking a pending join prevents initial sync and a disconnected admission cannot leak a document', async () => {
    const { CollabGateway } = require('../dist/collab/collab.gateway');
    const gateway = app.get(CollabGateway);
    const [owner, editor] = users;
    async function blockedJoin(docId) {
        const joining = io(`${baseUrl}/docs`, {
            autoConnect: false,
            reconnection: false,
            transports: ['websocket'],
            auth: { token: editor.accessToken, docId },
        });
        clients.add(joining);
        const original = collab.authorizeUserForDocument.bind(collab);
        const entered = Promise.withResolvers(),
            resume = Promise.withResolvers(),
            completed = Promise.withResolvers();
        let calls = 0;
        const stub = mock.method(collab, 'authorizeUserForDocument', async (userId, id) => {
            if (userId === editor.id && id === docId && ++calls === 2) {
                entered.resolve();
                await resume.promise;
                try {
                    return await original(userId, id);
                } finally {
                    completed.resolve();
                }
            }
            return original(userId, id);
        });
        const events = [];
        for (const event of ['sync', 'session', 'update', 'awareness-update'])
            joining.on(event, () => events.push(event));
        joining.connect();
        await Promise.race([
            entered.promise,
            delay(5000).then(() => {
                throw Error('Admission barrier not reached');
            }),
        ]);
        return { joining, resume, completed, stub, events };
    }
    const first = await createDocument(owner, 'Revoked pending join');
    await grant(owner, editor, first, 'EDITOR');
    const revoking = await blockedJoin(first);
    try {
        await request(server)
            .delete(`/api/v1/share/${first}/users/${editor.id}`)
            .set('Authorization', bearer(owner))
            .expect(200);
        const revoked = receive(revoking.joining, 'access-revoked'),
            closed = receive(revoking.joining, 'disconnect');
        revoking.resume.resolve();
        await Promise.all([revoked, closed]);
        assert.deepEqual(revoking.events, []);
        assert.equal(gateway.server.adapter.rooms.get(first), undefined);
    } finally {
        revoking.resume.resolve();
        revoking.stub.mock.restore();
        disconnect(revoking.joining);
    }

    const second = await createDocument(owner, 'Abandoned pending join');
    await grant(owner, editor, second, 'EDITOR');
    const abandoned = await blockedJoin(second);
    const socketId = abandoned.joining.id;
    // The room has no admitted members, but this pending hydration pins it.
    assert.equal(gateway.canEvict(second), false);
    try {
        const serverSocket = gateway.server.sockets.get(socketId);
        const closed = receive(serverSocket, 'disconnect');
        disconnect(abandoned.joining);
        await closed;
        abandoned.resume.resolve();
        await abandoned.completed.promise;
        // Wait for the server admission continuation, not a timed race.
        await new Promise(setImmediate);
        assert.equal(gateway.server.adapter.rooms.get(second), undefined);
        assert.deepEqual(abandoned.events, []);
        assert.equal(gateway.canEvict(second), true);
        const rejoined = await openDocument(editor, second);
        try {
            assert.equal(rejoined.role, 'EDITOR');
        } finally {
            disconnect(rejoined.socket);
        }
    } finally {
        abandoned.resume.resolve();
        abandoned.stub.mock.restore();
        disconnect(abandoned.joining);
    }
});
