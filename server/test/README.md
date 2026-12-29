# Test suites

GitHub Actions runs backend unit and PostgreSQL integration tests alongside Angular component tests, lint and production builds. External Google Identity verification and Gemini SDK responses are stubbed; application JWTs, refresh persistence, HTTP guards, NestJS, Socket.IO and Yjs run through the actual application. No external provider credentials or live database are used.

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
node --test --test-concurrency=1 test/durability.integration.test.cjs
```

Integration tests reject absent, nonlocal, differently named or data-containing databases. The named database must be disposable; fixtures are generated during the suite and removed at shutdown. No production database URL should be used.

Frontend: run `npm ci` and `npm test -- --watch=false` from `client/`.

## Backend test inventory

The strict CI gate (`bash scripts/ci/backend-unit.sh`, `bash scripts/ci/postgres-tests.sh` from the repository root) requires the complete test inventory, nonempty reports, no skip/failure, and measured coverage floors. Run the latter with three identical explicit local test database URLs, as described above. A passing count alone is not the contract.

| Area | Behavioral coverage |
| --- | --- |
| Identity and sessions | JWT signature, expiry, independent sessions, same-second rotation race, one-time refresh, missing/wrong-kind credentials, expired stored session removal, logout and hashed token persistence. Google verification is the sole mocked identity boundary. Synthetic distinct subjects sharing the same email must not receive another account; same-subject first-login races converge and conflicting subjects cannot claim the same email. |
| Profile and sharing | Validated profile mutation, case-insensitive user search excluding self, no password disclosure, document CRUD/copy, owner-only access management, forged/elevated grant rejection, explicit versus public role precedence, access requests and concurrent single resolution, transactional rollback on failed approval, live grant/downgrade/revocation. |
| Notification and retention | Authenticated per-user socket room delivery, cross-account notification read/marking isolation, persisted state, old resolved/read cleanup versus pending/unread/recent retention and expired versus valid token rows. Both direct cleanup and the actual registered Nest cron callback are exercised; one active nightly job is required in normal startup and no sweeper or scheduler is permitted in fenced startup ([#33](https://github.com/Chhatarapati-Chandril/collab-docs/issues/33)). |
| Collaborative integrity | Real sockets: unauthorized handshake rejection, concurrent Yjs convergence, idempotent replay, incremental deletes persisted and rehydrated, malformed payload rejected without mutation and subsequent valid edit succeeds, cross-room awareness isolation, live deletion/disconnection and relational cascades. Real PostgreSQL lock/rejection cases prove final checkpoint serialization, reconnect retention, dirty-only writes, retry and graceful shutdown. Copies reflect already accepted live edits even during a blocked source checkpoint, remain independent, and preserve the saved snapshot of an inactive source without creating another live room. |
| AI backend | Pure prompt context/selection bounds and role structure; real HTTP guard/DTO checks, no provider call for unauthorized/malformed requests, unavailable provider, canonical action/chat response, fallback before output and no replay/false completion after partial SSE failure, provider quota errors. External Gemini SDK responses only are stubbed; the client-side multi-tab insertion policy is exercised separately in Angular and real Chromium. |
| Error/permission contracts | Effective-role matrix including invalid non-owner OWNER grants, exception response status/validation arrays, production unknown-error redaction, local diagnostic extraction and token/password hashing. |
| Migration fence and readiness | Real subprocess boot and SIGTERM drain with PostgreSQL; fence denies non-health HTTP and both socket namespaces, no mutation survives, liveness survives unavailable DB while readiness fails, malformed flag refuses boot. Real PostgreSQL traffic via a disposable transparent loopback TCP proxy proves repeated legacy `/health` and `/health/live` GET/HEAD send zero additional bytes/connections, explicit `/health/ready` sends actual database traffic, and disconnecting the proxy yields truthful readiness 503 in both normal/fenced boots without changing the fixture DB. |

### Regression sensitivity evidence

The following temporary mutations in a separate, disposable compiled checkout on PostgreSQL 17.12 were rejected by the new integration tests. The exact original files were restored after each attempted mutation; no intentionally broken code is committed.

| Deliberate fault | Failure asserted |
| --- | --- |
| Removed recipient filter from notification REST query | An unrelated account could retrieve the target notification; the cross-account non-disclosure assertion failed. |
| Broadcast awareness to the entire socket namespace rather than its document room | The unrelated room received a presence packet; its zero-event assertion failed. |
| Dropped delete-only Yjs updates before applying server state | Peers received the edit, but the rehydrated PostgreSQL snapshot contained the old characters. The persisted-text equality assertion failed. |

### Coverage scope

Jest source coverage continues to cover application TypeScript files, not the specs. The production TypeScript build now excludes `*.spec.ts`; compiled Node integration coverage therefore excludes three previously unexecuted compiled spec files. This corrects artifact hygiene rather than claiming additional runtime behavior coverage: the old integration line numerator was 4,140 and durability numerator 3,088; on the same 5,259 runtime lines their baseline rates were 78.72% and 58.72% (versus 5,349 lines with test artifacts). Exact old minimum ratios were not lowered; measured repeatable new floors and all test identities are recorded in `scripts/ci/baselines.json`. Durability behavior is unchanged by the denominator correction. The initial backend test expansion did not modify production application logic.

Coverage remains a regression boundary, not a claim of exhaustive security, performance or browser-level end-to-end coverage. Actual Google/Gemini/Cloudinary availability and deployed behavior require isolated post-release checks; cover lifecycle and authoritative multi-tab AI insertion fixes use separate release candidates and tests ([#20](https://github.com/Chhatarapati-Chandril/collab-docs/pull/20), [#22](https://github.com/Chhatarapati-Chandril/collab-docs/pull/22)). Do not bless known bugs by asserting unintended behavior.

### Nightly retention release guard

The scheduler registration fix is a **separate post-Neon-cutover release**. In an unchanged normal application boot the real Nest scheduler had zero cron jobs; the new regression failed on that count. Registering the existing provider exactly once makes its existing daily 03:00 server-local-time schedule active. Its cleanup predicates and migration schema are unchanged. The test awaits the actual registered callback and checks exact PostgreSQL rows: expired sessions and old resolved/read notifications disappear; valid sessions, pending requests, unread and recent records remain intact. The health-only fence context cannot resolve either the sweeper or scheduler provider.

Free hosting may suspend the service before 03:00; registration does not guarantee execution while the process is asleep. Do not force keepalive or run the destructive cleanup manually against production to verify this candidate. Release only after initial PostgreSQL copy verification and backup, then check normal startup and the next naturally scheduled cleanup through operational logs without exposing rows. Keep #33 open until live verification.


### Google account identity and document-copy release guard

Use the verified Google provider subject as the account identity, not the
email address. A new user requires a verified email. Unique-constraint races
can resolve only to an existing matching subject. An already linked subject
can continue signing in even if its Google email claim changes; the existing
application email is not rewritten. A legacy user with a null Google subject
or a different linked account cannot be relinked automatically by email. If
legacy accounts exist, review a secure account-recovery/linking workflow
before deployment; this patch performs no user-data migration.

See [Google's backend identity guidance](https://developers.google.com/identity/sign-in/web/backend-auth).
The integration tests substitute Google's verification result with synthetic
claims, not real provider credentials. This proves the application's binding
and session behavior, not a live Google account or production reproduction.

The copy regression uses acknowledged real Yjs/Socket.IO updates and a fresh
PostgreSQL instance. An authorized copy captures the server-accepted state
without forcing a source checkpoint, and an inactive source is copied from
fresh persisted bytes. It does not promise to copy unacknowledged edits still
on another disconnected client. Cover references are not changed by this
candidate.
