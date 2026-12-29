# Engineering handbook

A practical starting point for maintaining CollabDocs independently. GitHub is the source for code, reviews, test evidence and issue history; hosting dashboards identify what is running. The branch being read may be a release candidate, so never assume its behavior is already deployed.

## 1. Find the answer in GitHub

| Question | Open this |
| --- | --- |
| What code is on `main`? | [Source](https://github.com/Chhatarapati-Chandril/collab-docs/tree/main) · [Commit history](https://github.com/Chhatarapati-Chandril/collab-docs/commits/main/) |
| What changes are under review? | [Pull requests](https://github.com/Chhatarapati-Chandril/collab-docs/pulls) → select the PR → Files changed, Commits and Checks |
| Did the exact commit build and pass tests? | [Build and test runs](https://github.com/Chhatarapati-Chandril/collab-docs/actions/workflows/ci.yml) → matching branch/commit → workflow graph and Quality gate |
| What are test counts, coverage and failure details? | Open the **Quality gate** summary for consolidated counts, actual/floor coverage, build receipt and report paths → [dashboard guide](ci.md#self-service-engineering-dashboard-free) |
| What's broken, why, and what's left? | [Issues](https://github.com/Chhatarapati-Chandril/collab-docs/issues) → issue description, linked PR, verification evidence |
| Did the latest scheduled/manual health check succeed? | [Production Health Monitor](https://github.com/Chhatarapati-Chandril/collab-docs/actions/workflows/backend-health.yml) → latest run, date and response status |
| What actually got deployed? | [GitHub deployments](https://github.com/Chhatarapati-Chandril/collab-docs/deployments) if recorded; confirm the deployed frontend and backend revisions in the hosting dashboards below |

A PR's green mark means checked code passed its configured tests, not that the site is deployed, working for real users, or free of defects. CI for a candidate can be green while `main` has no CI result; a branch-scoped badge shows only the most recent matching workflow run. The scheduler may run late; a monitor badge is not an uptime measurement.

### Read one Actions run

1. Open the exact PR's **Checks** tab or the matching Actions run. Verify the revision (PR merge revision if the workflow tests the prospective merge), branch and time.
2. The backend/frontend validation jobs lint, build and execute actual tests; PostgreSQL and Chromium jobs reuse the validated backend artifact. Expand the first failing step for the exception, assertion or build output.
3. Check **Quality gate**: every functional job must succeed. On green it also verifies same-run summary identities and backend checksum manifest, and gives consolidated counts, actual coverage vs floors and artifact paths. Dependency advisories are informational; review them independently. Cancelled or skipped jobs do not qualify.
4. Download the artifacts while retained: `backend-unit-reports`, `frontend-reports`, `postgres-reports`, `browser-e2e-report`, `dependency-advisories`, `quality-summary-*` and `validated-backend`. Reports are retained 14 days; the compiled build 7 days. The report guide explains their exact formats, scope and how to reproduce them.
5. Compare raw coverage counters and required test identities with the [checked-in baseline](../scripts/ci/baselines.json). Unit TypeScript, frontend, and compiled PostgreSQL integration measure different scopes; never average their percentages or report an unrelated run's coverage as current.

## 2. Build and test on your computer

Follow the [local development setup](../README.md#local-development) for environment configuration. CI pins Node 24.24.0 and uses Python 3 and Bash; use the same Node version and PostgreSQL 17.12 when reproducing CI. Use fresh synthetic local fixtures and no production secrets.

`package.json` is the dependency and task declaration (similar to a Gradle build file); each `package-lock.json` locks the resolved dependency tree. **Use `npm ci`** for clean reproducible installs, especially in CI. Use `npm install` only for deliberate dependency changes, reviewing and committing the corresponding lockfile. The root install configures Git hooks; the client and server have independent lockfiles and dependencies.

From the root, after [isolated database setup](../server/test/README.md) and exporting the documented local connection settings:

```bash
npm ci
npm ci --prefix server
npm ci --prefix client
npm run lint --prefix server
npm run lint --prefix client
npm run build --prefix server
npm run build --prefix client
npm test --prefix server -- --runInBand
npm test --prefix client -- --watch=false
# Execute the same report/coverage gates used in Actions:
bash scripts/ci/backend-unit.sh
bash scripts/ci/frontend-tests.sh
```

The root `npm test` is a placeholder, not evidence of passed product tests. For database integration and browser runs, follow [CI reproduction](ci.md#reproduce-locally) and [Chromium setup](browser-e2e.md): each needs a disposable loopback PostgreSQL 17 database called `collabdocs_test`. Never use a production connection or tunnel; never run migration tests against existing user data. The official local CI scripts create the same report layout in `ci-artifacts/` and enforce the same manifests and coverage policy.

## 3. Change, review, deploy, verify

| Stage | Done when |
| --- | --- |
| Scope | A GitHub issue identifies expected behavior, reproducible steps and risk. Separate refactors from migrations and unrelated feature changes. |
| Branch | Create a focused branch off the intended base. Add a failing regression where practical; fix it, then run relevant local tests. |
| PR | Open against the intended base, link the issue with `Refs #123`, explain what changed, risks, test evidence and rollback. Do not include secrets or personal data. |
| Quality gate | The exact prospective merge revision passes the full CI gate. Review changed code, generated migrations, test reports and known limitations. Re-run after changes to the candidate or base. |
| Release | Review the schema change/backup and deployment settings, then authorize rollout. Record intended commit and actual deployment IDs for both apps. A merge is not itself release verification. |
| Verify | Follow the [deployed verification checklist](deployed-verification.md) using safe synthetic fixtures; record pass/blocked/fail and CI-only limitations. Stop if a critical check fails. |
| Close | Close the issue only after the applicable deployed behavior and evidence are verified. PR completion alone is not closure. |

`main` branch protection was not enabled when this handbook was prepared. The workflow evaluates the Quality gate but cannot itself prevent direct pushes or merges. To enforce the policy, an owner must configure [GitHub repository rules](https://github.com/Chhatarapati-Chandril/collab-docs/settings/rules) (or branch protection): require pull requests, the **Quality gate** check, and optionally up-to-date branches; restrict bypass and protect workflow changes. Verify the rule with a PR. See [settings details](ci.md#enforce-on-the-default-branch). This document does not change repository settings.

## 4. Verify the running system

| Surface | Link / configuration |
| --- | --- |
| Frontend | [Live demo](https://collab-docss.vercel.app/) · [Vercel dashboard](https://vercel.com/dashboard) → CollabDocs project → Deployments; root `client`, Angular production build, [SPA rewrites](../client/vercel.json) |
| Backend | [Render dashboard](https://dashboard.render.com/) → CollabDocs service → Events, Logs, Metrics; root `server`, Nest production build and start; configured Git branch and auto-deploy mode determine when it rolls out |
| Process liveness | [GET /api/v1/health/live](https://collab-docs-fxgb.onrender.com/api/v1/health/live) checks process only; legacy `/api/v1/health` is the same process-only probe after the health-alias release |
| Database readiness | [GET /api/v1/health/ready](https://collab-docs-fxgb.onrender.com/api/v1/health/ready) checks the database after the health-alias release; use on demand, not as a frequent keepalive |
| API reference | Local [Swagger](http://localhost:3000/api/docs) in normal nonproduction mode |

The current architecture is Angular on Vercel, NestJS REST + Socket.IO on Render, and hosted PostgreSQL via Prisma (see [architecture](../README.md#architecture)). Production uses Google Identity and optional Gemini/Cloudinary integrations. Hosting-provider settings are authoritative: the GitHub workflow builds and tests; it does not deploy, apply production migrations or switch the database. Check deployment status and revision on both dashboards, since Git-based auto-deploy settings may start a rollout independently of GitHub CI. Disable auto-deploy before a planned migration or controlled release if required by the approved runbook.

The scheduled workflow uses process-only monitoring. Consult the actual default-branch [monitor source](https://github.com/Chhatarapati-Chandril/collab-docs/blob/main/.github/workflows/backend-health.yml) for the probe behavior. Do not interpret an HTTP 200 health check or a green monitor as proof of a database copy, permission enforcement, collaborative durability, or every provider's availability. Free hosting can suspend compute or cold-start; frequent readiness checks can wake Neon and prevent scale-to-zero. The legacy `/health` alias now deliberately omits database health, preserving HTTP 200 for an alive process even if a DB is unavailable. Consumers needing a database decision must use `/health/ready` on demand; both GET and HEAD intentionally query PostgreSQL there.

## 5. Diagnose and recover

| Symptom | Start here |
| --- | --- |
| CI fails before tests | Open the first failing step, compare Node and lockfile, reproduce the command locally. Never skip a test/build just to make a check green. |
| Tests pass but coverage gate fails | Compare artifact counters/files and required test identities; inspect changed behavior. Add a meaningful regression or review an intentional scope change with measured evidence. |
| Frontend blank page / asset 404 | Confirm Vercel deployment revision/build log and SPA rewrites; in browser DevTools inspect failure status without copying auth headers or cookies. |
| Backend unreachable | Check Render events/logs for startup/configuration issues and deployed revision. Verify liveness and readiness separately; use only occasional readiness checks. |
| Liveness succeeds, readiness fails | Check PostgreSQL provider status and securely configured `DATABASE_URL` / `DIRECT_URL`, TLS/network reachability and Prisma migration status. Never publish connection strings. |
| Sign-in or sockets fail | Compare frontend API/socket origin, backend CORS/client origin, OAuth web client ID and cookie policy; use synthetic test identities. Do not expose tokens or real document content. |
| Persistence, role or collaboration regression | Stop rollout; record exact deployment/version and minimal synthetic evidence. Reproduce in disposable PostgreSQL/browser suites; follow the deployed gate before closing the issue. |

For a failed deployment, identify the last verified frontend/backend revision, check schema compatibility, and use the provider's rollback/redeploy controls only under an approved release plan. Roll back the affected application versions together when protocol compatibility requires it. Preserve database and logs before any schema or data change; never run `prisma migrate reset` or switch to a stale database to "undo" a production release. A database cutover or destructive migration requires a separately reviewed copy/backup, writer fence, go/no-go and rollback procedure, including reconciliation of new writes. No rollback can be assumed safe just because the preceding application build was green.

Keep provider credentials in hosting secret configuration. Never paste real access/refresh tokens, OAuth secrets, database URLs, private IDs, or document contents into GitHub issues, reports or commits.

## Further reading

- [Architecture, API, local configuration and project layout](../README.md)
- [CI, exact commands, coverage policy and report retention](ci.md)
- [Backend test suites and PostgreSQL fixtures](../server/test/README.md)
- [Real Chromium browser test setup](browser-e2e.md)
- [Deployed verification and issue-closure checklist](deployed-verification.md)
