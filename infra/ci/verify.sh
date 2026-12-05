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

  # ANOTHER PYTEST RUN AGAINST THE SAME DATABASE IS NOT A HARMLESS NEIGHBOUR.
  # Two acceptance suites share one PostgreSQL and one notebook corpus; the slower run's
  # journeys then starve on rendering and report a product failure that is really load.
  # This happened on 2026-12-05: a 9-minute acceptance suite overlapped a 3-minute gate
  # and the gate reported `accounting_journey.spec.ts:142` timing out at 45s on
  # `#topic-input` — a spec that passes in 4.3s alone and passed the next gate. The
  # costly part was not the time lost, it was nearly opening a bug hunt into a screen
  # that was fine. So the gate refuses to start while another suite is running, and says
  # which pid to wait for.
  concurrent_suites() {
    if command -v powershell.exe > /dev/null 2>&1; then
      powershell.exe -NoProfile -Command \
        "(Get-CimInstance Win32_Process -Filter \"name='python.exe'\" | Where-Object { \$_.CommandLine -match 'pytest' -and \$_.CommandLine -match 'axiom' } | Measure-Object).Count" \
        2>/dev/null | tr -d '\r\n '
    else
      pgrep -f "pytest.*axiom" 2>/dev/null | wc -l | tr -d ' '
    fi
  }
  others="$(concurrent_suites || echo 0)"
  case "$others" in ''|*[!0-9]*) others=0 ;; esac
  if [ "$others" -gt 0 ]; then
    echo "FAIL: $others pytest process(es) already running against this PostgreSQL." >&2
    echo "      Two suites at once starve the journeys and produce false product failures." >&2
    echo "      Wait for them to finish, then run the gate alone." >&2
    exit 1
  fi

  # The WORKER is a separate process that nothing supervises, and without it a
  # drafted run never leaves the queue: every spec that waits for drafted objects
  # then times out at the same ~44s and the gate reports eight unrelated failures.
  # That happened three times before this check existed, each time costing a full
  # gate run and a false accusation against whatever was last edited. The gate owns
  # the precondition now: if no worker is running it starts one and cleans it up.
  #
  # NOTE for anyone running `pnpm exec playwright test` directly: this precondition is
  # NOT covered there. A bare runner with no worker produces the same eight-failure
  # cascade and it is easy to mistake for a regression — one such loop in this repo's
  # history reported "3 clean, 1 broken" when the fourth run simply had no worker.
  # Either go through this gate, or start a worker first.
  worker_count() {
    if command -v powershell.exe > /dev/null 2>&1; then
      powershell.exe -NoProfile -Command \
        "(Get-CimInstance Win32_Process -Filter \"name='python.exe'\" | Where-Object { \$_.CommandLine -match 'axiom.cli worker' } | Measure-Object).Count" \
        2>/dev/null | tr -d '\r' | head -n1
    else
      pgrep -f "axiom.cli worker" 2>/dev/null | wc -l | tr -d ' '
    fi
  }
  start_worker() {
    if command -v powershell.exe > /dev/null 2>&1; then
      powershell.exe -NoProfile -Command \
        "Start-Process -WindowStyle Hidden -FilePath '$(cygpath -w "$ROOT/$PY" 2>/dev/null || echo "$ROOT/$PY")' -ArgumentList '-m','axiom.cli','worker' -WorkingDirectory '$(cygpath -w "$ROOT/services/api" 2>/dev/null || echo "$ROOT/services/api")'" \
        > /dev/null 2>&1
    else
      ( cd "$ROOT/services/api" && nohup "$ROOT/$PY" -m axiom.cli worker > /dev/null 2>&1 & )
    fi
  }
  stop_worker() {
    if command -v powershell.exe > /dev/null 2>&1; then
      powershell.exe -NoProfile -Command \
        "Get-CimInstance Win32_Process -Filter \"name='python.exe'\" | Where-Object { \$_.CommandLine -match 'axiom.cli worker' } | ForEach-Object { Stop-Process -Id \$_.ProcessId -Force -ErrorAction SilentlyContinue }" \
        > /dev/null 2>&1 || true
    else
      pkill -f "axiom.cli worker" 2>/dev/null || true
    fi
  }

  started_worker=0
  running="$(worker_count || echo 0)"
  case "$running" in
    ''|*[!0-9]*) running=0 ;;
  esac
  if [ "$running" -eq 0 ]; then
    echo "  worker: none running — starting one for the journeys"
    start_worker
    started_worker=1
    trap 'if [ "$started_worker" = "1" ]; then stop_worker; fi' EXIT
    ready=0
    for _ in $(seq 1 40); do
      sleep 0.5
      count="$(worker_count || echo 0)"
      case "$count" in ''|*[!0-9]*) count=0 ;; esac
      if [ "$count" -gt 0 ]; then ready=1; break; fi
    done
    if [ "$ready" -ne 1 ]; then
      echo "FAIL: could not start a worker; the journeys would time out at ~44s" >&2
      exit 1
    fi
    echo "  worker: started"
  else
    # A DUPLICATED WORKER IS NOT A HARMLESS SURPLUS. Two workers race to claim the same queued
    # run; the loser's write arrives on a schedule the journey is not polling for, and the
    # journey times out on a value that was never written. Measured on canvas_projection.spec.ts:86
    # with nothing else changed: one worker 10/10 clean, two workers 7/10. So this is a refused
    # precondition rather than a warning — a gate that runs anyway reports a product failure that
    # is really an extra process. Two processes per worker is normal (launcher -> interpreter).
    if [ "$running" -gt 2 ]; then
      echo "FAIL: $running axiom.cli worker processes are running, which is more than one worker." >&2
      echo "      Two workers race for the same run and make the journeys fail intermittently." >&2
      echo "      Kill them by command line (a launcher's child survives its parent):" >&2
      echo "        powershell -c \"Get-CimInstance Win32_Process -Filter \\\"name='python.exe'\\\" | Where-Object { \\\$_.CommandLine -match 'axiom.cli worker' } | ForEach-Object { Stop-Process -Id \\\$_.ProcessId -Force }\"" >&2
      exit 1
    fi
    echo "  worker: already running"
  fi

  # Not --grep: an untagged suite would report success while running nothing.
  pnpm exec playwright test
fi

echo "CI OK"
