# Goldfish review loop: Waves 1–2 (v3..HEAD)

Target: the code of W1a–W1d, W2a, W2b, W2c against the v4 handbook and `V4-WORK-QUEUE.md`.
Reviewer per round: one fresh `egm-codebase-details` Goldfish (budget rule: one checker beside one worker).
Convergence: two consecutive clean rounds (no unsettled Blocker/Major), cap 5. Decisions auto-accepted (automatic workflow).

## Round 1 (reviewed at 8f78eb7's parent 37f887d) — not clean

| id | sev | finding | decision |
|---|---|---|---|
| R1-1 | 🔴 | Routed run skips `compareEligibility` (perspective, deadline, cohort, unit, period, load, quality floor, outcome) and records a `right`/`left` verdict even when not comparable | FIX: use `compareEligibility`, force `undetermined` on any reason |
| R1-2 | 🟡 | Step seconds > 86 400 pass the API (`graph.py` allows 1e9) but throw in `simulateRouted`; unguarded in `evaluateRoutedRun` (screen crash) and replay (503 instead of a deterministic 422) | FIX: reject in compile/projection with a reason; deterministic error code; regression test |
| R1-3 | 🟡 | Export drawer preview uses `permissionsFor` with `blockedFacts=[]` until Download/Print; restricted text visible on screen | FIX: fetch the envelope when the drawer opens; render the preview from it; remove dead `readOutwardBlockers` |
| R1-4 | 🟡 | Print sheet marked ready before the server releases it; no timeout | FIX: set ready only after release; AbortController timeout |
| R1-5 | 🟡 | D-02 "fingerprint required for new clients" not implemented | FIX: require `expected_input_fingerprint` (legacy path records `unchecked` explicitly); 422 test |
| R1-6 | 🟡 | `loop.ts` treats unknown pool load as 0 minutes; `Infinity` comparisons let unknown dominate | FIX: minutes null when any pool unknown; unknown never dominates nor is dominated |
| R1-7 | 🟡 | RELEASE.md/M1-EVIDENCE stale (schema 24, 70 mutants, items still "Open") | FIX (orchestrator) |
| R1-8 | 🟡 | Receipts don't cover W2a/W2b; queue status stale | PARTLY CONTESTED: gate passed at 8f78eb7 (120 journeys incl. routed-freeze and print-authorization); sweep at 8f78eb7 is the receipt of record. Queue status FIX (orchestrator) |
| R1-9 | 🟡 | Non-UTF-8 staged file → 500 (`decode` outside the error mapping) | FIX: 422 `invalid_import`; test with cp1252 bytes |
| R1-10 | 🟢 | `ProviderCallError.usage` never read; settles at full reservation | FIX: settle at reported usage when present |
| R1-11 | 🟢 | `evaluateCandidate` compares money via `Number` | FIX: BigInt as in `sweep.ts` |
| R1-12 | 🟢 | `Decimal("1e-2000000")` price underflows to 0 | FIX: reject nonzero amounts with exponent below −2 |
| R1-13 | 🟢 | Three-link chain through print not asserted end to end in a journey | FIX: journey seeds three links, withdraws root, checks printed text |
| R1-14 | 🟢 | `envelope.py` claims provider/clipboard coverage that doesn't exist | FIX: narrow the claim (provider path is W3c scope) |
| R1-15 | 🟢 | Engine/board mismatch advice is a dead end when only the baseline has a split | FIX: message names the real cause |
| R1-16 | 🟢 | Uncomputable routed board sends `[requestedUnits]` → raw `case_set_mismatch` | FIX: send the class counts or show why it cannot freeze |
| R1-17 | 🟢 | `freeze()` leaves an old banner; Python `strip` vs JS `trim` Unicode mismatch | FIX: clear `frozen`; normalize whitespace identically |
