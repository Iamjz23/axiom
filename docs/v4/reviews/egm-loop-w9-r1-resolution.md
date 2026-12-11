# EGM loop over W9 — round 1 resolution (Elephant)

Bug axis (`egm-loop-w9-r1-bug.md`): 0 Blocker, 5 Major, 3 Nit. Not clean. All fixed in ticket W9-R1.

| Finding | Decision |
|---|---|
| B1 zero-amount receipt states real money (`bool("0")`) | FIX — a cash receipt/invoice needs amount > 0; states_real_money compares the integer, not truthiness (server and `artifactMoneyLine`) |
| B2 real record accepted in a rehearsal chain | FIX — a record's synthetic flag must equal its chain's; the form inherits the flag when continuing a chain |
| B3 pretest not tied to learner or time | FIX — pretest must belong to the same learner, be recorded before the first day starts, and not be the graded assessment of any record |
| B4 measured proof accepts baseline / unreproduced measurement | FIX — only an independently reproduced (verified), non-baseline measurement; picker lists only those |
| B5 completed usability session without an artifact | FIX — outcome "completed" requires artifact_ref |
| B6 one receipt backs two buyers' paid proofs | FIX — a receipt backs at most one paid proof |
| B7 minor units always ×100 | FIX — ISO 4217 exponent per currency (JPY 0, KWD/BHD/OMR/JOD/TND 3, default 2); unknown currency refused or explicit |
| B8 task times not bounded by session length | FIX — when the session has clocks, task times must fit inside it |
