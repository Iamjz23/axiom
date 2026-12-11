# EGM loop over W8 — round 2 resolution (Elephant)

Reviewers: bug axis (`egm-loop-w8-r2-bug.md`, 5 Major + 2 Nit) and spec axis
(`egm-loop-w8-r2-spec.md`, 2 Major + 6 Nit; it verified every round-1 PROPOSE FIX as met).
Round 2 is **not clean**. Automatic workflow: fixes accepted, one ticket (R2).

| Finding | Decision |
|---|---|
| bug-1 audit negation bypass (U+2019, nobody/zero/lack of/nothing) — R1 B3 incomplete | FIX (re-opened) |
| bug-2 as_of ignored for trials — R1 B2 incomplete | FIX (re-opened) |
| bug-3 stress skeptical_buyer passes on any excerpt | FIX — the excerpt must support a demand/willingness claim |
| bug-4 re-anchor picks nearest occurrence; ambiguity never reported | FIX — ambiguous quote refuses and asks the user to choose |
| bug-5 UI-record digest omits server files and lockfiles — R1 S2 incomplete | FIX (re-opened) |
| bug-6 audit phrase cues lack word boundaries | FIX |
| bug-7 re-anchor message wrong for locate length limits | FIX |
| spec-1 back-dated entry changes an earlier as_of report | FIX — as_of filters by event date AND entry date |
| spec-2 no instruction to re-record the digest-bound UI close | FIX — release/state/runbook text; orchestrator re-records before the final gate |
| spec-3 not_present_in_schema used for an empty table | FIX — distinguish absent table from no row |
| spec-4 UX-04 "no departure" contradiction | FIX (record) |
| spec-5 runs frozen before R1-A keep `verified` on recheck | RECORD — history is not rewritten (handbook); the record says so |
| spec-6 Stress UI frozen contract is two editable numbers | RECORD the limit (or prefill from a frozen run if cheap) |
| spec-7 work-queue W8 commit list stale | FIX (record) |
| spec-8 perf record omits 662 ms long task and 45→50 budget move | FIX (record) |
