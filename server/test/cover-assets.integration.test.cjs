const assert = require('node:assert/strict');
const { before, after, test, mock } = require('node:test');
const { Pool } = require('pg');
const { NestFactory } = require('@nestjs/core');
const { ValidationPipe } = require('@nestjs/common');
const { v2: cloudinary } = require('cloudinary');
const request = require('supertest');

const url = new URL(process.env.TEST_DATABASE_URL || '');
assert.ok(['postgres:', 'postgresql:'].includes(url.protocol));
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
assert.equal(url.pathname, '/collabdocs_test');
assert.equal(url.search, '');
assert.equal(url.hash, '');
Object.assign(process.env, {
    DATABASE_URL: url.href,
    DIRECT_URL: url.href,
    NODE_ENV: 'test',
    GOOGLE_CLIENT_ID: 'test-client-id',
    JWT_ACCESS_SECRET: 'disposable-access-key',
    JWT_REFRESH_SECRET: 'disposable-refresh-key',
    JWT_ACCESS_EXPIRES_IN_MINUTES: '15',
    JWT_REFRESH_TOKEN_EXPIRES_IN_DAYS: '7',
    SALT_ROUNDS: '4',
    GEMINI_API_KEY: '',
    CLOUDINARY_CLOUD_NAME: 'fixture-cloud',
    CLOUDINARY_API_KEY: 'fake-key',
    CLOUDINARY_API_SECRET: 'fake-secret',
});
const { AppModule } = require('../dist/app.module');
const { PrismaService } = require('../dist/prisma/prisma.service');
const { TokenService } = require('../dist/auth/token.service');
const { CloudinaryService } = require('../dist/cloudinary/cloudinary.service');
let app, pool, prisma, tokens, covers, owner, outsider, server;
const destroyed = [];
const providerAssets = new Set();
let failDeletion = false;
const template = '/covers/templates/minimal-zenith.svg';
const image = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR42mP8/x8AAwMCAO+aTuoAAAAASUVORK5CYII=',
    'base64',
);
function bearer(user) {
    return `Bearer ${tokens.generateAccessToken({ sub: user.id, email: user.email })}`;
}
function payload(asset) {
    return { coverImageUrl: asset.secureUrl, coverPublicId: asset.publicId, coverType: 'CUSTOM' };
}
async function upload(user) {
    const r = await request(server)
        .post('/api/v1/docs/cover/upload')
        .set('Authorization', bearer(user))
        .attach('file', image, { filename: 'fixture.png', contentType: 'image/png' })
        .expect(201);
    return r.body.data;
}
async function create(user, data = {}) {
    const r = await request(server)
        .post('/api/v1/docs')
        .set('Authorization', bearer(user))
        .send(data)
        .expect(201);
    return r.body.data;
}
async function record(id) {
    return prisma.coverAsset.findUniqueOrThrow({ where: { publicId: id } });
}
function set(user, docId, data) {
    return request(server)
        .patch(`/api/v1/docs/${docId}/cover`)
        .set('Authorization', bearer(user))
        .send(data);
}
function clear(user, docId) {
    return request(server).delete(`/api/v1/docs/${docId}/cover`).set('Authorization', bearer(user));
}

