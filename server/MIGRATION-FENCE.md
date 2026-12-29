# CollabDocs migration fence (free-tier backend)

The immutable process-start environment flag is **`COLLABDOCS_MIGRATION_FENCE=true`**. Only exact strings `true` and `false` are accepted; an absent variable defaults to false. An empty string, typo or any other value prevents startup. There is no HTTP, cookie, header or runtime bypass. Set explicitly to `false` to resume normal service using a **new process**.

## What is fenced

- Fenced startup selects a separate Nest module with only the health routes, configuration and a lazy, one-connection PostgreSQL readiness pool. It does **not** initialize the normal Prisma mutation client, auth/user/document/permission/notification/AI/Cloudinary modules, gateways, scheduler or collaboration snapshot loops. The pool performs only a fixed `SELECT 1` readiness probe. It uses the same supplied `DATABASE_URL` connection-string and TLS semantics as the normal node-postgres Prisma adapter. For an external hosted DB use its supported pooler URL with verified TLS (`sslmode=verify-full`); do not disable verification.
- Exact GET/HEAD `/api/v1/health/live` **and** legacy `/api/v1/health` are process-only; exact GET/HEAD `/api/v1/health/ready` intentionally checks DB connectivity and returns sanitized `checks.database`. Unavailable DB yields readiness 503 with `status: down` and `checks.database.status: down` but both liveness routes remain 200, as long as startup configuration is valid. Only explicit readiness may wake Neon. All three health routes include the boot/fence headers and no-store. Normal-mode liveness also preserves prior case/trailing-slash aliases; the fenced allowlist remains exact.
- Everything else, including GET application endpoints, auth/refresh/logout, other HTTP methods even on health paths, CORS preflight, Engine.IO polling and raw websocket/CONNECT upgrades, receives 503 with `Retry-After: 60`, a maintenance message, and `Cache-Control: no-store`. CORS for the configured frontend is applied before the fence so the browser can process the 503. No socket authentication or session is created.
- Health responses in either mode contain `X-CollabDocs-Migration-Fence: true|false` and `X-CollabDocs-Boot-ID` (random per process; not a credential). Fenced denial responses carry the same headers. Boot logs record `mode=normal|fenced bootId=...`. Normal graceful shutdown logs `Collaboration drain complete: all active checkpoints flushed` before `Database disconnected`; a flush error is not success.

## Branded frontend maintenance page

After both frontend and fence-capable backend builds are deployed, the Angular
app detects deliberate maintenance automatically using the existing exposed
`X-CollabDocs-Migration-Fence` header on `GET /api/v1/health/live` (not database
readiness and not a generic HTTP 503). Confirmed `true` displays a modal
CollabDocs maintenance page and holds auth/normal API calls. Only an explicit
`false` response dismisses a known fence; network or database failure does not
invent a maintenance state or clear a confirmed fence.

The app checks on startup, on visible-tab transport failures (throttled), every
60 seconds while visible in normal mode and approximately every 10 seconds
while visibly fenced, or when the user chooses **Check again**. Checks are
single-flight and bounded to 10 seconds; hidden tabs do not poll and recheck
when visible. The probe has no bearer token or credentialed CORS request and
does not invoke Prisma or Neon readiness. Active visible tabs do incur a small
process-only heartbeat; no background tab or DB wake is necessary. No ETA is
displayed and **Check again** cannot change backend mode.

For an already opened document, the modal leaves the router and editor/Yjs
instance mounted, pauses the realtime transport without discarding pending
local revisions, and resumes authorized sync on normal restart. Keep the tab
open; closing/reloading, expired sessions or revoked access still have their
normal recovery limits. The page is not a guarantee of browser-local
durability. A deliberate maintenance response also blocks new frontend writes,
refresh and AI requests; the backend fence remains the authoritative write
barrier. Google identity SDK loads lazily only when the normal Login view is
ready, rather than when a fenced tab first opens.

Enabling/disabling remains an explicit operator boot setting and restart:
`true` on the intended backend instance, `false` on a fresh normal one. During
overlapping deployments, a public maintenance page is **not** proof that a prior
normal writer has drained or stopped. Follow the release order below.

## Required release order

**No production migration should occur without an independently verified backup and explicit cutover approval.** The fence is not a paid Render maintenance-mode feature or a database ACL. Keep connection URLs, credentials, cookies, dump contents and row values in protected channels/files only; never print them in logs, terminal output, PRs or chat. Use only non-sensitive boot headers, aggregate checks and status codes as deployment evidence.

