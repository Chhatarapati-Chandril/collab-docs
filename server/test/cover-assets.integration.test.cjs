const assert = require('node:assert/strict');
const { before, after, test, mock } = require('node:test');
const { Pool } = require('pg');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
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
assert.equal(url.hostname, '127.0.0.1', 'migration rehearsal uses explicit loopback');
assert.equal(process.env.DATABASE_URL, process.env.TEST_DATABASE_URL);
assert.equal(process.env.DIRECT_URL, process.env.TEST_DATABASE_URL);
const dbName = 'collabdocs_cover_test';
const ownerRole = 'collabdocs_cover_owner_test';
const appRole = 'collabdocs_app';
const ownerDb = new URL(url);
ownerDb.pathname = '/' + dbName;
ownerDb.username = ownerRole;
ownerDb.password = 'synthetic-cover-owner';
const appDb = new URL(ownerDb);
appDb.username = appRole;
appDb.password = 'synthetic-cover-app';
const fifth = '20261229060000_cover_asset_registry';
const legacyId = 'legacy-fixture-before-migration';
let admin,
    createdOwner = false,
    createdApp = false,
    createdDb = false,
    migrationTemp,
    appPool;
let legacyBefore,
    legacyHistory,
    elevatedGuardVerified = false;
Object.assign(process.env, {
    DATABASE_URL: appDb.href,
    DIRECT_URL: ownerDb.href,
    COLLABDOCS_MIGRATION_FENCE: 'false',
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
let app, pool, prisma, tokens, owner, outsider, server;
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

// Use a separate disposable database and non-superuser migration owner so the
// actual four-to-five Prisma upgrade sees the same RLS/runtime-role topology as
// Neon. No existing DB or role may be overwritten.
function deployMigrations() {
    execFileSync(
        process.execPath,
        [
            path.resolve('node_modules/prisma/build/index.js'),
            'migrate',
            'deploy',
            '--config',
            path.join(migrationTemp, 'prisma.config.mts'),
        ],
        { env: { ...process.env, DIRECT_URL: ownerDb.href }, stdio: 'pipe', timeout: 60000 },
    );
}
before(async () => {
    admin = new Pool({ connectionString: url.href });
    const context = await admin.query(
        "SELECT current_database() AS db, current_setting('server_version_num')::int AS version",
    );
    assert.equal(context.rows[0].db, 'collabdocs_test');
    assert.equal(Math.floor(context.rows[0].version / 10000), 17);
    for (const table of [
        'users',
        'documents',
        'doc_permissions',
        'notifications',
        'refresh_tokens',
        'cover_assets',
    ]) {
        assert.equal(
            (await admin.query(`SELECT count(*)::int AS count FROM ${table}`)).rows[0].count,
            0,
        );
    }
    const preexisting = await admin.query(
        'SELECT (SELECT count(*)::int FROM pg_database WHERE datname=$1) AS db, (SELECT count(*)::int FROM pg_roles WHERE rolname IN ($2,$3)) AS roles',
        [dbName, ownerRole, appRole],
    );
    assert.deepEqual(
        preexisting.rows[0],
        { db: 0, roles: 0 },
        'refusing preexisting rehearsal DB or role',
    );
    await admin.query(
        "CREATE ROLE collabdocs_cover_owner_test LOGIN PASSWORD 'synthetic-cover-owner' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS",
    );
    createdOwner = true;
    await admin.query(
        "CREATE ROLE collabdocs_app LOGIN PASSWORD 'synthetic-cover-app' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS",
    );
    createdApp = true;
    await admin.query('CREATE DATABASE collabdocs_cover_test OWNER collabdocs_cover_owner_test');
    createdDb = true;
    pool = new Pool({ connectionString: ownerDb.href });
    appPool = new Pool({ connectionString: appDb.href });
    migrationTemp = fs.mkdtempSync(path.join(process.cwd(), '.cover-rehearsal-'));
    fs.copyFileSync('prisma/schema.prisma', path.join(migrationTemp, 'schema.prisma'));
    const migrationPath = path.join(migrationTemp, 'migrations');
    fs.mkdirSync(migrationPath);
    const existing = fs.readdirSync('prisma/migrations', { withFileTypes: true });
    for (const entry of existing) {
        if (entry.name !== fifth) {
            fs.cpSync(
                path.join('prisma/migrations', entry.name),
                path.join(migrationPath, entry.name),
                { recursive: true },
            );
        }
    }
    assert.equal(existing.filter((entry) => entry.isDirectory() && entry.name !== fifth).length, 4);
    fs.writeFileSync(
        path.join(migrationTemp, 'prisma.config.mts'),
        "import { defineConfig, env } from 'prisma/config'; export default defineConfig({schema:'schema.prisma', migrations:{path:'migrations'}, datasource:{url:env('DIRECT_URL')}});",
    );
    deployMigrations();
    legacyHistory = (
        await pool.query(
            'SELECT migration_name, checksum, finished_at, rolled_back_at FROM _prisma_migrations ORDER BY migration_name',
        )
    ).rows;
    assert.equal(legacyHistory.length, 4);
    assert.ok(legacyHistory.every((m) => m.finished_at && !m.rolled_back_at));

    // Faithful production ACL/RLS layout before the new migration. Only the
    // business tables are visible to the app role, never migration history.
    for (const table of [
        'users',
        'documents',
        'doc_permissions',
        'notifications',
        'refresh_tokens',
        '_prisma_migrations',
    ]) {
        await pool.query(`ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY`);
        if (table !== '_prisma_migrations') {
            await pool.query(
                `GRANT SELECT, INSERT, UPDATE, DELETE ON "${table}" TO collabdocs_app`,
            );
            await pool.query(
                `CREATE POLICY collabdocs_app_access ON "${table}" FOR ALL TO collabdocs_app USING (true) WITH CHECK (true)`,
            );
        }
    }
    await pool.query('REVOKE TEMPORARY ON DATABASE collabdocs_cover_test FROM PUBLIC');
    await pool.query('GRANT CONNECT ON DATABASE collabdocs_cover_test TO collabdocs_app');
    await pool.query('GRANT USAGE ON SCHEMA public TO collabdocs_app');
    await pool.query('GRANT USAGE ON TYPE "Permission", "NotificationType" TO collabdocs_app');
    await pool.query(
        `INSERT INTO users (id,email,"displayName","updatedAt") VALUES ('cover-before-migration', 'cover-owner@example.invalid', 'legacy owner', now())`,
    );
    await pool.query(
        `INSERT INTO documents (id,title,"ownerId","updatedAt","yjsSnapshot","coverPublicId","coverImageUrl","coverType")
        VALUES ($1,'legacy fixture','cover-before-migration',now(),$2,'collabdocs/covers/11111111-1111-4111-8111-111111111111','https://example.invalid/old.png','CUSTOM')`,
        [legacyId, Buffer.from([0, 1, 255, 42])],
    );
    legacyBefore = (
        await pool.query('SELECT to_jsonb(d) AS data FROM documents d WHERE id=$1', [legacyId])
    ).rows[0].data;
    // Temporarily make the synthetic role unsafe, then run the exact fifth SQL
    // directly. It must reject and roll back all DDL before normal Prisma deploy.
    await admin.query('ALTER ROLE collabdocs_app INHERIT');
    try {
        const sql = fs.readFileSync(path.join('prisma/migrations', fifth, 'migration.sql'), 'utf8');
        const client = await pool.connect();
        try {
            await assert.rejects(client.query(sql), /Refusing cover grant to elevated/);
            await client.query('ROLLBACK');
            assert.equal(
                (await client.query("SELECT to_regclass('public.cover_assets') AS name")).rows[0]
                    .name,
                null,
            );
            assert.equal(
                (
                    await client.query(
                        'SELECT to_regclass(\'public."documents_coverPublicId_idx"\') AS name',
                    )
                ).rows[0].name,
                null,
            );
            elevatedGuardVerified = true;
        } finally {
            client.release();
        }
    } finally {
        await admin.query('ALTER ROLE collabdocs_app NOINHERIT');
    }
    fs.cpSync(path.join('prisma/migrations', fifth), path.join(migrationPath, fifth), {
        recursive: true,
    });
    deployMigrations();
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
    owner = await prisma.user.findUniqueOrThrow({ where: { id: 'cover-before-migration' } });
    outsider = await prisma.user.create({
        data: { email: 'cover-outsider@example.invalid', displayName: 'outsider' },
    });
});
after(async () => {
    mock.restoreAll();
    try {
        await app?.close();
        await appPool?.end();
        await pool?.end();
    } finally {
        // Delete ONLY the database and roles positively created by this suite.
        try {
            if (createdDb) await admin.query('DROP DATABASE collabdocs_cover_test WITH (FORCE)');
            if (createdApp) await admin.query('DROP ROLE collabdocs_app');
            if (createdOwner) await admin.query('DROP ROLE collabdocs_cover_owner_test');
        } finally {
            await admin?.end();
            if (migrationTemp) fs.rmSync(migrationTemp, { recursive: true, force: true });
        }
    }
});

test('elevated runtime role is refused and fifth migration DDL rolls back before safe release', () => {
    assert.equal(elevatedGuardVerified, true);
});

test('additive fifth Prisma migration preserves legacy rows and exact history under restrictive runtime RLS', async () => {
    const after = (
        await pool.query('SELECT to_jsonb(d) AS data FROM documents d WHERE id=$1', [legacyId])
    ).rows[0].data;
    assert.deepEqual(
        after,
        legacyBefore,
        'all pre-migration document metadata and snapshot bytes preserved',
    );
    const history = (
        await pool.query(
            'SELECT migration_name, checksum, finished_at, rolled_back_at FROM _prisma_migrations ORDER BY migration_name',
        )
    ).rows;
    assert.equal(history.length, 5);
    assert.deepEqual(history.slice(0, 4), legacyHistory);
    assert.equal(history[4].migration_name, fifth);
    assert.ok(history[4].finished_at && !history[4].rolled_back_at);
    assert.equal(
        (await appPool.query('SELECT count(*)::int AS count FROM cover_assets')).rows[0].count,
        0,
    );
    const policy = await pool.query(
        `SELECT roles, cmd, qual, with_check FROM pg_policies WHERE schemaname='public' AND tablename='cover_assets'`,
    );
    assert.equal(policy.rows.length, 1);
    const { roles, ...rule } = policy.rows[0];
    assert.deepEqual(typeof roles === 'string' ? roles.replace(/[{}]/g, '').split(',') : roles, [
        'collabdocs_app',
    ]);
    assert.deepEqual(rule, { cmd: 'ALL', qual: 'true', with_check: 'true' });
    const privilege =
        await pool.query(`SELECT NOT r.rolsuper AND NOT r.rolbypassrls AND NOT r.rolcreaterole AND NOT r.rolcreatedb AS limited,
        c.relrowsecurity AS rls,
        has_table_privilege('collabdocs_app','cover_assets','SELECT') AND has_table_privilege('collabdocs_app','cover_assets','INSERT') AND
        has_table_privilege('collabdocs_app','cover_assets','UPDATE') AND has_table_privilege('collabdocs_app','cover_assets','DELETE') AS crud,
        NOT has_table_privilege('collabdocs_app','cover_assets','TRUNCATE') AND NOT has_table_privilege('collabdocs_app','cover_assets','REFERENCES') AND
        NOT has_schema_privilege('collabdocs_app','public','CREATE') AND NOT has_database_privilege('collabdocs_app','collabdocs_cover_test','TEMP') AS no_ddl
        FROM pg_roles r CROSS JOIN pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE r.rolname='collabdocs_app' AND n.nspname='public' AND c.relname='cover_assets'`);
    assert.deepEqual(privilege.rows, [{ limited: true, rls: true, crud: true, no_ddl: true }]);
    await assert.rejects(appPool.query('SELECT count(*) FROM _prisma_migrations'), {
        code: '42501',
    });
    const publicGrants = await pool.query(`SELECT count(*)::int AS count FROM pg_class c
        JOIN pg_namespace n ON n.oid=c.relnamespace
        CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) a
        WHERE n.nspname='public' AND c.relname='cover_assets' AND a.grantee=0`);
    assert.equal(publicGrants.rows[0].count, 0, 'no PUBLIC table privileges');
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
        .send({
            ...payload(asset),
            coverPublicId: 'collabdocs/covers/22222222-2222-4222-8222-222222222222',
        })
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
    const { SchedulerRegistry } = require('@nestjs/schedule');
    const job = app.get(SchedulerRegistry).getCronJob('cover-retirement-retry');
    assert.equal(job.isActive, true);
    const previousWait = job.waitForCompletion;
    job.waitForCompletion = true;
    try {
        await job.fireOnTick();
    } finally {
        job.waitForCompletion = previousWait;
    }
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
        coverPublicId: 'collabdocs/covers/11111111-1111-4111-8111-111111111111',
        coverImageUrl: 'https://example.invalid/old.png',
        coverType: 'CUSTOM',
    };
    const doc = await prisma.document.findUniqueOrThrow({ where: { id: legacyId } });
    assert.deepEqual(
        {
            coverPublicId: doc.coverPublicId,
            coverImageUrl: doc.coverImageUrl,
            coverType: doc.coverType,
        },
        legacy,
    );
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
