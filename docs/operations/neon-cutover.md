# CollabDocs PostgreSQL cutover runbook

**Target window:** 31 December 2026, after the Notice Board pilot observation. **Status:** preparation only; do not execute against production until the go/no-go checklist is signed off. Goal: transfer every existing application record from Supabase to a separate Neon Free PostgreSQL 17 project, without losing a committed edit or exposing private data.

## 1. Scope and verified starting point

Read-only hosting and repository checks on 29 December:

| Component | Current / intended state |
| --- | --- |
| Source | Supabase PostgreSQL 17, Tokyo, healthy when checked. Retain it for rollback. |
| Target | New, separate Neon Free project, AWS Oregon (`aws-us-west-2`), PostgreSQL 17; not the Notice Board project. Confirm effective compute suspend settings and quotas on cutover day. |
| Backend | Render Free, Oregon, one Node instance, `server/` root, branch `main`, auto-deploy on commits; no explicit health check path was configured when inspected. |
| Frontend | Vercel Angular app; keep the existing backend origin, OAuth client configuration and cookie semantics. |
| Data path | Prisma 7 + `pg` adapter. `DATABASE_URL` is runtime connectivity; `DIRECT_URL` is the Prisma CLI connection. No replacement of Google sign-in, JWT auth, Cloudinary, Gemini, Socket.IO or Yjs. |
| Release | Stability candidate [#21](https://github.com/Chhatarapati-Chandril/collab-docs/pull/21) is not yet deployed. Release only its final CI-verified SHA plus the separately approved migration fence. |

The initial cutover includes the five application tables `users`, `documents`, `doc_permissions`, `notifications`, `refresh_tokens` and `_prisma_migrations` (six tables total), both enums, constraints, indexes and defaults. Preserve all IDs, relationships, nullable fields, binary `yjsSnapshot`, timestamps, refresh-token hashes/expiry, identity metadata, notification JSON and cover references. The migration history must retain the four existing migration records and checksums (no regenerated history). Do not export Supabase-managed auth/storage/realtime schemas unless a separately identified application dependency changes this scope; stop and review unexpected public objects or cross-schema dependencies before proceeding.

**Excluded:** Cover registry [#20](https://github.com/Chhatarapati-Chandril/collab-docs/pull/20) adds a fifth Prisma migration. Defer this until the initial Neon cutover is verified and a fresh backup has been verified. Do not apply or copy the new registry into this initial migration. Also exclude unrelated feature work and infrastructure changes.

## 2. Hard go/no-go gates

- [ ] Notice Board guest view/categories/notices and backend are healthy after the two-day pilot; inspect Render errors and actual Neon usage. Verify Free project quota and effective auto-suspend (prefer 5 minutes where available); no paid upgrade. The pilot endpoints were observed idle/suspended on 29 December even though a project settings field showed a zero suspend timeout, so use endpoint state/history rather than interpreting that field alone. If a compute stayed awake unexpectedly, investigate before provisioning the next project.
- [ ] Release candidate and migration-fence regression suites pass, including real PostgreSQL 17/sockets, permission changes, overlapping Yjs checkpoint, transient write failure and graceful shutdown. Confirm exact SHA for deployment; no unreviewed migrations.
- [ ] A source direct or session-mode connection and target direct connection from the authorized execution environment have been tested, with TLS certificate verification. Tool versions and storage are ready; no passwords or URLs copied into chat/logs.
- [ ] An isolated exact-schema rehearsal and recoverable backup mechanism pass. Verify target PostgreSQL version, empty `public` schema, expected roles, and database health before any production restore.
- [ ] A tested application write fence is available. **Render's hosted maintenance mode is paid-only**, and waiting a checkpoint interval or showing a frontend banner does not prevent REST/WebSocket writes. The current free service cannot use paid maintenance mode. If the fence cannot be deployed/observed, abort.
- [ ] A verified source-writer inventory exists (backend process, scheduler, any direct DB users or jobs); no external source writers may remain during the final copy. Freeze is application-scoped, not a database access-control lock. Unexpected writers are a hard stop.
- [ ] Record approved deployment SHA, current Render deploy/config/health path, auto-deploy setting, source connection secret references and rollback plan in protected operational storage. Stop auto-deploy during the migration window (including docs-only merges); do not touch other services. Ensure old credentials remain valid for rollback.

## 3. Connections and safe backup handling

Use authorized operator access only. Do not reset the source password to obtain a connection string: that would break the running app. Obtain connection parameters via authorized secure hosting/database UI or credential manager and keep them out of model/tool output, command history and public artifacts.

| Use | Connection |
| --- | --- |
| Supabase export | Direct PostgreSQL port 5432 where IPv6 is supported; if IPv6/DNS routing prevents it, use the exact **Session pooler** connection from Supabase Connect, port 5432, with its provider-issued username/host. Do not reconstruct the hostname and do not use port 6543 transaction pooler for a dump. |
| Neon import and Prisma CLI | Direct (non-`-pooler`) URL with verified TLS; set server `DIRECT_URL` to that endpoint using a dedicated migration/owner credential. |
| Render backend runtime | Neon pooled `-pooler` URL with verified TLS as `DATABASE_URL`; separate least-privilege login with `CONNECT`, schema `USAGE`, and only required table CRUD (no DDL or database ownership). Verify permissions and default privileges for future reviewed migrations. |

Use matching PostgreSQL 17 client utilities (`pg_dump`, `pg_restore`, `psql`); test `SELECT current_database(), current_setting('server_version')` from the intended runner before freezing. Do not print connection strings. Use `sslmode=verify-full` and the provider's documented trusted CA/system roots; never disable TLS verification. Use a bounded connection timeout appropriate for cold start, and no `set -x` or shell debug tracing. If the cloud computer cannot resolve/reach source direct, verify the session pooler on IPv4; if target direct remains unreachable, use an authorized environment that can reach both or an authorized encrypted native backup/import handoff.

**Connector-only fallback:** Supabase and Neon SQL connectors can verify schema metadata, counts and digests without returning any raw records. Their general SQL tools return row values and take raw SQL strings (not bound data parameters), so copying document bodies, identities or token hashes through chat/tool logs or interpolated SQL is **not** a safe substitute for native backup. Only if an authorized private data relay supports protected files or parameterized transfer, no surfaced row payloads, complete non-truncated results, deterministic keyset chunks and an all-or-nothing transaction, may an operator use schema-matched JSON/typed transfer (preserve bytea bytes, nulls, timestamps and migration rows). Rehearse it with synthetic data and prove the same digests first. Otherwise stop and obtain a secure, authorized native export/import path. Never reconstruct a dump from summaries or discard refresh tokens/snapshots. No server-file/OS SQL access, pasted credentials, public files, GitHub artifacts or plaintext data in tool outputs.

## 4. Rehearse before the migration window

- [ ] Create an isolated synthetic PostgreSQL 17 source with the four checked-in migrations; seed only fake users, shares, notifications, JWT hashes, cover metadata and Yjs snapshots (nonempty, null and empty bytes; Unicode and punctuation). Use a separate empty destination. Rehearse the native copy and independent verification in Sections 6–7, including `prisma migrate status` and Yjs hydration.
- [ ] Use the validated candidate with an isolated Neon branch/database, synthetic test identities and mock/test external services as appropriate. Prove owner/editor/viewer, live permission revoke, concurrent edits, logout and refresh, checkpoint + graceful restart/reopen, and fence-on/fence-off behavior. Do not point staging or test CI at the production source or target.
- [ ] Verify process-only keepalive `/api/v1/health/live` never queries PostgreSQL; leave `/api/v1/health` as explicit database readiness. Verify startup, ordinary cold query and readiness can survive the actual Neon idle suspension. Keep the GitHub workflow pointed at process liveness; the candidate derives `/health/live` from the existing endpoint secret. Set Render health check path to process liveness only after it exists in the deployed code. Do not schedule continuous DB probes; retain legitimate maintenance jobs only.

**Rehearsal evidence (29 Dec):** Native `pg_dump`/`pg_restore` 17.12 successfully copied six tables including all four Prisma migration records between two disposable PostgreSQL 17.12 databases using the current candidate schema. The [aggregate verifier](verify-postgres-copy.sql) matched source/target counts, SHA-256 row digests, null/empty/binary snapshot digest, and column/enum/constraint/index and RLS definitions. The fake multilingual Yjs document hydrated to its original content; Prisma migration status was up to date. This confirms the native method and verifier on synthetic data, not live source connectivity or a production backup.

## 5. Freeze the source, then drain

1. Announce the maintenance window, stop unrelated deployments, and deploy the CI-verified stability/fence release in **normal** mode while it still uses the existing Supabase database. Validate liveness, readiness, normal API and socket behavior, and checkpoint logs. Do not switch database URLs yet.
2. Deploy the tested free-tier fence by setting `COLLABDOCS_MIGRATION_FENCE=true` while preserving Supabase URLs and all JWT/GOOGLE/AI/Cloudinary settings. The fence uses a health-only startup path: only exact `GET`/`HEAD /api/v1/health/live` and `/api/v1/health` may be served; auth/API/OPTIONS/socket polling and WebSocket upgrades cannot start. No scheduler or collaboration timers in the fenced instance. Confirm the actual deployed fence behavior, not merely the presence of an env value.
3. The previous normal instance must terminate gracefully after new fenced instance takes traffic. #21's Yjs checkpoints run at 15-second dirty intervals and the empty-room grace is 5 seconds. `SIGTERM` invokes the drain before Prisma disconnects. Inspect old instance logs for `Collaboration drain complete` and `Database disconnected`, with the correct boot/deploy ID, and confirm old instance terminated; Render documents a default 30-second SIGTERM-to-SIGKILL delay. A hard kill or missing/failed checkpoint confirmation is a stop condition; 15 seconds alone proves nothing. There may be an old-socket window during rolling handoff, so do not begin the copy until it ends.
4. Probe the fenced backend (all examples use the approved production origin supplied privately as `BACKEND_ORIGIN`):

```bash
curl --fail --silent --show-error "$BACKEND_ORIGIN/api/v1/health/live" >/dev/null
curl --fail --silent --show-error "$BACKEND_ORIGIN/api/v1/health" >/dev/null
# Expect 503 + Retry-After: 60 + X-CollabDocs-Migration-Fence: true; no mutation.
curl -sS -D - -o /dev/null -X POST "$BACKEND_ORIGIN/api/v1/docs" -H 'content-type: application/json' -d '{}'
curl -sS -D - -o /dev/null "$BACKEND_ORIGIN/socket.io/?EIO=4&transport=polling"
curl -sS -D - -o /dev/null --http1.1 "$BACKEND_ORIGIN/socket.io/?EIO=4&transport=websocket" \
  -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
  -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ=='
```

5. Confirm no source writer remains, including scheduled mutation jobs, direct DB users and stale app connections. Review connection metadata/active transaction counts only, not statement text or private rows. Confirm stable aggregate digests twice; source readiness probe is read-only but stop unnecessary probes. If fence unavailable, previous process has not drained, source checksum changes, source becomes unavailable, or any uncertainty remains, do not export or switch.

## 6. Capture and restore the final snapshot

Run from an authorized secure runner with PostgreSQL 17 client utilities. Create a protected/encrypted working directory on approved storage (`WORKDIR` below); do not use repo or shared/cloud artifacts. Use a mode-0600 libpq service file (`PGSERVICEFILE`) naming `collabdocs_source` and `collabdocs_target` with verified TLS and the authorized endpoints. Use a mode-0600 `PGPASSFILE` or approved credential provider for passwords. Do not print these files, URLs, or data. An encrypted source backup must remain recoverable according to the agreed retention policy.

```bash
set -euo pipefail
umask 077
# WORKDIR, PGSERVICEFILE and PGPASSFILE set securely, not from literal credential strings.
# VERIFY_SQL points to docs/operations/verify-postgres-copy.sql in the reviewed checkout.
pg_dump --version
pg_restore --version
# Confirm target is empty (no user tables/objects) before continuing.
psql 'service=collabdocs_target' -X -qAt -v ON_ERROR_STOP=1 \
  -c "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S');"
# Require expected zero; also review enum/functions/triggers/policies/extensions and ownership.

psql 'service=collabdocs_source' -X -qAt -F $'\t' -v ON_ERROR_STOP=1 \
  -f "$VERIFY_SQL" > "$WORKDIR/source.verify"
pg_dump --dbname='service=collabdocs_source' --schema=public \
  --format=custom --no-owner --no-acl --file="$WORKDIR/collabdocs.dump"
# Archive checksum for storage integrity, not a replacement for logical row comparison.
sha256sum "$WORKDIR/collabdocs.dump" > "$WORKDIR/archive.sha256"
pg_restore --list "$WORKDIR/collabdocs.dump" > "$WORKDIR/restore.toc"
# Inspect the TOC metadata; exclude only the existing default public schema CREATE entry.
# The fresh target already has public. Do not filter data, constraints or migration records.
awk '/^[0-9]+;.*SCHEMA - public / {print ";" $0; next} {print}' \
  "$WORKDIR/restore.toc" > "$WORKDIR/restore.list"
pg_restore --dbname='service=collabdocs_target' --no-owner --no-acl \
  --single-transaction --exit-on-error --use-list="$WORKDIR/restore.list" \
  "$WORKDIR/collabdocs.dump"
psql 'service=collabdocs_source' -X -qAt -F $'\t' -v ON_ERROR_STOP=1 \
  -f "$VERIFY_SQL" > "$WORKDIR/source-after.verify"
cmp "$WORKDIR/source.verify" "$WORKDIR/source-after.verify"
```

Inspect archive TOC and schema before import: expect six named tables including `_prisma_migrations`, two enums (`Permission`, `NotificationType`), all constraints/indexes, and no provider-managed/cross-schema dependencies. Omit only provider-owned default schema creation after positive verification that target `public` exists; if a provider-owned schema comment fails a rehearsal, explicitly exclude only that comment and rerun on a fresh disposable destination. Restore with no source-role privileges/owners; assign target ownership/least privileges separately. A `pg_restore` nonzero exit, surprising object, target not empty, truncated export, or changed source digest is **no-go**. Do not use `--clean`, `DROP`, `TRUNCATE`, disable constraints, skip errors, or restore over partially populated data; investigate and recreate a disposable destination only when authorized.

## 7. Verify integrity before changing runtime settings

```bash
psql 'service=collabdocs_target' -X -qAt -F $'\t' -v ON_ERROR_STOP=1 \
  -f "$VERIFY_SQL" > "$WORKDIR/target.verify"
cmp "$WORKDIR/source.verify" "$WORKDIR/target.verify"
```

- [ ] Exact source-before/source-after/target verifier equality. The verifier uses read-only repeatable-read transactions, UTC, ISO dates, hex bytea, canonical JSONB rows sorted by ID, and independent SHA-256 aggregation. It refuses unexpected public table/object inventory and cross-schema foreign keys. All six counts and row digests, binary snapshot nonnull count/byte total/digest, columns, enum order, constraints/indexes, RLS flags and migration count must match. This compares token hashes without returning them. Record only pass/fail and necessary aggregate results in the private run log; never disclose document/user data or dump contents. If mismatch, inspect schema/catalog and bounded aggregate partitions; do not hide it with re-encoding or skipping rows.
- [ ] Confirm the four committed Prisma records and checksums match the reviewed source history, no failed/rolled-back migration. Use `npx prisma migrate status` in `server/` with **target direct** `DIRECT_URL` supplied securely. Do not run `migrate dev`, `db push`, or rerun migration deploy against restored data just to silence a discrepancy. If history/schema drift, stop and reconcile separately.
- [ ] Verify appropriate foreign keys/unique constraints are present and validated; check RLS policies, triggers, functions, sequences/identity and extensions separately from the guard script. Current expected schema has no application sequence dependency or extra cross-schema objects; unexpected differences require review. Confirm runtime role can connect/perform intended CRUD on staged fixtures, cannot create schema objects, and migration user has only necessary future DDL privileges. The imported schema owner may differ from source as intended; no copied grant to public clients.
- [ ] Keep target production writes fenced. Confirm backup checksum and recovery path in the protected work directory; no production dry-run test writes before final digest comparison.

## 8. Switch, validate, reopen

1. On the same authorized Render service, update runtime `DATABASE_URL` (pooled app role) and `DIRECT_URL` (direct migration role) together, without replacing unrelated env values. Keep `COLLABDOCS_MIGRATION_FENCE=true`. Deploy the exact approved commit/config; wait for live state and old source process termination. Do not change frontend/provider keys or JWT secrets (existing sessions rely on retained token hashes and signing keys). Do not enable Neon Auth or any paid add-on. Retain old source secrets in approved storage for rollback.
2. Verify target fenced liveness/readiness once, fence HTTP/socket probes, actual deployed SHA and startup logs, and compare the target digest again against the source. Both databases should still have matching rows. Record the exact decision/time to release the fence. If uncertain, keep fence enabled and use pre-write rollback.
3. Explicitly set `COLLABDOCS_MIGRATION_FENCE=false` and restart/deploy matching code on Neon. Observe normal boot, process-only keepalive, no recurring DB readiness probes. Verify actual frontend plus authorized synthetic test users/documents: Google login, existing-session refresh, logout, owner/explicit/public permissions, two-session edits/revocation, Yjs snapshot flush, reconnect/reopen, controlled graceful restart and reopen, notifications and optional non-destructive image-display behavior. Do not edit real user documents or issue external requests unnecessarily. #20 cover registry and provider delete testing remain deferred.
4. Verify no unexpected DB errors, 5xx, socket failures, or quota pressure; confirm Neon compute can suspend during an idle observation window and wake on a real readiness/app query. The GitHub liveness schedule should keep only Render responsive, not wake the database. Check candidate #21's deployment regressions before marking those issues verified. Restore appropriate auto-deploy only after stabilization and according to agreed release process. Retain Supabase source intact; disable/stop its synthetic DB keepalive only after migration verification and rollback readiness, not during preparation. Do not cancel/delete either provider or Notice Board resources.

## 9. Rollback decision

| Point | Safe action |
| --- | --- |
| Before final copy | Leave/restore source configuration and normal release only after confirming old source is intact; resolve the fence/drain blocker first. |
| After copy, before releasing target writes | Source still authoritative and unchanged. Keep/restore fence; repoint both URLs together to source, restart in fenced mode, verify source readiness and digest, then release fence under the approved configuration. Preserve target and backup for investigation. |
| After target accepted any write | **Never simply repoint to stale Supabase.** Fence/drain target using the same process, preserve target backup, reconcile all intervening target changes (including token refreshes and scheduler writes), reverse-copy or otherwise restore into a verified rollback database with explicit scope/approval, compare integrity and only reopen after consistency. No destructive overwrite of an original database without separate approval. If reverse sync cannot be proven, keep maintenance mode and escalate. |

Maintain a private final ledger: fence/deploy IDs and drain evidence, DB versions and migration checks, source/target digest match, backup checksum and location, synthetic verification and logs, quota/idle suspension, rollback state and deferred #20 release. Retain/download backup only via approved encrypted storage with appropriate access/retention; clean temporary copies and credential files after the agreed retention workflow. Do not post credentials, tokens, raw record values, backups or private project identifiers in PRs, Issues or chat.

## Official references

- [Supabase connection methods](https://supabase.com/docs/guides/database/connecting-to-postgres) and [backup procedure](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore)
- [Neon pg_dump/pg_restore migration](https://neon.com/docs/import/migrate-from-postgres), [connection pooling](https://neon.com/docs/connect/connection-pooling), [plans](https://neon.com/docs/introduction/plans)
- [Render deployments and shutdown](https://render.com/docs/deploys), [maintenance mode availability](https://render.com/docs/maintenance-mode), [Free service limitations](https://render.com/docs/free)
