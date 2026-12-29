# Test suites

GitHub Actions runs backend unit and PostgreSQL integration tests alongside Angular component tests, lint and production builds. External Google Identity verification is stubbed only; application JWTs, refresh persistence, HTTP guards, NestJS, Socket.IO and Yjs run through the actual application. No external provider credentials or live database are used.

## Run locally

From `server/`, after installing dependencies and generating Prisma Client:

```sh
npm test -- --runInBand
npm run build
```

Start a disposable PostgreSQL 17 instance, for example with Docker:

```sh
docker run --rm --name collabdocs-test-pg -e POSTGRES_USER=test \
  -e POSTGRES_PASSWORD=test -e POSTGRES_DB=collabdocs_test \
  -p 5432:5432 postgres:17
```

In another terminal (from `server/`):

```sh
export TEST_DATABASE_URL=postgresql://test:test@127.0.0.1:5432/collabdocs_test
export DATABASE_URL="$TEST_DATABASE_URL" DIRECT_URL="$TEST_DATABASE_URL"
npx prisma migrate deploy
npm run test:integration
node --test --test-concurrency=1 test/cover-assets.integration.test.cjs
```

Integration tests reject absent, nonlocal, differently named or data-containing databases. The named database must be disposable; fixtures are generated during the suite and removed at shutdown. No production database URL should be used.

Frontend: run `npm ci` and `npm test -- --watch=false` from `client/`.

## Coverage boundary

The baseline tests exercise token signatures and expiry, token hashing, confirmation dialog and reconnect indicator behavior, application authentication with mocked third-party Google verification, health, document CRUD and authorization, notifications and access grant/revocation, and binary Yjs updates over real sockets with PostgreSQL snapshot persistence. It does not claim complete coverage. Dedicated fix PRs should include failing-before/passing-after regression tests for the already reported role-downgrade/socket lifecycle (#3), REST link-access consistency, snapshot save/cleanup race (#2), and same-second refresh-token collision; those defects are not treated as acceptable current behavior here.

## Cover lifecycle

The additive cover registry migration preserves every existing document and cover field. Legacy cover IDs are not trusted: existing displays and server-derived copies remain valid, but these IDs cannot be attached to another document via a client payload or reach automatic Cloudinary deletion. New uploads register their server-generated IDs, uploader, and canonical URLs. Document reference mutations retire only the last unused trusted asset in the same database transaction; deletion occurs after commit. Provider failure keeps a durable retired record for the nightly cleanup retry. A canceled upload that has never been attached is retained; it is not automatically deleted. The cover integration suite exercises the real API and PostgreSQL while stubbing only the external provider.

**Rollout guard:** Release this additive migration separately, only after the database hosting migration is verified. Back up the target PostgreSQL database, apply the checked-in migration, and deploy matching application code without overlapping old and new writer versions. Rehearse with a synthetic cover upload, copy, replacement, and removal; confirm only the final trusted unused asset is deleted. Do not delete or backfill trusted IDs for historical cover references. If the migration or release fails, keep the additive registry and existing metadata intact while rolling back the application; reconcile any new uploads before resuming writes.
