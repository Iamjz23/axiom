# EGM loop over W9 — round 2 resolution (Elephant)

Bug axis (`egm-loop-w9-r2-bug.md`): 0 Blocker, 3 Major, 2 Nit; round-1 fixes B1–B8 hold. Not clean. All fixed in W9-R2.

| Finding | Decision |
|---|---|
| 1 decline/no-response refused on rehearsal chains (`synthetic_mismatch`) | FIX — absent flag inherits the chain's; only an explicit contradiction is refused |
| 2 non-2-decimal import prices shown 100× too large | FIX — importer scales by the currency's exponent; existing imported rows read correctly (check for a stored scale or recompute on read; no data loss) |
| 3 two exponent tables disagree (`ledger._EXPONENT` vs engagements/web) | FIX — one server table used everywhere; web table generated from or tested against it |
| 4 pretest judged by entry time; dead `taken` clause | FIX — compare the pretest's observed/taken time (the assessment's observed_at), not entry time; fix the clause to compare the right ids |
| 5 form accepts any three capitals | FIX — the form validates against the same ISO table |
