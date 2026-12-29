#!/usr/bin/env bash
# Disposable CI-only Compose verification. Never use a production database.
set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
[[ "${GITHUB_ACTIONS:-}" == true ]] || { echo "This destructive fixture smoke is CI-only."; exit 1; }
git diff --quiet -- server/src/app.service.ts client/src/app/pages/login/login.html
export COMPOSE_PROJECT_NAME="collabdocs-smoke-${GITHUB_RUN_ID:-$$}"
# Deliberately test that stale/production-shaped env cannot override local URLs.
export DATABASE_URL="postgresql://trap:trap@unreachable.example.invalid:5432/not_local"
export DIRECT_URL="$DATABASE_URL"
unset DOCKER_GOOGLE_CLIENT_ID DOCKER_GEMINI_API_KEY DOCKER_CLOUDINARY_CLOUD_NAME \
    DOCKER_CLOUDINARY_API_KEY DOCKER_CLOUDINARY_API_SECRET
export DOCKER_POSTGRES_PORT=5432
test ! -e server/.env || { echo "Refusing to overwrite an existing server/.env"; exit 1; }
test ! -e .env || { echo "Refusing an existing root .env"; exit 1; }

cleanup() {
    rc=$?
    if (( rc != 0 )); then
        docker compose ps -a || true
        docker compose logs --no-color --tail=80 || true
    fi
    git restore -- server/src/app.service.ts client/src/app/pages/login/login.html
    rm -f server/.env
    docker compose down -v --remove-orphans || true
    exit "$rc"
}
trap cleanup EXIT
cat > server/.env <<'POISON'
DATABASE_URL=postgresql://trap:trap@unreachable.example.invalid:5432/not_local
DIRECT_URL=postgresql://trap:trap@unreachable.example.invalid:5432/not_local
GOOGLE_CLIENT_ID=do-not-copy-this
GEMINI_API_KEY=do-not-copy-this
CLOUDINARY_API_SECRET=do-not-copy-this
POISON

docker compose version
# Both base image manifests must offer native Linux ARM64 and AMD64.
for image in node:24.24.0-bookworm-slim postgres:17.12; do
    docker buildx imagetools inspect --raw "$image" | jq -e '[.manifests[].platform | select(.os=="linux") | .architecture] | (index("amd64") != null and index("arm64") != null)' >/dev/null
done
echo "Base images support Linux AMD64 and ARM64"
docker compose config --quiet
docker compose --env-file .env.docker.example config --quiet

# First prove the lower-memory native-app workflow starts only PostgreSQL,
# with a working host-loopback client connection.
docker compose up -d --wait postgres
test "$(docker compose ps --services --status running)" = postgres
local_db="postgresql://collabdocs_dev:local-only-password@127.0.0.1:5432/collabdocs_dev"
query_host() {
    docker run --rm --network host postgres:17.12 \
        psql -X -v ON_ERROR_STOP=1 "$local_db" -Atqc "$1"
}
test "$(query_host 'SELECT current_database()')" = collabdocs_dev
echo "Database-only startup and host-loopback PostgreSQL query passed"

# Real builds, initialization and dependency order, with no host node_modules.
docker compose up -d --build
wait_for() {
    local url="$1" needle="$2"
    for _ in $(seq 1 90); do
        if curl -fsS --max-time 3 "$url" 2>/dev/null | grep -Fq "$needle"; then return 0; fi
        sleep 2
    done
    echo "Timed out waiting for $url ($needle)" >&2
    return 1
}
wait_for http://localhost:3000/api/v1/health/live '"status":"ok"'
wait_for http://localhost:4200/ '<app-root'
wait_for http://localhost:4200/api/v1/health/live '"status":"ok"'
# Deliberately exercise database-aware readiness once.
curl -fsS http://localhost:3000/api/v1/health/ready | grep -Fq '"database":{"status":"ok"'
test "$(docker inspect -f '{{.State.Status}}/{{.State.ExitCode}}' "$(docker compose ps -a -q migrate)")" = exited/0

