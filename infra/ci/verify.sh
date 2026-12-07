#!/usr/bin/env bash
# AXIOM gate: the one authority. It builds the client, starts its own server on
# 8011 with a throwaway data directory, and runs the journey against that
# origin. No external PostgreSQL, no worker, no ambient credentials.
#
# Every stage is teed into docs/v4/gate-latest.log, and the run ends by writing
# docs/v4/gate-receipt.json: commit, working-input digest, dirty flag, counts,
# browser and build identity, elapsed time and latency (handbook section 2,
# "Release record repair"). The receipt is part of the gate, so a release
# cannot pass without one.
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT="$PWD"
LOG="${AXIOM_GATE_LOG:-$ROOT/docs/v4/gate-latest.log}"
mkdir -p "$(dirname "$LOG")"
: > "$LOG"
START=$(date +%s)

unset PYTHONPATH
unset AXIOM_LIVE_MODEL
unset GEMINI_API_KEY
unset OPENCODE_API_KEY
unset AXIOM_PROVIDER
unset AXIOM_PROVIDER_KEY
unset AXIOM_PROVIDER_BASE_URL
unset AXIOM_PROVIDER_MODEL
unset AXIOM_E2E_BASE
unset AXIOM_DB
unset AXIOM_WEB_DIST

if command -v pnpm > /dev/null 2>&1; then
  PNPM="pnpm"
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

run() {
  local label="$1"
  shift
  echo "== $label ==" | tee -a "$LOG"
  set +e
  "$@" 2>&1 | tee -a "$LOG"
  local status=${PIPESTATUS[0]}
  set -e
  if [ "$status" -ne 0 ]; then
    echo "FAIL: $label exited $status" | tee -a "$LOG" >&2
    exit "$status"
  fi
}

run "engine (Node, reference kit)" node --test web/tests/engine/simulate.test.mjs web/tests/engine/quote-desk.test.mjs
run "python (storage, grounding, routes)" $PYTHON -m pytest api/tests
run "web typecheck" $PNPM --filter web typecheck
run "web unit" $PNPM --filter web test
run "web build" $PNPM --filter web build

echo "== browser journey and print proof ==" | tee -a "$LOG"
rm -rf "$ROOT/.e2e-data"
if curl -sf --max-time 2 "http://127.0.0.1:8011/api/health" > /dev/null 2>&1; then
  echo "FAIL: something is already serving on 8011; the gate needs a free port" | tee -a "$LOG" >&2
  exit 1
fi
run "browser journeys and print proof" $PNPM exec playwright test tests/e2e

ELAPSED=$(( $(date +%s) - START ))
node infra/ci/receipt.mjs --log "$LOG" --elapsed "$ELAPSED" | tee -a "$LOG"
echo "CI OK" | tee -a "$LOG"
