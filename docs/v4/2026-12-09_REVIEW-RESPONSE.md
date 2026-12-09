# Review response — standards and spec axes (2026-12-09)

Range `f7ad822..HEAD` (M5–M8), two fresh-context reviews run in parallel. Both
axes reported; this page records what was fixed, how it is pinned, and what
remains.

## Fixed in this pass

| Finding | Fix | Pinned by |
|---|---|---|
| **P1** verified/disputed could be written by the ordinary amend path, bypassing independence | `update_trial` refuses those statuses (`review_required`); the panel no longer offers them | `test_a_verified_observation_cannot_be_born_through_the_amend_path`, mutant **M6.2-status-bypass** |
| **P1** independence failed open with no recorder and was case-sensitive | a review needs a named recorder; the comparison is casefolded | the same test (missing recorder, “ap clerk” vs “AP Clerk”) |
| **P1** the transfer view shipped the reviewer's name and checked 3 of 10 fields | reviewer removed from the payload; every travelling string is checked for currency, money-like, percentage, savings-like and recorded names; `approver`/`stopper` count as private | `test_redaction_checks_every_travelling_field_and_drops_the_reviewer_name`, mutant **M6.3-redaction** |
| **P1** “mutants are caught” had no receipt for the M5–M8 cases | a full sweep receipt is committed at `docs/v4/mutation-receipt.json` (see the release note below) | the receipt names the commit, the count and each case |
| **P2** a declared hard scenario silently passed when the route had no routed spec | it is now `unresolved`, never a pass | `loop.test.ts` “does not pass a declared hard scenario it cannot evaluate” |
| **P2** domination compared only the first pool | it compares total occupied minutes across pools | `loop.test.ts` “compares total minutes, not only the first pool” |
| **P2** M6.2 “changing the evidence creates a new reviewed version” was only a stale flag | `revise-evidence` appends a `corrected` version pointing at the latest source versions, which is then independently reviewed | `test_changed_evidence_marks_the_observation_stale` (revision + review) |
| **P2** M6.3 lookup had no cohort/scale filters and an index on three columns | both filters and a cohort/scale index | `test_cohort_and_scale_are_index_filters` |
| **P2** M7.1 “close” was untested and false (`sessionStorage`) | `localStorage`; the journey closes the tab, opens a new page and finds the record | `assessment.spec.ts` |
| **P2** amending an assessment overwrote the original | `first_answer`/`first_score` survive, shown on return | `test_amending_one_case_does_not_touch_the_other` |
| **P2** M8.3 rollback was prose | the drill copies the pre-upgrade file, restores it and checks schema 3, rows and integrity | `test_drills.py`, the gate's restore-drill step |
| **P2** M5.1 had no bad-data patch | `malformed_capacity` is refused by the engine and reported as a failed outcome with the reason | `stress.test.ts` |
| **P2** the paired table compared a settled and an uncertain charge as `delta 0` | a reservation/uncertain charge makes the side unknown, so the delta is `null`; prompt/provider identity is recorded | `test_paired.py`; regenerated `paired-evaluation.json` |
| **P2** the live-control set was copied four times | one owner (`trial_controls.py`); the store's refusal and both derived flags read it; the named-module test loops an explicit list | `test_named_modules.py`, mutant **R49** |
| **P2** the loop request was built twice with different budgets | one `loopRequest()` for Run and Resume | typecheck + the loop journey |
| **P2** silent failures in the stress and assessment controls | the stress panel states why it cannot run; assessment errors show the API message | typecheck + the journeys |
| **P3** stress literal engine version, dead baseline fields | reads `ROUTED_ENGINE_VERSION`; dead fields removed | existing stress tests |
| **P3** `startLoop` mislabelled manual previews and said “duplicate proposals” for an empty list | source per candidate; “no proposals” when nothing was supplied | loop tests |
| **P3** assessment id collision returned 500 | UNIQUE is translated to 409 | store convention |
| **P3** outcomes list ordering lacked a tiebreaker | `created_at DESC, rowid DESC` | existing tests |
| **P3** README/receipt drift | README points at the current schema/migrations and the receipt for counts; the receipt's M7/M8 and observation notes are current | this commit |

## Follow-up remainders closed

