# EGM loop over W8 — round 3 resolution (Elephant)

Bug axis only (`egm-loop-w8-r3-bug.md`): 2 Major + 2 Nit, so the round is not clean
regardless of the spec axis; the spec reviewer was not run this round to save usage
(recorded as not run). Round 4 runs both axes.

| Finding | Decision |
|---|---|
| R3-1 as_of trial report changes after a later measurement correction (`proof.py:562`, `field.py:2227`) | FIX — subjects resolved as of the report date, not today's revisions |
| R3-2 negation window crosses sentence boundaries (churn from R2's wider negators) | FIX — scope negation to the clause/sentence; keep R2's negators |
| R3-3 client quote length counts UTF-16 units, server counts code points | FIX |
| R3-4 field tests use only a far-future as_of | FIX — add past as_of tests (closes R3-1's gap) |
