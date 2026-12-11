# EGM loop over W8 — round 4 resolution (Elephant)

Bug axis only (`egm-loop-w8-r4-bug.md`): 1 Major + 2 Nit; not clean, spec axis not run.
Finding 1 is churn from R3 (newline clause break); resolved by refining, not reverting,
the R3 fix. Round 5 (the cap) runs both axes.

| Finding | Decision |
|---|---|
| R4-1 hard-wrapped negator dropped (`"We would never\npay for it"` reads as demand) | FIX — clauses break on sentence punctuation and blank lines; a single line break (LF or CRLF) is a space |
| R4-2 finalize retry after an autosave refused as request_key_reuse | FIX — branch revision left out of the replay digest |
| R4-3 re-anchoring one card hides the button on other cards of the same stale source | FIX |
