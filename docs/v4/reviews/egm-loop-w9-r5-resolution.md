# EGM loop over W9 — round 5 resolution (Elephant) — cap reached

Bug axis (`egm-loop-w9-r5-bug.md`): 0 Blocker, 2 Major, 1 Nit; round-4 fixes hold. Fixed in W9-R5.
The loop stops at its 5-round cap without two consecutive clean rounds; the W9-R5 fixes are
verified by their regression tests, the full gate and the mutation sweep, not by a sixth round.

| Finding | Decision |
|---|---|
| 1 CLF/UYW commit → 500 (CHECK price_exponent 0..3) | FIX — widen the CHECK to 0..4 in 038 (unreleased) and schema.sql; commit-level test |
| 2 destination-proof / pretest pickers submit a stale hidden choice | FIX — derive the effective value from current options (or clear on change) and disable submit when none is valid; tests |
| 3 pretest picker filters on created_at while the server uses observed_at | FIX — add observed_at to the web Assessment type and use observed_at ?? created_at |
