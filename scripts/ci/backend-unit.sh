#!/usr/bin/env bash
set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
rm -rf ci-artifacts/backend-unit
mkdir -p ci-artifacts/backend-unit
cd server
npm test -- --runInBand --json --outputFile="$PWD/../ci-artifacts/backend-unit/tests.json" --coverage --coverageDirectory="$PWD/../ci-artifacts/backend-unit/coverage" --coverageReporters=text-summary --coverageReporters=json-summary --coverageReporters=lcov
python3 ../scripts/ci/verify-reports.py backend-unit
