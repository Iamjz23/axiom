#!/usr/bin/env bash
# CI gate: types, contract drift, domain + integration tests, one browser smoke.
# The same script runs locally and in CI; both use the pinned PostgreSQL.
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT="$PWD"

echo "== contract generation =="
python3 packages/contracts/generate.py --check

echo "== python types =="
if [ -x services/api/.venv/Scripts/python.exe ]; then
  PY="services/api/.venv/Scripts/python.exe"
else
  PY="services/api/.venv/bin/python"
fi
"$PY" -m compileall -q services/api/axiom

echo "== python unit + acceptance (real PostgreSQL) =="
(cd services/api && "$OLDPWD/$PY" -m pytest -q)

echo "== web typecheck =="
pnpm --filter web typecheck

echo "== web unit =="
pnpm --filter web test

echo "== browser smoke =="
if [ "${AXIOM_SKIP_E2E:-0}" = "1" ]; then
  echo "skipped (AXIOM_SKIP_E2E=1)"
else
  pnpm exec playwright test --grep @smoke
fi

echo "CI OK"
