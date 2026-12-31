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
  report-validator checks, 37 required unit tests and coverage. It uploads the
  compiled backend and commit/checksum manifest.
- **Frontend validation:** lockfile install, lint, production build, isolated
  Angular/Vitest tests (see the [required identities](../scripts/ci/baselines.json)) and coverage.
- **PostgreSQL integration:** requires the validated backend, verifies its
  commit and checksums, applies/rechecks checked-in migrations on a disposable
  PostgreSQL 17.12 service, and runs 30 real HTTP/WebSocket/migration-fence tests
  and 8 durability tests. The database is never a production service.
- **Browser end-to-end:** requires the exact validated backend artifact, a
  separate disposable PostgreSQL 17.12 service, an optimized Angular E2E build
  and actual Playwright Chromium. Every [required browser journey](../scripts/ci/browser-report.py) must run and pass;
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

The checked-in [baseline](../scripts/ci/baselines.json) records the measured
reference revision and raw coverage counts, mandatory product test identities,
required source inventory, and explicit stable percentage floors. Every test must pass: missing reports,
empty suites, skipped/todo/cancelled cases, missing named tests, duplicate test
identities, and coverage regression fail validation. New tests are welcome.
The live [Actions quality summary](../.github/workflows) reports the exact product total for each commit; the browser manifest and suite baselines are enforced independently. The Python report validators have 27 additional infrastructure checks, including
stable-floor boundaries, strict report completeness, native branch minima, additive
browser workflows and same-run dashboard provenance. They are not product tests.

Backend product-suite coverage floors were measured after test expansions based on
release `87c9e9bf`, using Node 24.24.0 and real PostgreSQL 17.12. Backend and
maintenance-expanded frontend reports were repeated twice; browser journeys have a required scenario
manifest rather than source coverage. Additional browser journeys run automatically and must pass
once without retries, skips or duplicate identities; ordinary additions do not require a manifest edit.
Only changes to the required core workflow identities need an explicit manifest update. The three unexecuted compiled spec files
are now excluded from the backend production build. Original runtime coverage
was 78.72% integration and 58.72% durability lines after accounting for that
denominator; durability increase reflects artifact hygiene, not new behavior:

| Suite | Tests | Statements | Branches | Functions | Lines |
| --- | ---: | ---: | ---: | ---: | ---: |
| Backend Jest TS unit | 37 | 18.29% | 15.28% | 16.44% | 18.29% |
| Angular Vitest TS | 167 | 78.34% | 72.13% | 75.04% | 79.84% |
| PostgreSQL HTTP/socket/fence compiled JS | 30 | n/a | 65.31%* | 89.02% | 87.88% |
| PostgreSQL durability compiled JS | 8 | n/a | 56.66%* | 61.52% | 60.68% |
| Playwright real Chromium journeys | 29 | n/a | n/a | n/a | n/a |

The authenticated workspace integration retains the independently reviewed foundation, secondary surfaces and drafting desk. The complete local frontend report measured the integrated workspace floors; that hosted gate revalidated all 269 required product test identities. The first integrated hosted run correctly failed when Material’s deferred initial menu focus stole focus from the next dashboard radio control. The scoped menu lifecycle fix prevents a closed panel from receiving focus, adding one required lifecycle unit and strengthening the original Chromium journey without weakening its assertions or any coverage floor. A second hosted run found that a fast rejected permission mutation could re-enable the select before its transparent exiting backdrop detached. The real pointer trace identified the intercepted retry. The scoped SharePanel settlement barrier waits for that exact overlay to disconnect, adds one required unit and strengthens the existing responsive sharing journey. No test retry, deadline or previous floor was relaxed.

The neutral Ink dark-theme follow-up adds the standalone native workspace feature deck, authentic local notebook state and contrast-checked achromatic workspace surfaces. The complete local frontend report covered 2669/3407 statements, 1416/1963 branches, 508/677 functions and 2344/2936 lines. Every minimum measured ratio increased, all 166 previous frontend identities remain mandatory alongside one new component identity, and the added real Chromium keyboard/touch scenario raises the browser inventory to 29 (271 required product identities overall, plus the independent 19 validator tests). The original sign-in and focus, actual share permission retry, and guest wheel/keyboard and local merge scenarios pass in targeted Chromium. Light guest geometry and pixels remain unchanged in actual 1440 and 390 captures. The editor canvas and toolbar are outside this palette change.

