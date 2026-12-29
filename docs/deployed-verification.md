# CollabDocs deployed verification gate

This runbook defines what must be checked **after an authorized deployment**, before closing an issue. It is not a deployment request, and none of these checks has been run against production merely because this file exists.

Release candidates: [#21](https://github.com/Chhatarapati-Chandril/collab-docs/pull/21) (core stability), [#20](https://github.com/Chhatarapati-Chandril/collab-docs/pull/20) (cover lifecycle), [#22](https://github.com/Chhatarapati-Chandril/collab-docs/pull/22) (AI workspace). Verify only features actually included in the deployed commit. The checked-in test suite and release candidate CI remain mandatory.

## Setup and safeguards

- Record the deployed frontend and backend commit/build IDs, UTC test time, environment, and database target. Compare them with the approved candidate; a green CI result for another commit does not count.
- Begin with a public, unauthenticated smoke check. Run authenticated tests only in a separate, clearly designated synthetic test workspace with consent. Never use real user documents or personal content.
- For collaboration checks use **two legitimately signed-in test identities**, Owner A and Collaborator B, in separate browser profiles or isolated sessions. Do not reuse account credentials, copy tokens, impersonate anyone, or bypass sign-in. B can act as the public-link visitor by removing its explicit grant on a fresh synthetic document; use a third approved identity only if needed to distinguish concurrent independent collaborators.
- Create uniquely named disposable documents (for example, `QA-<date>-<issue>`), with made-up text, no personal details, and a tiny synthetic image for cover tests. Only intentionally grant access to these fixtures. No real-user writes, unexpected emails or fault injection on the deployed service. Use a permitted AI quota for one tiny synthetic generation, or leave the AI test blocked.
- For browser network / expiry checks, isolate the change to the test browser profile; never interrupt the service or other users. Controlled backend restarts, provider failure injection, forced DB failures, and low-level session races belong in isolated staging with explicit approval. Do not create a deliberate production outage to reproduce an old bug.
- Capture only non-sensitive evidence: screenshot of synthetic UI, HTTP status, role/event label, redacted log timestamp, result counts and matching deployment ID. Do not retain cookies, JWTs, authorization headers, connection strings, full request/response bodies, private IDs, or real data. Where an approved operator can inspect the database, query scoped QA fixture counts/state only; do not browse other records.
- Clean up the QA documents, grants and synthetic covers after verification, using supported app actions and respecting shared asset references. Do not delete unrelated or legacy Cloudinary objects. If cleanup needs separate permission, record it as pending.

### Result labels

| Label | Meaning |
|---|---|
| PASS — deployed | Expected behavior confirmed against the deployed commit with safe fixtures. |
| PASS — CI/staging only | Regression proven locally/CI/staging, but deployed behavior not checked; issue remains open. |
| BLOCKED | Need legitimate test login(s), staging restart window, provider access/quota, or approved operator. |
| FAIL | Actual behavior differs; capture non-sensitive evidence, keep issue open, and stop further rollout if critical. |

For each issue record the scenario(s), result, test date, deployed commit, minimal evidence and unresolved limitations. An issue is eligible for closure only after all applicable critical deployed scenarios pass and the owner agrees that any staging-only destructive/race conditions have sufficient separate evidence. Public health success alone does not close authenticated issues.

## Tier 1 — Public, read-only smoke

| Scenario | Expected result | Limits |
|---|---|---|
| Open deployed frontend in an unsigned browser. | Login shell loads without a blank page or endless loading indicator. Protected routes do not expose documents. | Do not attempt to guess protected document IDs or submit login credentials. |
| Check ordinary backend liveness endpoint `GET /api/v1/health/live` once. | HTTP 200 and service-alive response; no database dependency. | Exact route must match the deployed candidate and configured Render monitor. A public response cannot itself prove there were no SQL reads. |
| Check ordinary database readiness/health endpoint `GET /api/v1/health` once, if appropriate. | HTTP 200 and ready database status under normal operation. | Can wake Neon compute; avoid continuous polling or artificial DB failures. On outage, use staging to validate independent liveness. |
| Confirm candidate deployment/CI metadata in authorized dashboards. | Both deployments point to the intended commits and CI checks succeeded. | No environment variable or credential exposure; don't inspect unrelated user data. |

## Tier 2 — Authenticated synthetic regression matrix

| Issue | Safe deployed scenario | Expected observable behavior | Additional evidence or limits |
|---|---|---|---|
| [#2 — Snapshot durability](https://github.com/Chhatarapati-Chandril/collab-docs/issues/2) | A and B open one QA document, append different harmless markers, confirm converged text, close both editor tabs, wait for normal save/cleanup intervals, then reopen from a fresh tab. | Both markers persist exactly; title and content reload normally, with no missing accepted changes. | A normal reopen is deployed evidence, not proof of the overlapping-save or shutdown race. The blocked-write and graceful-shutdown regression must be green in isolated CI/staging. Controlled restart while QA edits are active requires a separately approved staging/maintenance exercise and no other live users. |
| [#3 — Live permission changes](https://github.com/Chhatarapati-Chandril/collab-docs/issues/3) | A grants B Editor, B joins QA document and makes a marker. A changes B to Viewer while B's editor stays open; B tries an ordinary edit. Then A removes B's remaining access on a restricted document. | B sees updated Viewer role, editing disabled; no new marker reaches A or the persisted document. On removal B's session disconnects/loses access and cannot regain it through normal reconnect. A remains authorized. | Two test accounts required. Keep UI and socket role/event evidence, not tokens. Also check upgrade Viewer→Editor and public fallback only when an explicit Editor grant is removed from a Viewer-public document. |
| [#4 — Public-link access](https://github.com/Chhatarapati-Chandril/collab-docs/issues/4) | With B signed in and no explicit grant, A changes QA document from restricted → public Viewer → public Editor → restricted. Open the shared link as B and repeat metadata refresh + permitted UI actions. Add explicit Viewer while public Editor. | Restricted is denied. Viewer opens but cannot edit; Editor can edit. Explicit Viewer overrides more permissive public Editor; owner retains access. Restricting public link disconnects public-only B; explicit grants remain according to role. | Public means authenticated link access in this app, not anonymous unauthenticated access. If API statuses are observed through ordinary UI traffic, expected allowed requests succeed and forbidden operations return 403 without changing content. |
| [#5 — Refresh/session rotation](https://github.com/Chhatarapati-Chandril/collab-docs/issues/5) | A signs in normally in two independent QA browser profiles; use each, wait for normal access-token refresh, reload, then log out only one profile. | Both sessions remain distinct; refresh succeeds without duplicate-token errors. Logging out ends that session; the other remains usable. | Observe ordinary browser requests/statuses only; do not extract, replay or publish cookies/JWTs. Same-second and competing refresh guarantees require the existing synthetic API/PG regression; not safe to manually replay real tokens on production. |
| [#6 — Concurrent refresh failure](https://github.com/Chhatarapati-Chandril/collab-docs/issues/6) | In isolated QA browser only, let access age, trigger normal page actions that load concurrent requests, test one profile-local offline interruption and restore the network. Sign back in if prompted. | No indefinitely pending UI spinner; session recovery is bounded; requests terminate with either success or clear error/login recovery. | Full failure fan-out proven through mock HTTP transport/unit tests; deliberate auth/DB outage in production is prohibited. If browser interruption doesn't naturally exercise a shared refresh failure, mark that edge CI/staging-only. |
| [#7 — Reconnect credentials](https://github.com/Chhatarapati-Chandril/collab-docs/issues/7) | While B edits a QA document, temporarily disconnect B's browser networking only. Allow access token to age normally (configured around 15 min) while the refresh session is valid, restore network, and wait for reconnect. Observe normal notification delivery when A changes QA sharing. | Socket recovers with valid refreshed authentication, no persistent stale-token retry loop, edits/notifications resume as allowed. Logout or access loss stops reconnect. | Two authorized profiles desirable; no token capture or manual socket probing against production. Preserve evidence of connection state and ordinary event behavior. |
| [#8 — AI streaming auth](https://github.com/Chhatarapati-Chandril/collab-docs/issues/8) | With authorized synthetic document and a permitted provider quota, let access age while refresh remains valid; submit one short harmless prompt via normal AI sidebar/workspace. Also test cancellation if safe. | Stream starts after valid refresh when needed; clear terminal result/error; no duplicate generation or endless spinner. Cancellation stops local stream consumption. | Requires actual AI availability and consent to spend quota. Do not send real document contents to provider, force provider failure or inspect API keys. If true expiry cannot be observed without deliberately forging credentials, leave that edge CI/staging-only. |
| [#11 — Exactly-once access request](https://github.com/Chhatarapati-Chandril/collab-docs/issues/11) | B requests access to fresh restricted QA document; A marks notification read and reloads, then approves once. In a second owner tab, attempt an ordinary competing/repeated action if still displayed. B checks notifications and granted role. Repeat with a distinct QA document for Deny. | Reading does not resolve. One terminal decision; one approved permission and one grant notification. Stale/repeated action is rejected/disabled, no duplicate side effects or later overwrite; denial grants no permission. | Use ordinary duplicate-click/two-tab UI actions only. The exact concurrent API winner/409 and forced transaction rollback are proven by disposable PG tests; never inject a database failure on production. |
| [#13 — Liveness/DB readiness & idle writes](https://github.com/Chhatarapati-Chandril/collab-docs/issues/13) | Perform Tier 1 liveness/readiness smoke. In synthetic document with no edits, observe normal idle behavior. Make one harmless edit, wait normal save interval, refresh and confirm it persists. | Routine liveness remains process-only; reading/watching idle document does not repeatedly change checkpoint; real edit advances checkpoint. | Approved operator may inspect only QA document checkpoint timestamps and Neon compute counters. A 200 probe alone cannot confirm absence of DB access or scale-to-zero. Verify idle metadata/logs and probe configuration; do not introduce repetitive queries that themselves wake compute or fake a DB outage. |

## Tier 3 — Separate candidates

These rows apply **only after the matching candidate has been integrated and deployed**.

| Issue | Safe deployed scenario | Expected observable behavior | Additional evidence or limits |
|---|---|---|---|
| [#10 — Cover asset lifecycle](https://github.com/Chhatarapati-Chandril/collab-docs/issues/10), PR #20 | After the approved additive migration is applied to the intended database, A uploads one tiny synthetic cover to a QA document, assigns it, copies document, removes/replaces original cover with built-in template, and verifies copied document still displays it. Detach the last reference using app controls. Verify custom→custom replacement similarly only if quota allows. | Upload/attach/display succeed with valid assets; shared copy retains image; last-reference detach retires only the trusted synthetic asset. Unauthorized/invalid references are rejected without changing unrelated covers. | Use synthetic asset only. A permitted operator may inspect trusted registry and provider resource scoped to that fixture, including retired/deleted status and retry result. Provider failures, forged refs, concurrent detach, DB rollback and legacy asset preservation are isolation-suite conditions, not production attack probes. Never delete a historical asset based on legacy metadata. Confirm migration and matching writer versions before test. |
| [#9 — Gemini workspace exactly-once editing](https://github.com/Chhatarapati-Chandril/collab-docs/issues/9), PR #22 | A opens only QA AI workspace (no editor tab), uses one synthetic generated response, appends once. Open editor and confirm exactly one appended marker. On a fresh QA document use two editor tabs plus AI workspace; append once and compare converged copies and persisted reopen. Test repeated ordinary click and Viewer downgrade/disconnect using B. | Appended content appears once regardless of editor tab count; repeated click doesn't duplicate it. Editing is blocked when unsynced/offline/viewer. Sidebar replace requires actual selection; workspace replacement is explicitly copy/manual in the editor. Success text distinguishes local application from persisted save. | Requires available AI quota and legitimate test accounts. Do not send private text to provider. Exact duplicate delivery, provider/transaction faults remain isolation-only; verify persisted reopen separately rather than assuming a toast is a save acknowledgement. |

## Testing issue [#12](https://github.com/Chhatarapati-Chandril/collab-docs/issues/12)

This is engineering/CI work, not an authenticated site defect. Record the deployed commit and its GitHub Actions run. Require backend lint/build, unit and real PostgreSQL integration with migrations; frontend lint/build and real component/service tests; no skips or fake-green root script. Also complete Tier 1 on that deployed commit. A CI pipeline is verified by the actual CI results, not by clicking the website, and should not claim to prove production-specific behavior.

## Evidence record (copy per issue)

```text
Issue:
Candidate/deployed backend + frontend commit:
Target environment:
Test time UTC:
Fixture(s) (synthetic):
Scenario(s):
Observed result (PASS deployed / PASS CI-staging only / BLOCKED / FAIL):
Non-sensitive evidence:
Unverified edges or blockers:
Cleanup completed/pending:
Owner's closure decision:
```

**Stop condition:** any lost edit, ineffective permission restriction, unexpected duplicate grant, database mismatch, failed migration or new persistent authentication outage means stop the rollout, preserve evidence, and invoke the separately approved rollback plan. Never treat a partially checked release as verified. Do not close issues solely because their pull requests were merged.
