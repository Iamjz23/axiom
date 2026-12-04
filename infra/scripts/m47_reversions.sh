#!/usr/bin/env bash
# Proof by reversion for M4.7.
#
# A test that passes in both states is not a test. For each VERIFY clause this
# script breaks the ONE mechanism the clause names, runs the test that is supposed
# to catch it, records the real failure message, and restores the file from git.
#
# Nothing here is committed: every edit is reverted before the next case, and the
# final `git diff --stat` shows the tree is back to where it started.
set -uo pipefail
# This script lives at <repo>/infra/scripts/, so the repo root is two levels up.
cd "$(dirname "$0")/../.." || exit 1
test -f services/api/axiom/research/discover.py || {
  echo "FATAL: not at the repository root ($PWD)" >&2; exit 1; }

DISC=services/api/axiom/research/discover.py
PYTEST="env -u PYTHONPATH uv run --project services/api python -m pytest"
OUT="${OUT:-$LOCALAPPDATA/Temp/m47probe/reversions.txt}"
mkdir -p "$(dirname "$OUT")"
: > "$OUT"

restore() { cp "$BACKUP" "$DISC"; }
trap restore EXIT

# discover.py is a NEW file (untracked), so `git checkout` cannot restore it —
# the pristine bytes are held in a copy and every case is rolled back from there.
BACKUP="$(dirname "$OUT")/discover.pristine.py"
cp "$DISC" "$BACKUP"

run_case() {
  local title="$1" test="$2"
  echo "================ $title ================" | tee -a "$OUT"
  echo "-- test: $test" | tee -a "$OUT"
  $PYTEST "services/api/tests/acceptance/test_m4_7.py::$test" 2>&1 \
    | grep -E "^E  |^FAILED|passed|failed" | head -14 | tee -a "$OUT"
  restore
  echo | tee -a "$OUT"
}

# ---------------------------------------------------------------------------
# 1. "Local-only mode makes zero outbound requests."
#    Remove the guard that refuses an outbound transport in local-only mode.
# ---------------------------------------------------------------------------
python - "$DISC" <<'PY'
import sys, pathlib
p = pathlib.Path(sys.argv[1])
s = p.read_text(encoding="utf-8")
old = "        if resolved_transport.outbound and not resolved_policy.network:"
new = "        if False:  # REVERSION: the local-only guard removed"
assert s.count(old) == 1, s.count(old)
p.write_text(s.replace(old, new), encoding="utf-8")
PY
run_case "REVERSION 1 — local-only guard removed" \
  "test_local_only_mode_performs_zero_outbound_requests"

# ---------------------------------------------------------------------------
# 2. "Private destination ... never becomes a supported claim."
#    Accept every address, which is what a filter that trusts is_private alone
#    effectively does for the octal/decimal spellings.
# ---------------------------------------------------------------------------
python - "$DISC" <<'PY'
import sys, pathlib
p = pathlib.Path(sys.argv[1])
s = p.read_text(encoding="utf-8")
old = "    if getattr(address, \"is_loopback\", False):"
new = "    if False:  # REVERSION: loopback check disabled"
assert s.count(old) == 1
s = s.replace(old, new)
old2 = "    if getattr(address, \"is_private\", False) or not address.is_global:"
new2 = "    if False:  # REVERSION: private/global check disabled"
assert s.count(old2) == 1
s = s.replace(old2, new2)
old3 = "    if getattr(address, \"is_link_local\", False):"
new3 = "    if False:  # REVERSION: link-local check disabled"
s = s.replace(old3, new3)
p.write_text(s, encoding="utf-8")
PY
run_case "REVERSION 2 — address class checks disabled (SSRF)" \
  "test_a_private_or_non_web_destination_is_refused"

# ---------------------------------------------------------------------------
# 3. "A denied origin, timeout, private destination or disallowed file never
#    becomes a supported claim" — the recording half. Drop gaps on the floor.
# ---------------------------------------------------------------------------
python - "$DISC" <<'PY'
import sys, pathlib
p = pathlib.Path(sys.argv[1])
s = p.read_text(encoding="utf-8")
old = "    finished_at = clock()\n    run = DiscoveryRun("
new = "    gaps = []  # REVERSION: refusals silently dropped\n    finished_at = clock()\n    run = DiscoveryRun("
assert s.count(old) == 1
p.write_text(s.replace(old, new), encoding="utf-8")
PY
run_case "REVERSION 3 — gap log discarded (refusals vanish)" \
  "test_the_four_refusals_each_become_a_gap_and_never_a_citable_source"

# ---------------------------------------------------------------------------
# 4. "Reuse the same importer for selected results."
#    Swap the importer for a hand-rolled text ingest.
# ---------------------------------------------------------------------------
python - "$DISC" <<'PY'
import sys, pathlib
p = pathlib.Path(sys.argv[1])
s = p.read_text(encoding="utf-8")
old = "            imported: ImportResult = import_document("
new = "            imported: ImportResult = _reversion_second_ingest("
assert s.count(old) == 1, f"anchor count {s.count(old)}"
s = s.replace(old, new)
s += '''

def _reversion_second_ingest(conn, **kwargs):  # noqa: ANN001
    """REVERSION ONLY: a second ingest path that does not sniff bytes."""
    raise RuntimeError("second ingest path: discovery did not reuse import_document")
'''
p.write_text(s, encoding="utf-8")
PY
run_case "REVERSION 4 — discovery writes its own ingest" \
  "test_discovery_reuses_the_m4_2_importer_rather_than_a_second_ingest"

# ---------------------------------------------------------------------------
# 5. "From an unfamiliar subject alone, return a traceable source plus a real gap."
#    Return only the successes: the lie by omission the ticket names.
# ---------------------------------------------------------------------------
python - "$DISC" <<'PY'
import sys, pathlib
p = pathlib.Path(sys.argv[1])
s = p.read_text(encoding="utf-8")
# The transport-denial branch, disambiguated by its detail string (the same
# `reason="denied_origin"` appears twice: once for the run's own rights policy).
old = ('        if retrieved.status in _DENIAL_STATUSES:\n'
       '            gaps.append(Gap(\n'
       '                url=url, reason="denied_origin",')
new = ('        if retrieved.status in _DENIAL_STATUSES:\n'
       '            gaps.append(Gap(\n'
       '                url=url, reason="unreachable",')
assert s.count(old) == 1, f"anchor count {s.count(old)}"
p.write_text(s.replace(old, new), encoding="utf-8")
PY
run_case "REVERSION 5 — a 403 recorded as plain 'unreachable'" \
  "test_the_four_refusals_each_become_a_gap_and_never_a_citable_source"

echo "================ tree after reversion ================" | tee -a "$OUT"
if cmp -s "$BACKUP" "$DISC"; then
  echo "discover.py is byte-identical to the pre-reversion copy" | tee -a "$OUT"
else
  echo "WARNING: discover.py differs from the pre-reversion copy" | tee -a "$OUT"
fi
echo "written to $OUT"
