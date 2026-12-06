#!/usr/bin/env bash
# AXIOM v3 gate: the one authority. It builds the client, starts its own server
# on 8011 with a throwaway data directory, and runs the journey against that
# origin. No external PostgreSQL, no worker, no ambient credentials.
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT="$PWD"

unset PYTHONPATH
unset AXIOM_LIVE_MODEL
unset GEMINI_API_KEY
unset AXIOM_E2E_BASE
unset AXIOM_DB
unset AXIOM_WEB_DIST

if command -v pnpm > /dev/null 2>&1; then
  PNPM=pnpm
else
  PNPM="corepack pnpm"
fi

if command -v uv > /dev/null 2>&1; then
  PYTHON="uv run --project api python"
elif [ -x api/.venv/Scripts/python.exe ]; then
  PYTHON="api/.venv/Scripts/python.exe"
elif [ -x api/.venv/bin/python ]; then
  PYTHON="api/.venv/bin/python"
else
  PYTHON=python
fi

echo "== engine (Node, reference kit) =="
node --test web/tests/engine/simulate.test.mjs web/tests/engine/quote-desk.test.mjs

echo "== python (storage, grounding, routes) =="
$PYTHON -m pytest api/tests

echo "== web typecheck =="
$PNPM --filter web typecheck

echo "== web unit =="
$PNPM --filter web test

echo "== web build =="
$PNPM --filter web build

echo "== browser journey and print proof =="
rm -rf "$ROOT/.e2e-data"
if curl -sf --max-time 2 "http://127.0.0.1:8011/api/health" > /dev/null 2>&1; then
  echo "FAIL: something is already serving on 8011; the gate needs a free port" >&2
  exit 1
fi
$PNPM exec playwright test tests/e2e

echo "CI OK"
