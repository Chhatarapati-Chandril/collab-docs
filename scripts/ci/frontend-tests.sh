#!/usr/bin/env bash
set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
rm -rf ci-artifacts/frontend
mkdir -p ci-artifacts/frontend
cd client
NG_BUILD_MAX_WORKERS=2 VITEST_MAX_WORKERS=2 npm test -- --watch=false --isolate --runner-config=vitest-ci.config.ts --reporters=json --output-file=../ci-artifacts/frontend/tests.json --reporters=default --coverage --coverage-include='src/app/**/*.ts' --coverage-exclude='**/*.spec.ts' --coverage-reporters=text-summary --coverage-reporters=json-summary --coverage-reporters=lcov
python3 ../scripts/ci/verify-reports.py frontend
