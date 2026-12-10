# EGM loop over W8 — round 1 resolution (Elephant)

Reviewers: bug axis (`egm-loop-w8-r1-bug.md`; first attempt was a read-only persona with no
shell, recorded as not run and retried once with a shell) and spec axis
(`egm-loop-w8-r1-spec.md`). Round 1 is **not clean** (Majors open). Workflow is automatic:
fixes are accepted without an interactive gate.

| Finding | Decision | Ticket |
|---|---|---|
| B1 absent manifest freezes as verified | PROPOSE FIX — absent manifest from a client is demoted like legacy (handbook: old-client submissions explicitly unverified) | R1-A |
| B2 denominators ignore as_of for pilots/cash | PROPOSE FIX | R1-A |
| B3 Audit bag-of-words topic support | PROPOSE FIX — claim-topic support needs a claim-specific cue; negative tests | R1-A |
| B4 duplicated drills constants | PROPOSE FIX | R1-B |
| B5 paired.compare drops unlisted actions | PROPOSE FIX — default to served skills | R1-A |
| S1 drill step 1 pre-migration trial/run facts absent | PROPOSE FIX — record "not present in schema 13" explicitly; caveat in RELEASE | R1-B |
| S2 UI close accepted from unbound JSON | PROPOSE FIX — bind record to commit + digest of the code it exercised; stale record reopens step 6 | R1-B |
| S3 representative budgets unasserted; keyboard breach; no input-to-paint budget | PROPOSE FIX | R1-B |
| S4 raw samples retained for two measures only | PROPOSE FIX | R1-B |
| S5 runbook pins a receipt that predates W8 | SETTLED — the final gate rewrites the receipt at the release commit | — |
| S6 Audit/Stress/Teach not reachable from the UI | PROPOSE FIX | R1-A |
| S7 no UI rebind for a stale evidence card; no web test | PROPOSE FIX | R1-A |
| S8 UX-04 acceptance split across two arrows | PROPOSE FIX — one edge exercising isolate + source + return, or a recorded departure | R1-B |
| S9–S12, S14, S15 record contradictions and gaps | PROPOSE FIX | R1-B |
| S13 frozen-run picker untested | PROPOSE FIX | R1-A |
