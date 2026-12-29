# Continuous integration

[Build and test](../.github/workflows/ci.yml) runs for pull requests, pushes
to main, manual dispatches and merge queues. It never deploys or reads production
credentials. The workflow graph represents real dependencies, not artificial
Jenkins-style waiting:

```mermaid
flowchart LR
  Start[Checkout tested revision] --> Backend[Backend validation]
  Start --> Frontend[Frontend validation]
  Start --> Audit[Dependency advisories]
  Backend --> PG[PostgreSQL integration]
  Backend --> Browser[Browser end-to-end]
  Backend --> Gate[Quality gate]
  Frontend --> Gate
  PG --> Gate
  Browser --> Gate
  Audit -. informational .-> Gate
```

- **Backend validation:** lockfile install, Prisma generation, lint, build,
  report-validator checks, 34 required unit tests and coverage. It uploads the
  compiled backend and commit/checksum manifest.
- **Frontend validation:** lockfile install, lint, production build, isolated
  Angular/Vitest tests (91 required) and coverage.
- **PostgreSQL integration:** requires the validated backend, verifies its
  commit and checksums, applies/rechecks checked-in migrations on a disposable
  PostgreSQL 17.12 service, and runs 37 real HTTP/WebSocket/migration-fence/cover migration and lifecycle tests
  and 7 durability tests. The database is never a production service.
- **Browser end-to-end:** requires the exact validated backend artifact, a
  separate disposable PostgreSQL 17.12 service, an optimized Angular E2E build
  and actual Playwright Chromium. All five browser journeys must run and pass;
  see the [browser guide](browser-e2e.md).
- **Dependency advisories:** reports production dependency advisories for both
  lockfiles, independently. Advisory severity is informational, not a
  functional release gate. An unavailable/invalid audit response is visible as a
  failed informational job, not silently interpreted as zero vulnerabilities.
  Review actual exposure separately.
- **Quality gate:** runs after all jobs even when a prerequisite fails or is
  skipped. It fails unless all four functional jobs succeed. The audit outcome
  is shown separately. A superseded run may be cancelled; it is not a pass.

Independent jobs run concurrently and use npm's download cache (not cached
node_modules); setup/build/tests genuinely run. Fast jobs are expected when
cache and runners are warm. No sleeping or duplicate builds simply for an
appearance of sequential stages.

## Test and coverage policy

The checked-in [baseline](../scripts/ci/baselines.json) records the exact
release revision, required product test identities, every measured source
file, and minimum measured ratios. Every test must pass: missing reports,
empty suites, skipped/todo/cancelled cases, missing named tests, duplicate test
identities, and coverage regression fail validation. New tests are welcome.
The 169 unit/component/integration tests and five required real browser
journeys give 174 product tests. The Python report validators have 19 additional
infrastructure checks (eight prior, seven same-run dashboard integrity checks,
and four explicit native branch-floor controls). They are not product tests.

Backend product-suite coverage floors were measured after test expansions based on
release `87c9e9bf`, using Node 24.24.0 and real PostgreSQL 17.12. Backend and
maintenance-expanded frontend reports were repeated twice; browser journeys have an exact scenario
manifest rather than source coverage. The three unexecuted compiled spec files
are now excluded from the backend production build. Original runtime coverage
was 78.72% integration and 58.72% durability lines after accounting for that
denominator; durability increase reflects artifact hygiene, not new behavior:

| Suite | Tests | Statements | Branches | Functions | Lines |
| --- | ---: | ---: | ---: | ---: | ---: |
| Backend Jest TS unit | 34 | 16.05% | 13.13% | 15.42% | 16.08% |
| Angular Vitest TS | 91 | 63.63% | 59.75% | 54.58% | 64.15% |
| PostgreSQL HTTP/socket/fence/cover compiled JS | 37 | n/a | 66.87%* | 91.32% | 90.21% |
| PostgreSQL durability compiled JS | 7 | n/a | 54.90% | 63.59% | 62.49% |
| Playwright real Chromium journeys | 5 | n/a | n/a | n/a | n/a |

