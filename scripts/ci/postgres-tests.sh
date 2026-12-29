#!/usr/bin/env bash
set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
rm -rf ci-artifacts/postgres
mkdir -p ci-artifacts/postgres
cd server
test -f dist/main.js
node --input-type=module <<'JS'
import { Pool } from 'pg';
const value = process.env.TEST_DATABASE_URL;
if (!value || value !== process.env.DATABASE_URL || value !== process.env.DIRECT_URL) throw new Error('Three identical explicit test database URLs required');
const url = new URL(value);
if (url.protocol !== 'postgresql:' || url.hostname !== '127.0.0.1' || url.pathname !== '/collabdocs_test' || url.search || url.hash) throw new Error('Only a disposable loopback collabdocs_test database is permitted');
const pool = new Pool({ connectionString: value });
try {
  const { rows } = await pool.query("SELECT current_database() AS db, current_setting('server_version_num')::int AS version");
  if (rows[0].db !== 'collabdocs_test' || Math.floor(rows[0].version / 10000) !== 17) throw new Error('Expected disposable PostgreSQL 17');
  const tables = await pool.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'");
  for (const {tablename} of tables.rows) {
    const identifier = '"' + tablename.replaceAll('"', '""') + '"';
    const found = await pool.query('SELECT 1 FROM public.' + identifier + ' LIMIT 1');
    if (found.rowCount) throw new Error('Refusing database containing application rows');
  }
} finally {
  await pool.end();
}
JS
./node_modules/.bin/prisma migrate deploy
./node_modules/.bin/prisma migrate status
run_suite() {
  local name="$1"; shift
  node --test --test-concurrency=1 --experimental-test-coverage --test-coverage-include='dist/**/*.js' --test-coverage-include-all --test-reporter=spec --test-reporter-destination=stdout --test-reporter=junit --test-reporter-destination="../ci-artifacts/postgres/$name.xml" --test-reporter=lcov --test-reporter-destination="../ci-artifacts/postgres/$name.lcov" "$@"
}
run_suite integration test/postgres.integration.test.cjs test/migration-fence.integration.test.cjs test/cover-assets.integration.test.cjs
run_suite durability test/durability.integration.test.cjs
python3 ../scripts/ci/verify-reports.py postgres
