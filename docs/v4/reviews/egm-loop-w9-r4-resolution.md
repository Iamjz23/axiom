# EGM loop over W9 — round 4 resolution (Elephant)

Bug axis (`egm-loop-w9-r4-bug.md`): 0 Blocker, 1 Major, 1 Nit; round-3 fixes hold. Both findings are churn from R3. Fixed in W9-R4. Round 5 (cap) adds the broad pass round 4 did not run.

| Finding | Decision |
|---|---|
| 1 saved import with a non-table currency becomes unreadable (ISO refusal in `parse_rows` path) | FIX — refuse non-ISO codes only at preview/commit; re-reading a committed import uses its stored price_exponent and never refuses; add missing current codes (e.g. CLF, ZWG, XCG) and keep withdrawn ones (HRK) readable |
| 2 no clock-skew allowance for observed_at datetimes | FIX — allow 5 minutes of skew |
