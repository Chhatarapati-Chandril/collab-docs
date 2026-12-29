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
  Backend --> Gate[Quality gate]
  Frontend --> Gate
  PG --> Gate
  Audit -. informational .-> Gate
```

- **Backend validation:** lockfile install, Prisma generation, lint, build,
  report-validator checks, 8 existing unit tests and coverage. It uploads the
  compiled backend and commit/checksum manifest.
- **Frontend validation:** lockfile install, lint, production build, isolated
  Angular/Vitest tests (18 existing) and coverage.
- **PostgreSQL integration:** requires the validated backend, verifies its
  commit and checksums, applies/rechecks checked-in migrations on a disposable
  PostgreSQL 17.12 service, and runs 13 real HTTP/WebSocket/migration-fence tests
  and 6 durability tests. The database is never a production service.
- **Dependency advisories:** reports production dependency advisories for both
  lockfiles, independently. Advisory severity is informational, not a
  functional release gate. An unavailable/invalid audit response is visible as a
  failed informational job, not silently interpreted as zero vulnerabilities.
  Review actual exposure separately.
- **Quality gate:** runs after all jobs even when a prerequisite fails or is
  skipped. It fails unless all three functional jobs succeed. The audit outcome
  is shown separately. A superseded run may be cancelled; it is not a pass.

Independent jobs run concurrently and use npm's download cache (not cached
node_modules); setup/build/tests genuinely run. Fast jobs are expected when
cache and runners are warm. No sleeping or duplicate builds simply for an
appearance of sequential stages.

## Test and coverage policy

The checked-in [baseline](../scripts/ci/baselines.json) records the exact
release revision, 45 required product test identities, every measured source
file, and minimum measured ratios. Every test must pass: missing reports,
empty suites, skipped/todo/cancelled cases, missing named tests, duplicate test
identities, and coverage regression fail validation. New tests are welcome.
There are also five Python checks of the report validator itself.

Measured on release `8557b96d`, with Node 24.24.0 and real PostgreSQL 17.12;
frontend and both integration measurements were repeated with identical
coverage, backend-unit measured once:

| Suite | Tests | Statements | Branches | Functions | Lines |
| --- | ---: | ---: | ---: | ---: | ---: |
| Backend Jest TS unit | 8 | 2.71% | 2.24% | 4.69% | 2.53% |
| Angular Vitest TS | 18 | 23.60% | 27.06% | 17.73% | 23.42% |
| PostgreSQL HTTP/socket/fence compiled JS | 13 | n/a | 61.74% | 80.62% | 77.40% |
| PostgreSQL durability compiled JS | 6 | n/a | 53.29% | 60.32% | 57.73% |

These are intentionally honest current baselines, not arbitrary targets and
not total-project coverage. Unit and integration scopes differ, so don't average
them. Integration reports use native Node V8 coverage over all compiled backend
JS (including unloaded files); frontend uses instrumented `src/app/**/*.ts`
excluding test files. The baseline's raw ratios are compared without rounding.
Add coverage and raise the baseline when coverage improves; a source/test
rename or deliberate scope change requires explicit reviewed baseline changes
with measured before/after evidence. Never lower the baseline merely to pass a
failing build.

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
at a local tunnel to a real database.

## Diagnose a failure

Open the failing job and its first failing step in Actions. Download reports
from that run's Artifacts panel (14 days): backend-unit and frontend JSON test
results, Istanbul/V8 coverage summaries and LCOV; postgres JUnit XML and
native LCOV for each suite; dependency audit JSON/stderr/summary. Build artifact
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
