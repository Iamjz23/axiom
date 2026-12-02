#!/usr/bin/env bash
# CI gate: types, contract drift, domain + integration tests, one browser smoke.
# The same script runs locally and in CI; both use the pinned PostgreSQL.
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT="$PWD"

# A harness that exports PYTHONPATH (Hermes, some CI wrappers) puts its own
# site-packages ahead of the project venv, whose pyvenv.cfg deliberately sets
# include-system-site-packages=false. A foreign pydantic then shadows the pinned
# one and the suite dies in an unrelated ImportError. Drop it for this gate so
# the result describes the repo, not the caller's shell.
unset PYTHONPATH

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

echo "== browser journeys =="
if [ "${AXIOM_SKIP_E2E:-0}" = "1" ]; then
  echo "skipped (AXIOM_SKIP_E2E=1)"
else
  # The stack must be reachable: the specs drive the built client on one origin.
  # Redirect to a real file: `-o /dev/null` returns curl exit 23 under MSYS, which
  # would report a healthy server as absent.
  if ! curl -sf --max-time 5 "${AXIOM_E2E_BASE:-http://127.0.0.1:8000}/healthz" > /dev/null; then
    echo "FAIL: no server at ${AXIOM_E2E_BASE:-http://127.0.0.1:8000}; start it before the gate" >&2
    exit 1
  fi
  # Not --grep: an untagged suite would report success while running nothing.
  pnpm exec playwright test
fi

echo "CI OK"
