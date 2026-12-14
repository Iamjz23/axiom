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
#
# The result is evidence, not inference: the receipt gets the gate's own exit
# code through the EXIT trap, so a stage that aborts still produces a FAILED
# record at docs/v4/gate-receipt.json.failed.json and never a publishable one.
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT="$PWD"
LOG="${AXIOM_GATE_LOG:-$ROOT/docs/v4/gate-latest.log}"
RECEIPT="$ROOT/docs/v4/gate-receipt.json"
mkdir -p "$(dirname "$LOG")"

# Never let a previous run's receipt speak for this one. A stale "CI OK" left on
# disk is exactly the failure the receipt exists to prevent.
rm -f "$RECEIPT" "$RECEIPT.failed.json" "$RECEIPT.tmp" "$RECEIPT.failed.json.tmp"
: > "$LOG"
START=$(date +%s)

# Record which credentials were present, then clear them, so the receipt can
# say the gate ran without a hosted key instead of merely implying it.
CREDENTIALS=""
for name in AXIOM_LIVE_MODEL OPENCODE_API_KEY GEMINI_API_KEY AXIOM_PROVIDER \
            AXIOM_PROVIDER_KEY AXIOM_PROVIDER_BASE_URL AXIOM_PROVIDER_MODEL; do
  if printenv "$name" > /dev/null 2>&1; then CREDENTIALS="${CREDENTIALS:+$CREDENTIALS,}$name"; fi
  unset "$name" || true
done
unset PYTHONPATH AXIOM_E2E_BASE AXIOM_DB AXIOM_WEB_DIST

GATE_STATUS=0
finish() {
  local status=$?
  local elapsed=$(( $(date +%s) - START ))
  node infra/ci/receipt.mjs --log "$LOG" --elapsed "$elapsed" --exit "$status" \
    --credentials-present "$CREDENTIALS" | tee -a "$LOG" || GATE_STATUS=$?
  exit "$GATE_STATUS"
}
trap finish EXIT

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

run "receipt self-test" node --test infra/ci/receipt.test.mjs
run "pack fixture check" node --test infra/ci/packs.test.mjs
run "pack fixtures" node infra/ci/packs.mjs --check
run "mutation harness self-test" node --test infra/ci/mutants.test.mjs
run "engine (Node, reference kit)" node --test web/tests/engine/simulate.test.mjs web/tests/engine/quote-desk.test.mjs web/tests/engine/routed.test.mjs
# The Python replay tests execute web/replay-dist; build it from this tree first,
# or they verify against whatever an earlier run left behind.
run "replay artifact" $PNPM --filter web build:replay
run "python (storage, grounding, routes)" $PYTHON -m pytest api/tests
run "restore drill (v1/v13 -> current, backup -> restore)" $PYTHON scripts/restore_drill.py
run "web typecheck" $PNPM --filter web typecheck
run "web unit" $PNPM --filter web test
run "web build" $PNPM --filter web build
run "replay contract" node --test infra/replay/replay.test.mjs

echo "== browser journey and print proof ==" | tee -a "$LOG"
rm -rf "$ROOT/.e2e-data"
if curl -sf --max-time 2 "http://127.0.0.1:8011/api/health" > /dev/null 2>&1; then
  echo "FAIL: something is already serving on 8011; the gate needs a free port" | tee -a "$LOG" >&2
  exit 1
fi
run "browser journeys and print proof" $PNPM exec playwright test tests/e2e

exit 0