before(async () => {
    pool = new Pool({ connectionString: url.href });
    for (const table of [
        'users',
        'documents',
        'doc_permissions',
        'notifications',
        'refresh_tokens',
        'cover_assets',
    ]) {
        const r = await pool.query(`SELECT count(*)::int AS count FROM ${table}`);
        assert.equal(r.rows[0].count, 0, `refusing nonempty ${table}`);
    }
    // External SDK only, with no provider network use. IDs and URLs mirror the upload request.
    mock.method(cloudinary.uploader, 'upload_stream', (options, callback) => ({
        end() {
            const id =
                options.public_id || `collabdocs/covers/legacy-provider-${providerAssets.size}`;
            providerAssets.add(id);
            callback(null, {
                public_id: id,
                url: `https://example.invalid/${id}.png`,
                secure_url: `https://example.invalid/${id}.png`,
                width: 1,
                height: 1,
                format: 'png',
            });
        },
    }));
    mock.method(cloudinary.uploader, 'destroy', async (id) => {
        destroyed.push(id);
        assert.equal(
            await prisma.document.count({ where: { coverPublicId: id } }),
            0,
            'provider called before DB detached references',
        );
        const asset = await record(id);
        assert.ok(asset.retiredAt, 'provider called before durable retirement');
        if (failDeletion) throw new Error('mock provider unavailable');
        providerAssets.delete(id);
        return { result: 'ok' };
    });
    app = await NestFactory.create(AppModule, { logger: false });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
        new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    await app.listen(0, '127.0.0.1');
    server = app.getHttpServer();
    prisma = app.get(PrismaService);
    tokens = app.get(TokenService);
    covers = app.get(CloudinaryService);
    owner = await prisma.user.create({
        data: { email: 'cover-owner@example.invalid', displayName: 'owner' },
    });
    outsider = await prisma.user.create({
        data: { email: 'cover-outsider@example.invalid', displayName: 'outsider' },
    });
});
after(async () => {
    mock.restoreAll();
    if (prisma && owner && outsider) {
        await prisma.document.deleteMany({ where: { ownerId: { in: [owner.id, outsider.id] } } });
        await prisma.coverAsset.deleteMany({ where: { ownerId: { in: [owner.id, outsider.id] } } });
        await prisma.user.deleteMany({ where: { id: { in: [owner.id, outsider.id] } } });
    }
    await app?.close();
    await pool?.end();
});

test('trusted uploads reject arbitrary IDs, mismatched URLs and cross-user assignment on create or update', async () => {
    const asset = await upload(owner);
    assert.equal((await record(asset.publicId)).ownerId, owner.id);
    await request(server)
        .post('/api/v1/docs')
        .set('Authorization', bearer(outsider))
        .send(payload(asset))
        .expect(403);
    const other = await create(outsider);
    await set(outsider, other.id, payload(asset)).expect(403);
    await request(server)
        .patch(`/api/v1/docs/${other.id}`)
        .set('Authorization', bearer(outsider))
        .send(payload(asset))
        .expect(403);
    await request(server)
        .post('/api/v1/docs')
        .set('Authorization', bearer(owner))
        .send({ ...payload(asset), coverPublicId: 'collabdocs/covers/forged' })
        .expect(400);
    await request(server)
        .post('/api/v1/docs')
        .set('Authorization', bearer(owner))
        .send({ ...payload(asset), coverImageUrl: 'https://example.invalid/forged.png' })
        .expect(400);
    await request(server)
        .post('/api/v1/docs')
        .set('Authorization', bearer(owner))
        .send({
            coverImageUrl: 'https://example.invalid/forged-template.svg',
            coverType: 'TEMPLATE',
        })
        .expect(400);
    const doc = await create(owner, payload(asset));
    assert.equal(doc.coverPublicId, asset.publicId);
});

test('custom to template retires only after commit and cannot reattach retired ID', async () => {
    const asset = await upload(owner),
        doc = await create(owner, payload(asset));
    const response = await set(owner, doc.id, {
        coverImageUrl: template,
        coverPublicId: null,
        coverType: 'TEMPLATE',
    }).expect(200);
    assert.equal(response.body.data.coverPublicId, null);
    assert.equal(response.body.data.coverImageUrl, template);
    assert.ok((await record(asset.publicId)).deletedAt);
    assert.equal(destroyed.filter((id) => id === asset.publicId).length, 1);
    await set(owner, doc.id, payload(asset)).expect(403);
});

test('authorized copies share asset; replacing and clearing last reference deletes only once', async () => {
    const asset = await upload(owner),
        source = await create(owner, payload(asset));
    await prisma.docPermission.create({
        data: { docId: source.id, userId: outsider.id, permission: 'VIEWER' },
    });
    const copied = await request(server)
        .post(`/api/v1/docs/${source.id}/copy`)
        .set('Authorization', bearer(outsider))
        .expect(201);
    assert.equal(copied.body.data.coverPublicId, asset.publicId);
    const replacement = await upload(owner);
    await set(owner, source.id, payload(replacement)).expect(200);
    assert.equal((await record(asset.publicId)).retiredAt, null);
    assert.equal(destroyed.includes(asset.publicId), false);
    await clear(outsider, copied.body.data.id).expect(200);
    assert.ok((await record(asset.publicId)).deletedAt);
    await request(server)
        .delete(`/api/v1/docs/${source.id}`)
        .set('Authorization', bearer(owner))
        .expect(200);
    assert.ok((await record(replacement.publicId)).deletedAt);
});