The post-migration follow-ups were combined against main `680de9c8` and the exact
coverage counters remeasured twice on disposable PG17.12/Node24.24.0. All 140
previous product test identities and every previous ratio floor are retained or
raised. The sole removed instrumented source, `src/app/core/services/ai-doc-sync.ts`,
was deleted from runtime because broadcasting edit commands to multiple editor tabs
caused duplicate or missing application. Workspace now makes a single Yjs
transaction and uses the existing ACK/replay transport; no references remain.
`socket-factory.ts` is newly included. All other source files remain covered by
the manifest. The subsequent process-health alias change ([#46](https://github.com/Chhatarapati-Chandril/collab-docs/issues/46)) adds four unit cases and a real PostgreSQL transport-observer regression. Two independent complete backend runs on Node 24.24.0 and PostgreSQL 17.12 matched exact counters; preserved all 156 previous product identities and every coverage source and ratio floor, raising backend floors as measured. Frontend and browser inventories remain unchanged.

The separate cover registry candidate on main `4364e60` retains all 161 prior product tests and adds three provider-boundary unit tests, nine real PostgreSQL cover tests (including actual four-to-five Prisma migration under equivalent production owner/runtime RLS and elevated-role atomic rollback), and a durable provider retry regression. Two complete comparable final backend runs report consistent floors; the expanded application source coverage remains included, and all previous ratios and required source/test identities are preserved or raised. The frontend/Chromium inventories and report validators are unchanged. The [cover rollout gate](cover-registry-rollout.md) applies only after a fresh verified backup and separate deployment approval.

These are intentionally honest current baselines, not arbitrary targets and
not total-project coverage. Unit and integration scopes differ, so don't average
them. Integration reports use native Node V8 coverage over all compiled backend
JS (including unloaded files); frontend uses instrumented `src/app/**/*.ts`
excluding test files. The baseline's raw ratios are compared without rounding.
**Native integration branch floor (*)**: actual Node 24.24.0 / PostgreSQL 17.12
reports for unchanged backend code were 687/1070 in [#36 CI](https://github.com/Chhatarapati-Chandril/collab-docs/actions/runs/52467272201)
and 687/1071 in the first [#40 docs-only CI attempt](https://github.com/Chhatarapati-Chandril/collab-docs/actions/runs/52469045393/attempts/1).
Every integration and durability test passed (26 + 6); logs differed only in
`my-logger.service.js` branch percentage (65.91% vs 64.44%), with unchanged line
and function reports, uncovered line ranges, and 687 total hit branches.
A single [rerun of #40](https://github.com/Chhatarapati-Chandril/collab-docs/actions/runs/52469045393/attempts/2)
on the same revision returned 687/1070. The native integration branch baseline
previously required **both ≥687 covered counters and ≥687/1071 (64.15%)**,
the worst genuine measured ratio, still above the earlier 576/933 ratio.
Dropping even one covered counter fails even with a better ratio; 687/1072
also fails. This is not a general tolerance or a retry-to-green policy. No
other metric, required test or source inventory changed at that point. After the health alias fix two independent real PG runs produced 701/1084; that gate required both ≥701 covered counters and ≥701/1084 (64.67%). The cover candidate repeated 769/1150 (66.87%); the new measured floor requires both ≥769 covered counters and ≥769/1150, retaining the prior nonregressing ratio and hit-count floors.

Add coverage and raise the baseline when coverage improves; a source/test
rename or deliberate scope change requires explicit reviewed baseline changes
with measured before/after evidence. Never lower the baseline merely to pass a
failing build.

### Frontend critical-path inventory

The 91 Angular/Vitest cases include all 79 prior tests plus 12 cross-tab AI, handshake, dashboard/notification failure and validation-message regressions.
TestBed uses actual Angular services, HTTP interceptors, signal-backed components,
templates, and Yjs documents; only transport/external I/O or dialog boundaries
are controlled. No real Google verification, Gemini request, or production data
is used.

- Route guards wait for bootstrap; anonymous/authenticated routes take the
  correct paths. HTTP tests check original body/method/URL, token rotation,
  late concurrent 401, no recursion, authorization and server/network errors.
- Dashboard filters, sort, navigation, list preference and empty states;
  creation failures, rename rollback, confirmed/cancelled deletion; failed list loads
  render explicit retry states rather than misleading empty lists, retaining prior data.
- Sharing form validity, non-owner disabled role controls, invite payload,
  permission rollback, link access transitions and confirmed revoke.
- Access request approval/denial, resolved notifications, unread count,
  subscription cleanup, forbidden editor access request and retry, and
  not-found state.
- Global profile edit validation, successful update/profile refetch, and
  failure retaining original identity.
- Yjs initial handshake, remote updates without echo, idempotent replay after
  lost acknowledgement, viewer transmission denial, and terminal deletion.
- AI auth/retry, streaming chunk boundaries (including split UTF-8), quota
  errors, sanitized rich text and dangerous HTML/URL removal. Workspace appends one
  formatted Yjs transaction, requires the current authorized synchronized session,
  and never advertises persistence without evidence.
- Explicit maintenance state and bounded process-only polling, initial auth
  hold and opaque preflight failure recovery, actual modal retaining route and
  Yjs revisions, API/AI blocking, deferred Google SDK single-flight and retry.
  Real Chromium adds a normal→fenced→normal boot journey with active editor
  and fresh visitor, automatic recovery and actual login UI restored.

Isolated negative controls proved sensitivity: temporarily invert the auth
guard (two tests fail), remove the remote-origin Yjs echo guard (one fails),
and set successful public access to null (rendered access description fails).
The exact runtime files were restored before the passing suite and none of
the mutations are committed. Actual failed-load/error rendering defects
reproduced in these fixtures are tracked in [#32](https://github.com/Chhatarapati-Chandril/collab-docs/issues/32),
now addressed by explicit failure and retry regressions. The required browser job
now tests real editing/persistence, two-user live collaboration and workspace
append with zero or two editors using synthetic Gemini only. Full rich-text
selection/formatting, real identity/provider calls and external cover asset
handling remain separate checks; no claim of complete coverage.

### Backend critical-path inventory

34 backend JWT, authorization matrix/validation/error redaction, AI prompt,
nightly sweeper, health probe and cover provider-boundary unit cases; 37 genuine HTTP/WebSocket/Prisma/PostgreSQL scenarios (including
refresh/profile, owner-only permissions, notification recipient isolation,
Yjs convergence, deletion persistence, awareness isolation, malformed update
recovery, access revocation, AI SSE, migration-fence behavior and restricted-role cover registry migration/lifecycle); seven checkpoint, durability and cover retirement recovery cases. See [backend test guide](../server/test/README.md). Local
negative controls detected a removed recipient filter, an awareness broadcast
leaking across rooms, and dropped delete-only Yjs persistence updates. Original
runtime files restored. Scheduler registration defect [#33](https://github.com/Chhatarapati-Chandril/collab-docs/issues/33)
now has a real Nest scheduler callback regression: exactly one normal 03:00
(process timezone) database-retention job and the separate named cover-retirement retry, no job/provider during a fence boot. It deletes expired
sessions and read notifications older than seven days except unresolved
access requests, preserving valid sessions, unread, recent and pending records.

The actual PostgreSQL transport observer failed on the exact prior backend: the first legacy health GET opened one database TCP connection and sent 89 bytes (from zero). The fixed normal and fenced boots send zero new bytes/connections for repeated GET/HEAD liveness; explicit readiness produces real traffic and returns DB down 503 after only the loopback proxy is stopped. This protects Neon against legacy recurring probes, not against real document traffic or deliberate readiness checks.

## Reproduce locally

Use Node 24.24.0, npm bundled with it, Python 3, Bash, and a freshly created local
PostgreSQL 17 instance (17.12 matches CI). The URLs below are synthetic. See
[database setup](../server/test/README.md); do not use any shared/production DB.

From the root:

```sh
export DATABASE_URL=postgresql://test:test@127.0.0.1:5432/collabdocs_test
export DIRECT_URL="$DATABASE_URL"
export TEST_DATABASE_URL="$DATABASE_URL"
(cd server && npm ci --no-audit --no-fund && ./node_modules/.bin/prisma generate)
npm ci --prefix client --no-audit --no-fund
npm run lint --prefix server
npm run build --prefix server
python3 -m unittest discover -s scripts/ci -p '*_test.py'
bash scripts/ci/backend-unit.sh
npm run lint --prefix client
npm run build --prefix client
bash scripts/ci/frontend-tests.sh
# Start the fresh local database before this step.
bash scripts/ci/postgres-tests.sh
python3 scripts/ci/dependency-report.py
```

PostgreSQL runner rejects anything except an explicit loopback database named
`collabdocs_test`, nonmatching URLs, a non-17 server, or nonempty application
tables. Use a fresh disposable database per run. Do not point these commands
at a local tunnel to a real database. Reproduce the Chromium scenarios in a
separate fresh database using the [browser guide](browser-e2e.md).

## Self-service engineering dashboard (free)

Open a pull request → **Checks** → **Quality gate**, or Actions → **Build and
test** → the relevant run → **Summary**. The final job summary shows stage
status, every product suite's actual passed and required count, coverage raw
ratios and percentages against measured floors, tested commit, and validated
backend SHA-256 manifest identity. A summary appears on each functional job too.
On failed/skipped upstream stages the gate remains red and displays the stage
status rather than claiming an aggregate pass. On the green path it downloads
four small named summaries from the same run, validates commit/run and suite
identities and the exact backend manifest again; missing/mismatched reports
fail the gate. There is no coverage-service account or paid subscription.

For detail, open the run's **Artifacts** panel and extract the relevant ZIP:

| Artifact | Open locally after extraction |
| --- | --- |
| `backend-unit-reports` | `coverage/lcov-report/index.html` (Jest Istanbul interactive HTML); `coverage/lcov.info`; `tests.json` |
| `frontend-reports` | `coverage/lcov-report/index.html` (Vitest V8 HTML); `coverage/lcov.info`; `tests.json` |
| `postgres-reports` | `integration.lcov`, `durability.lcov` (native V8 compiled-JS LCOV, use an LCOV viewer); corresponding JUnit `.xml` files |
| `browser-e2e-report` | `results.json` (real browser journeys; no coverage; no credentials/traces/screenshots) |
| `validated-backend` | `commit.txt`, `SHA256SUMS`, `dist/` (the tested build, retained seven days) |
| `quality-summary-*` | `summary.json` (validated same-run data for dashboard, retained 14 days) |
| `dependency-advisories` | `summary.md`, `server.json`, `client.json` (informational) |

Coverage providers remain free: Jest uses Istanbul, Vitest uses its existing
V8 coverage reporter, and PostgreSQL suites use Node's native V8 compiled-JS
LCOV. No synthetic aggregate coverage percentage: scope differs between
unit, component, backend integration and browser journeys. The HTML files give
line-level detail for Jest/Vitest; the native PostgreSQL reports are LCOV with
compiled JS paths, rather than pretending to be TypeScript coverage.

For release and deployed-version visibility, follow the tested commit and
release PR links in the summary. Check the deployed revision in Render and
Vercel deployment history separately. The
[Production Health Monitor](../.github/workflows/backend-health.yml) is a
process-liveness-only probe; it does not certify database readiness or deployed
functionality. Follow the [deployed verification guide](deployed-verification.md)
before declaring a release or issue fixed on the live site. These CI jobs do not
deploy.

## Diagnose a failure

Open the failing job and its first failing step in Actions. Download reports
from that run's Artifacts panel (14 days): backend-unit and frontend JSON test
results, Istanbul/V8 coverage summaries and LCOV; postgres JUnit XML and
native LCOV for each suite; browser JSON exact journey report (no sensitive
traces/screenshots/storage state); dependency audit JSON/stderr/summary. Build artifact
is retained for 7 days. Missing report uploads can occur if install/build fails;
that job is still red. The gate's summary identifies the stage that prevented
a pass. For coverage regression, inspect the raw coverage artifact and compare
changed source with the baseline. Do not bypass a failing gate.

## Enforce on the default branch

In GitHub Settings → Rules → Rulesets (or Settings → Branches), target the
default branch `main`, require pull requests, require status checks to pass,
and select the actual GitHub Actions check **Quality gate**. Optionally require
branches to be up to date or use merge queue. Restrict direct pushes and don't
allow administrator bypass if the desired policy is strict for everyone. These
are repository settings, not enforced by this workflow itself. The hardening
PR does not modify branch protection. Test the rule on a PR before relying on it;
require workflow-file review to prevent changing the gate itself.