1. Release this exact fence-capable revision in **normal mode** against the existing source DB. Verify normal health/readiness and authenticated synthetic operations, and record its boot ID. Confirm the deployed build/start command, hooks, scheduled jobs and deployment policy do **not** separately execute migrations, seeds, writes or competing deploys. Use regular deploy/restart behavior, not merely a saved environment change. Ensure you can observe the old instance's drain and termination in platform logs/events; otherwise abort.
2. Leave source DB credentials unchanged. Set `COLLABDOCS_MIGRATION_FENCE=true` and deploy/restart the fence-capable revision. Keep server running; no paid maintenance mode is needed. Wait for the new fenced process to become live and ready. A platform may overlap old/new instances during rollout. **Public fence responses alone do not prove the prior writer stopped.** Wait for source-connected old normal instance(s) to have completed collaboration drain, disconnected from PostgreSQL, and actually terminated. Check Render deployment/instance events and correlate old boot log IDs. If termination was forced, drain error occurred, another writer remains, or the observations are missing, do not take the final dump; recover and re-verify.
3. Verify the fenced boot ID/mode repeatedly, including source DB readiness, denied HTTP/Socket.IO polling and raw WebSocket upgrade. Confirm no unfenced instance, external app instance, direct SQL user, background worker, DB-side scheduled job, import, replication process or other source writer can mutate the migrated records during the final snapshot/cutover. Review source write activity and verify row/snapshot fingerprints stable. Pooler idle connection counts alone do not prove absence of writers. External/reused DB privileges and previously running processes are **outside this process fence**.
4. Take the final consistent source export after the drain/termination gate. Restore and verify schema, rows, constraints, auth data, and binary snapshots on the authorized target. Keep the source intact. For target credential changes, keep fence true and change both the application pooler URL (`DATABASE_URL`) and direct CLI URL (`DIRECT_URL`) as planned (do not run schema migrations automatically on startup). Deploy the same fenced revision against target, confirm new boot ID, liveness and explicit `/health/ready` on the target, and denied HTTP/socket probes. Confirm out-of-band that readiness is actually querying the intended target; the health response deliberately does not expose database hosts or credentials.
5. Only after the target restore, comparison, rollback boundary and user-approved go/no-go checks pass, explicitly set `COLLABDOCS_MIGRATION_FENCE=false` and restart/deploy the target service. Confirm a new normal boot ID and authenticated synthetic tests (including save/reload and reconnect). The moment normal target writers resume, switching back to an old source without a reconciliation plan can lose new writes. Before that point, rollback can reconfigure the still-fenced service to the unchanged source, verify, then explicitly restart normal against the source.

### Non-mutating probes while fenced

Use the verified backend origin in `BASE` (no credentials needed):

```sh
curl -i "$BASE/api/v1/health/live"
curl -i "$BASE/api/v1/health"       # legacy process-only alias
curl -i "$BASE/api/v1/health/ready" # deliberate DB readiness: on demand only
curl -I "$BASE/api/v1/health/live"
curl -i "$BASE/api/v1/docs"
curl -i "$BASE/socket.io/?EIO=4&transport=polling"
curl -i -N --http1.1 -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
  -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' \
  "$BASE/socket.io/?EIO=4&transport=websocket"
```

Expected: both process-only liveness routes GET/HEAD 200 with no database checks; explicit /health/ready GET/HEAD 200 for the confirmed DB (503 if unavailable); application/polling/upgrade 503 with Retry-After; same fenced boot marker throughout. A proxy can mask raw upgrade response details, so also test actual Socket.IO clients for both namespaces and transports: connection must fail before any session/sync event. No test should mutate real production documents.

## Regression suite

`npm run test:integration` includes the real PostgreSQL fence test with separate subprocess launches of the real entry point, synthetic fixtures, actual Socket.IO polling/WebSocket connections, old process SIGTERM drain and termination, complete fingerprints of all six public tables (including Prisma migration history) before/after the fenced process, explicit normal restart, invalid startup flag, and DB-unavailable readiness vs liveness. It requires the existing guarded disposable local `collabdocs_test` database. This is evidence for the application mechanism, not proof that a specific production cloud deployment terminated its old writer.