test('concurrent removal of two shared references retires and deletes exactly once', async () => {
    const asset = await upload(owner);
    const first = await create(owner, payload(asset));
    const second = await create(owner, payload(asset));
    await Promise.all([clear(owner, first.id).expect(200), clear(owner, second.id).expect(200)]);
    assert.equal(await prisma.document.count({ where: { coverPublicId: asset.publicId } }), 0);
    assert.equal(destroyed.filter((id) => id === asset.publicId).length, 1);
    assert.ok((await record(asset.publicId)).deletedAt);
});

test('provider failure preserves successful metadata update and retries the retired orphan', async () => {
    const asset = await upload(owner),
        doc = await create(owner, payload(asset));
    failDeletion = true;
    try {
        await clear(owner, doc.id).expect(200);
    } finally {
        failDeletion = false;
    }
    assert.equal(
        (await prisma.document.findUniqueOrThrow({ where: { id: doc.id } })).coverPublicId,
        null,
    );
    const pending = await record(asset.publicId);
    assert.ok(pending.retiredAt);
    assert.equal(pending.deletedAt, null);
    assert.equal(providerAssets.has(asset.publicId), true);
    await covers.retryRetiredCovers();
    assert.ok((await record(asset.publicId)).deletedAt);
    assert.equal(providerAssets.has(asset.publicId), false);
});

test('failed DB mutation leaves original reference intact and never calls provider delete', async () => {
    const asset = await upload(owner),
        doc = await create(owner, payload(asset));
    await pool.query(
        `CREATE FUNCTION fail_cover_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'cover DB failure'; END; $$`,
    );
    await pool.query(
        'CREATE TRIGGER fail_cover_update BEFORE UPDATE ON documents FOR EACH ROW EXECUTE FUNCTION fail_cover_update()',
    );
    try {
        await set(owner, doc.id, {
            coverImageUrl: template,
            coverPublicId: null,
            coverType: 'TEMPLATE',
        }).expect(500);
    } finally {
        await pool.query('DROP TRIGGER fail_cover_update ON documents');
        await pool.query('DROP FUNCTION fail_cover_update()');
    }
    assert.equal(
        (await prisma.document.findUniqueOrThrow({ where: { id: doc.id } })).coverPublicId,
        asset.publicId,
    );
    assert.equal((await record(asset.publicId)).retiredAt, null);
    assert.equal(destroyed.includes(asset.publicId), false);
    await request(server)
        .patch(`/api/v1/docs/${doc.id}`)
        .set('Authorization', bearer(owner))
        .send({ coverImageUrl: template, coverPublicId: null, coverType: 'TEMPLATE' })
        .expect(200);
    assert.ok((await record(asset.publicId)).deletedAt);
});

test('legacy cover metadata remains unchanged, copyable and never provider-deleted', async () => {
    const legacy = {
        coverPublicId: 'collabdocs/covers/old-unknown',
        coverImageUrl: 'https://example.invalid/old.png',
        coverType: 'CUSTOM',
    };
    const doc = await prisma.document.create({ data: { ownerId: owner.id, ...legacy } });
    await set(owner, doc.id, legacy).expect(200);
    await request(server)
        .post('/api/v1/docs')
        .set('Authorization', bearer(owner))
        .send(legacy)
        .expect(400);
    const copy = await request(server)
        .post(`/api/v1/docs/${doc.id}/copy`)
        .set('Authorization', bearer(owner))
        .expect(201);
    assert.equal(copy.body.data.coverImageUrl, legacy.coverImageUrl);
    await clear(owner, doc.id).expect(200);
    await clear(owner, copy.body.data.id).expect(200);
    assert.equal(destroyed.includes(legacy.coverPublicId), false);
});