The subsequent interaction polish retains all 271 exact scenario identities and all 19 validators. The prior mobile toolbar assertion purposefully changes from the old New/view grouping to title/New and sort/view alignment, while adding an actual first-visible-card position, 44px hit targets, stable ownership-radio geometry, and unclipped unread-badge bounds at 320/390. Existing actual menu, share role settlement, document authorization, profile acknowledgement, and local Yjs tests remain required. Strengthened Chromium checks measure both-theme hover/press contrast without layout shift, the compact contextual card action inside its full target, account menu focus restoration, native feature cards and gradient-stop contrast in both themes, paired invitation and drafting controls, and a consistent profile gutter/single keyboard focus outline. No backend, dependency, editor-canvas or toolbar source changes; the original guest hero and idle notebook remain pixel-identical in actual captures. See [workspace design system](workspace-design.md) and [browser journeys](browser-e2e.md).

The post-migration follow-ups were combined against main `680de9c8` and the exact
coverage counters remeasured twice on disposable PG17.12/Node24.24.0. All 140
previous product test identities and every previous ratio floor are retained or
raised. The sole removed instrumented source, `src/app/core/services/ai-doc-sync.ts`,
was deleted from runtime because broadcasting edit commands to multiple editor tabs
caused duplicate or missing application. Workspace now makes a single Yjs
transaction and uses the existing ACK/replay transport; no references remain.
`socket-factory.ts` is newly included. All other source files remain covered by
the manifest. The subsequent process-health alias change ([#46](https://github.com/Chhatarapati-Chandril/collab-docs/issues/46)) adds four unit cases and a real PostgreSQL transport-observer regression. Two independent complete backend runs on Node 24.24.0 and PostgreSQL 17.12 matched exact counters; preserved all 156 previous product identities and every coverage source and ratio floor, raising backend floors as measured. Frontend and browser inventories remain unchanged.

The modernization integration combines six individually reviewed candidates on main
`4364e606`: server admission, client realtime, workspace UX, mobile sharing,
editor workspace, and native print preview. It retains all candidate test/source
identities and the strongest existing ratio of every metric (including the
native integration covered-count minimum). Browser manifests are the union of
the distinct exact scenario names; the validation fixture derives the required
count from that manifest. Two identical complete combined Angular and backend measurements raise the frontend
floors from actual observations rather than averaging separate branch counters.
Native durability V8 reported 412/735 once versus inherited 413/736 because an
incidental already-evicted cleanup branch disappeared. Rather than lower the
floor, we added explicit repeat-cleanup idempotency and a real PostgreSQL
authorization-outage checkpoint and replay regression. Both final PG runs
reported 422/744 durability branches, 3215/5298 lines and 243/395 functions.
The first remote [combined CI run](https://github.com/Chhatarapati-Chandril/collab-docs/actions/runs/52515575288)
also passed all eight durability cases but reported 421/743 native branches.
All 85 per-file durability coverage rows were identical except
`collab.service.js` branch percentage (67.16% vs 66.67%); line/function
coverage, uncovered ranges and aggregate lines/functions were identical.
Earlier exact local LCOV comparison isolated a variable covered branch at
the already-evicted cleanup return; explicit idempotency and outage tests remain.
The current durability gate requires **both ≥421 covered counters and ≥421/743
(56.66%)**, above the inherited #50 floor 413/736 (56.11%). This calibration
records the worst observed environment, not a skipped test or broad tolerance.
The twelve distinct Chromium cases ran successfully against the combined runtime.

The final modernization follow-ups retain every stage-one identity and layer
notification recovery, touch-first dashboard and editor controls, compact desktop
editor and workspace layout, and responsive login with a local interactive demo.
The intermediate calibrated stage-one run passed all backend and PostgreSQL
tests but failed the older workspace keyboard-focus assertion when that page
was inactive. The final workspace journey preserves the original focus-return
requirement in an explicit active desktop context and uses separately
authenticated touch contexts for stronger touch and mobile assertions; this
supersedes the obsolete intermediate case without skipping a regression.
The stage-two foundation gate required seventeen distinct Chromium scenarios; the guest studio raises this to twenty-four.

These are intentionally honest current baselines, not arbitrary targets and
not total-project coverage. Unit and integration scopes differ, so don't average
them. Integration reports use native Node V8 coverage over all compiled backend
JS (including unloaded files); frontend uses instrumented `src/app/**/*.ts`
excluding test files. Measured ratios remain visible; the fixed gate percentages
are compared exactly as integer basis points, not rounded display percentages.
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
Dropping even one covered counter failed even with a better ratio; 687/1072
also failed under the historical raw-ratio policy. This calibration was not a retry-to-green policy. No
other metric, required test or source inventory changed at that point. After the health alias fix two independent real PG runs produced 701/1084; that gate required both ≥701 covered counters and ≥701/1084 (64.67%). The realtime admission refactor measured 721/1104 in two independent real PostgreSQL runs; the historical floor required ≥721 covered counters and ≥721/1104 (65.31%).

### Stable coverage policy

Use fixed half-percentage-point bands, rounded down from the verified green [main run 52800868228](https://github.com/Chhatarapati-Chandril/collab-docs/actions/runs/52800868228) (`1ccce8596e18fb17acaa153a4f00b6e0bc3c2056`). These are measured starting floors, not target-quality scores. The same-run dashboard displays actual raw counters, fixed floor, and reference raw counters separately.

| Suite | Statements | Lines | Functions | Branches |
| --- | ---: | ---: | ---: | ---: |
| Backend unit | 18% | 18% | 16% | 15% |
| Frontend | 78.5% | 80% | 75% | 72.5% |
| PostgreSQL integration | — | 87.5% | 89% | 65% + 721 covered |
| PostgreSQL durability | — | 60.5% | 61.5% | 56.5% + 421 covered |

Native PostgreSQL runs include compiled backend files they do not execute; a harmless change in another module can change the denominator without changing tested behavior. Stable floors avoid forcing unrelated tests or baseline edits for such tiny changes. Missing/empty reports, missing required tests or sources, duplicate identities, failed/skipped/cancelled/todo tests, invalid counters, and same-run provenance all remain hard failures. Native branch covered-count minima remain independently enforced. No automatic reset to a PR's measured ratios is allowed. Ratchet thresholds only in a separately reviewed change after stable main measurements; changing a mandatory identity or required source needs a reviewed explanation and before/after evidence. Never lower a floor merely to pass a failing build.

### Which checks should I run while developing?

From the repository root, after installing the locked dependencies, use the smallest relevant feedback loop, then let all required GitHub CI jobs run before merging:

- Backend service or HTTP logic: `npm run lint --prefix server`, `npm run build --prefix server`, `bash scripts/ci/backend-unit.sh`. Add a focused Jest test for changed behavior.
- Database, realtime, migrations or persistence: run the backend checks plus `bash scripts/ci/postgres-tests.sh` against a fresh local PostgreSQL 17 `collabdocs_test` database (see the safe setup below). Add a real integration assertion for changed behavior; do not use live data or invent unrelated tests just to increase coverage.
- Angular UI/component change: `npm run lint --prefix client`, `npm run build --prefix client`, `bash scripts/ci/frontend-tests.sh`. For a user journey, also follow the [browser guide](browser-e2e.md).
- CI/reporting changes: `python3 -m unittest discover -s scripts/ci -p '*_test.py'` and confirm a complete hosted run. Ordinary new tests are discovered and measured automatically; update the mandatory manifest only for a deliberately designated or changed required contract.

### Frontend critical-path inventory

The 144 Angular/Vitest cases retain all 128 stage-one identities and add 16 cases across notification reconnect/state recovery, touch and short-window formatting, and safe local login demo/Google sign-in behavior. Existing workspace discovery, sharing, realtime, outline, AI and print snapshot regressions remain mandatory. See [workspace UX research](workspace-ux-research.md), [editor workspace](editor-workspace-ux.md), [realtime admission](realtime-admission.md) and [native print preview](print-preview.md).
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

37 backend JWT, authorization matrix/validation/error redaction, AI prompt,
nightly sweeper, health probe and admission unit cases; 30 genuine HTTP/WebSocket/Prisma/PostgreSQL scenarios (including
refresh/profile, owner-only permissions, notification recipient isolation,
Yjs convergence, deletion persistence, awareness isolation, malformed update
recovery, access revocation, AI SSE, pending admission authorization and migration-fence behavior); eight checkpoint
and durability cases. See [backend test guide](../server/test/README.md). Local
negative controls detected a removed recipient filter, an awareness broadcast
leaking across rooms, and dropped delete-only Yjs persistence updates. Original
runtime files restored. Scheduler registration defect [#33](https://github.com/Chhatarapati-Chandril/collab-docs/issues/33)
now has a real Nest scheduler callback regression: exactly one normal 03:00
(process timezone) job, no job/provider during a fence boot. It deletes expired
sessions and read notifications older than seven days except unresolved
access requests, preserving valid sessions, unread, recent and pending records.

The actual PostgreSQL transport observer failed on the exact prior backend: the first legacy health GET opened one database TCP connection and sent 89 bytes (from zero). The fixed normal and fenced boots send zero new bytes/connections for repeated GET/HEAD liveness; explicit readiness produces real traffic and returns DB down 503 after only the loopback proxy is stopped. This protects Neon against legacy recurring probes, not against real document traffic or deliberate readiness checks.

The realtime admission refactor adds six unit, two real Socket.IO/PostgreSQL cases and one checkpoint durability case. Two complete local PG runs matched exact counters; the admission barrier verifies that no early traffic or invalid ACK escapes while final authorization is pending. See [realtime lifecycle](realtime-admission.md) for the architecture and negative control. Every prior test/source identity and ratio floor remains mandatory.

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

The final guest studio integration adds seven mandatory Angular identities and seven Chromium journeys to the verified stage-two foundation. Its actual merged coverage raises every frontend floor; all prior tests and source identities remain mandatory. See [guest writing studio](login-playground.md).