- **F09** the field protocol was panel state only; it is now a persisted session
  (`protocol_sessions`, schema 23), restored after a reload, with the scored
  record beside it (`test_protocol.py`, the protocol journey, mutants
  **F09-update**/**F09-restore**).
- **M1.5** parse, schema and reference failures are now three separate counters in
  every action response and the summary, tested with malformed JSON, a contract
  violation and an unbound citation (`test_stage_diagnostics.py`, mutant
  **M1.5-parse-stage**).

## Delta review (F09, M1.5, DATA-3)

A second pair of fresh-context reviews covered `b1aa4c4..8e2e9e4`. No P1 on the
standards axis; the spec axis found one P1 and both found the same protocol
races.

**Fixed.**
- **P1 sequence scope.** `sequence_evidence` merged every import, so a weekly
  re-export could order one snapshot against another and manufacture an edge.
  It now reads **one import** (the latest by default, the receipt's import when
  the panel passes it), names the import, and counts one-event cases separately
  instead of calling them known-order. Test: two imports of the same case in
  opposite order; each scope returns only its own edge.
- **Protocol races and attribution.** Saves are versioned (`expected_version`, 409
  on conflict; the panel disables Save until the load resolves and offers
  Reload), a scored record stores the digest of the answers it scored and is
  dropped when they change (`record_stale`), the record shape and the commercial
  outcome are validated (an empty record no longer white-screens), an omitted
  branch keeps the stored one, and empty ids/unknown notebooks are refused.
  Schema 24; tests cover the conflict, the digest, the invalid record/outcome and
  the branch preservation.
- **Stage semantics.** The reference stage fails once per attempt (three unbound
  citations = one stage failure and three rejections), only referential-contract
  errors count (not programming errors), the fallback path recounts dropped
  references, and the unavailable 503 carries the three counters. Tests cover
  the multi-citation case and an off-packet target whose fallback also fails.
- **Paired table** now carries the three stages, so a fallback's reason is not
  hidden in the release-facing comparison.
- **DATA-3 panel** clears stale evidence when the mapping changes and says
  "Order evidence unavailable" instead of vanishing; the journey asserts the
  non-causal sentence, the missing count and the import id.

**Still open from this delta.** No normalized `sqlite_master` parity test between
`schema.sql` and the migration chain; the record's rubric-element ids are checked
by shape, not against one shared list; the outcome vocabulary lives in SQL
(default), Python (validation) and TypeScript (select) rather than one source;
and the stage summary is still a function used by the tests, with the counters
reported per response rather than through a summary route.

## Still open, stated rather than smoothed

- **M5.3 “before a prompt or provider change”**: there is no automated provider
  switch in the product, so the paired table is a **procedure** the operator runs
  (`scripts/paired_eval.py`, which refuses an incomplete table). The evidence
  pages no longer claim an enforcement point that does not exist.
- **“Useful reviewed result”**: the action response carries no reviewer field, so
  the table reports **useful** results and says review is not part of the
  measurement.
- **M5.1 coupled mix** still holds total volume constant; a separate volume+margin
  coupling is not modeled.
- **M6.2** the corrected version inherits the original measurement; only its
  provenance and version change.
- **M6.3** a reviewer's name is no longer exported, but `review_status` is.
- **M7.1** “case” is the project+branch; two branches of one project keep
  separate histories, and the session is per browser, not per person.
- **M8.3** the rollback drill restores the **file**, not a partial graph edit;
  the client undo and branch revisions remain the graph-level history.
- **M5.3** the paired table still uses `source_spans: []`, so citation counts are
  zero by construction; the table measures the fallback path, not a sourced one.
- **Human gates** (M7.2/M7.3, M8.1/M8.2) remain not run, as the qualification page
  says.

## Gate

| Run | Commit | Inputs | Engine | Python | Web unit | Journeys | Result |
|---|---|---:|---:|---:|---:|---:|---|
| Review fixes | `1cc141e` | 290 | 28 | 232 | 300 | 114 | CI OK |

## Release note

The fix commit is `692aea0`; the follow-ups landed at `80c8343` (F09, M1.5),
`787f7a2` (DATA-3 panel) and `2de0ef9` (delta-review fixes). The latest full
mutation sweep, at `3191392`, caught **70/70** mutations with all three no-op
controls correctly not caught; the receipt is `docs/v4/mutation-receipt.json`
(commit, count and every case). The gate receipt in `docs/v4/gate-receipt.json`
names the final commit and counts.
