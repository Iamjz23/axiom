# EGM loop over W8 — round 5 resolution (Elephant) — cap reached

Bug axis (`egm-loop-w8-r5-bug.md`): clean (0 Blocker/Major, 1 Nit).
Spec axis (`egm-loop-w8-r5-spec.md`): 1 Major + 1 Minor + 5 Nit, all in records, none in code.
The loop stops at its 5-round cap. Code converged (round 5 bug axis clean); the record
findings are fixed in ticket R5 and are not re-reviewed by a sixth round. Not formally
converged (no two consecutive clean rounds) — stated in RELEASE.

| Finding | Decision |
|---|---|
| bug R5-1 negator on the previous unpunctuated line denies a demand cue | ACCEPT as a limit (fails closed) — recorded in M5 |
| spec 1 keyboard budget explained with 48.1 ms, not in any baseline | FIX — p95 moved 22.6 → 24.2 on refresh; budget 45 → 50 by formula |
| spec 2 work queue wave 8 omits R2–R4 commits | FIX |
| spec 3 M8 UI-close numbers and "digest above" stale | FIX — cite the committed record |
| spec 4 STATE lists the UI re-record as pending | FIX |
| spec 5 M5 R3 paragraph says clauses split on line breaks; R5-1 unrecorded | FIX |
| spec 6 RELEASE M3.2/M3.3 omit engine-only observed mode | FIX (wording) |
| spec 7 RELEASE review history lacks the verification pass and W8 rounds | FIX |