# Both image and running environment are isolated from the poisoned host .env.
docker compose exec -T backend node -e '
 const a=require("node:assert/strict"),fs=require("node:fs");
 const url="postgresql://collabdocs_dev:local-only-password@postgres:5432/collabdocs_dev";
 a.equal(process.env.DATABASE_URL,url);a.equal(process.env.DIRECT_URL,url);
 a.equal(process.env.GEMINI_API_KEY,"");a.equal(process.env.CLOUDINARY_API_SECRET,"");
 a.equal(process.env.GOOGLE_CLIENT_ID,"disabled-local-no-signin");
 a.equal(process.env.COLLABDOCS_MIGRATION_FENCE,"false");a.equal(fs.existsSync("/app/.env"),false);
'
docker compose exec -T frontend node -e '
 const a=require("node:assert/strict"),fs=require("node:fs");
 a.equal(process.env.DOCKER_GOOGLE_CLIENT_ID,"");
 a.equal(process.env.GEMINI_API_KEY,undefined);a.equal(process.env.DATABASE_URL,undefined);
 a.equal(fs.existsSync("/app/.env"),false);
'
docker compose exec -T backend ./node_modules/.bin/prisma migrate status
migrations=$(find server/prisma/migrations -mindepth 1 -maxdepth 1 -type d | wc -l | tr -d ' ')
test "$(query_host 'SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL')" = "$migrations"

# No account sign-in; real browser verifies the Docker Angular build, same-origin
# API proxy and intentional no-OAuth state (rather than a mocked application).
node scripts/docker-smoke-browser.cjs
old_boot=$(curl -fsS -D - -o /dev/null http://localhost:3000/api/v1/health/live | tr -d '\r' | awk 'tolower($1) == "x-collabdocs-boot-id:" {print $2}')
test -n "$old_boot"
echo "Full stack, local-only env and migrations passed"

# Confirm real dev reload on both source-directory mounts. Edits only touch
# this disposable CI checkout and are restored by the trap.
python3 - <<'PY'
from pathlib import Path
p=Path('server/src/app.service.ts')
s=p.read_text(); assert "name: 'CollabDocs API'" in s
p.write_text(s.replace("name: 'CollabDocs API'", "name: 'CollabDocs API Docker smoke reload'"))
p=Path('client/src/app/pages/login/login.html')
s=p.read_text(); assert 'Write together, in real time.' in s
p.write_text(s.replace('Write together, in real time.', 'Write together, in real time. Docker smoke reload'))
PY
wait_for http://localhost:3000/ 'CollabDocs API Docker smoke reload'
new_boot=$(curl -fsS -D - -o /dev/null http://localhost:3000/api/v1/health/live | tr -d '\r' | awk 'tolower($1) == "x-collabdocs-boot-id:" {print $2}')
test -n "$new_boot"
test "$new_boot" != "$old_boot"
backend_logs=$(docker compose logs --no-color backend)
grep -Fq 'Collaboration drain complete' <<< "$backend_logs"
grep -Fq 'Database disconnected' <<< "$backend_logs"
echo 'Nest watch successfully drained and replaced the actual process'
DOCKER_SMOKE_HEADING='Write together, in real time. Docker smoke reload' node scripts/docker-smoke-browser.cjs
git restore -- server/src/app.service.ts client/src/app/pages/login/login.html
echo 'Angular source reload passed'

# Named volume retains actual PostgreSQL contents even after compose down;
# start only postgres again, then prove checked-in migrations are idempotent.
query_host 'CREATE TABLE docker_smoke_marker (value text NOT NULL); INSERT INTO docker_smoke_marker VALUES ('"'"'persisted'"'"');'
docker compose down
docker compose up -d --wait postgres
test "$(docker compose ps --services --status running)" = postgres
test "$(query_host 'SELECT value FROM docker_smoke_marker')" = persisted
docker compose run --rm --no-deps migrate
test "$(query_host 'SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL')" = "$migrations"
query_host 'DROP TABLE docker_smoke_marker'
echo 'Docker smoke passed: db-only, full stack, migration, proxy/browser, hot reload and volume retention.'
