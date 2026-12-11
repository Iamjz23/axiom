# EGM loop over W8, round 4: bug report

Scope: `git diff e661f3f..HEAD` (HEAD `22ebdb2`, R3 fix included). Settled r1-r3 findings and the listed accepted
limits are not re-raised. Findings below were reproduced with throwaway scripts under `%TEMP%\r4\` (no repo file
touched). The five most relevant API test files (`test_field`, `test_skills`, `test_proof`,
`test_protocol_practice`, `test_evidence_manifest`) pass on HEAD, so none of these is caught by the suite.

## 1. 🟡 Major: R3's clause split makes a hard-wrapped refusal read as affirmative demand (fail-open)

`api/axiom/scrutiny.py:76-109` (`_CLAUSE_BREAK`, `quote_topics`), consumed by `statement_supported`
(`audit_review`) and the skeptical-buyer branch of `stress_review` (`scrutiny.py:320-325`).

R3-2 added `[\r\n]+` to `_CLAUSE_BREAK`, so a negator at the end of one source line no longer reaches the cue on the
next. Excerpts are raw slices of the source text (`actions.py:546`, `quote = text[span.start:...]`), and pasted
interview text and documents are routinely hard-wrapped, so a newline in a quote is ordinary. The negation is
silently dropped and the denial is scored as support.

Repro (`%TEMP%\r4\neg2.py`, audit claim `demand`, skeptical-buyer scenario with the excerpt as `willingness_to_buy`):

```
'We would never\npay for it'                | topics ['cash', 'demand'] | unsupported []     | buyer pass          | obstacles 0
'Customers will not\nbuy this at any price.'| topics []                 | unsupported ['s1'] | buyer open_question | obstacles 1
'Customers will not buy this at any price.' | topics []                 | unsupported ['s1'] | buyer open_question | obstacles 1
```

Row 1 is the defect: the same words on one line (rows 2-3 show the correct behaviour is "denied") pass with a line
break. More cases from `neg.py`: `"Customers won't\npay for this"` -> `['cash']`, `"I don't think\nanyone would buy
it"` -> `['demand']`. Effect: Audit lists a demand claim as supported by a quote that refuses, and Stress closes the
skeptical-buyer demand question with a `pass` and no obstacle (handbook AI-1: the buyer scenario opens a demand
question unless a *sourced willingness-to-buy* exists). That is a verification pass without a real check, and it is
a regression introduced by R3 (R2 had the window across lines, and so denied these). The provider validators
(`actions.py` `_validate_refs`) call the same function, so a live provider is held to the same wrong answer.

Fix: break clauses on sentence punctuation and blank lines only (`[.!?;]+(?=\s|$)` and `\n\s*\n`), and treat a single
`\r?\n` as a space (collapse single line breaks before tokenising). Add tests with `"never\npay for it"` and CRLF
variants asserting the quote is not about demand, next to the existing "Nobody objected. Customers will pay" case.

## 2. 🟢 Nit: finalize retry after a lost response is refused as "a different assessment" once the branch has saved

`api/axiom/protocol.py:~770` (the `content` digest includes `branch["rev"]`), retry lookup at `~800`.

The request digest binds the branch revision. If the response to a finalize is lost and the board autosaves (any
branch save bumps `rev`) before the retry, the same request key returns 409 `request_key_reuse`, "used for a
different assessment", although the assessment was written. The unchanged-board retry works (and is tested), which is
why the suite does not see it.

Repro (`%TEMP%\r4\fin.py`: save draft, finalize with key `k1`, `store.save_branch(...)` on the same branch, finalize
with `k1` again):

```
first pas_600c0c125a63
retry refused  request_key_reuse That request key was used for a different assessment.
```

No data is lost (the assessment exists and lists), the message is false and the panel (which keeps the key for a
retry) shows it as an error. Fix: leave `branch_revision` out of the digest compared on a key replay (keep it as the
stored column), or compare the digest only for the fields the user sets (session, case, draft digest, role, consent,
visibility, supersedes), and return the earlier record when those match.

## 3. 🟢 Nit: re-anchoring one stale card drops the other stale cards on the same source from the list

`web/src/panels/ComparePanel.tsx` (`reanchor`, `setStaleMoves((current) => current.filter((item) => item.id !== move.id))`;
`staleCards` is derived from `staleMoves`). The move is keyed by the old source id, so after the first card on that
source is re-anchored the entry is removed and every other card still bound to the old version loses its
"Re-anchor" button until the next freeze is refused again. Read from the code, not executed. Fix: remove the move
only when no remaining card has `data.sourceId === move.id`.

## Checked and cleared

- Migration 036: compared the rebuilt `protocol_sessions` and `assessor_decisions` against the schema at `e661f3f`.
  All columns copied (legacy `__practice` stays in answers, `practice_typed = 0`, nothing invented); the old unique
  index, `assessor_decisions` indexes and all four triggers are recreated; no other trigger or index existed on
  `protocol_sessions`; `protocol_assessments` keeps its FK by name and is not cascaded (`foreign_keys=off` plus
  `foreign_key_check` before COMMIT in `db._apply_in_transaction`). Fresh-vs-upgraded schema parity is asserted by
  `test_a_fresh_install_and_an_upgrade_from_v1_have_the_same_schema`. `case_key` back-fill cannot collide because the
  old key was unique per (blueprint, session).
- Migration 037: nullable `occurred_on`, event-date trigger only on new money rows, denominator trigger; the only
  insert path (`engagements.record_artifact`) states the date; `_instant` rejects `2026-02-30`.
- `proof.current_subjects/standing_reviews(as_of)` (R3-1): default path unchanged (`recorded_at` is NOT NULL on all
  three tables, so the `<= '9999-12-31'` predicate drops nothing); past-date reads reproduce the pre-amendment
  numbers (test passes).
- Cash by event month: pre-037 rows go to the `unknown` bucket, synthetic rows excluded from totals, `as_of` needs
  both event and entry date; arithmetic `collected - refunded` correct.
- Evidence manifest (`evidence.py`, `store._resolve_evidence/_recheck_evidence`): other-notebook ids 404, wrong
  version 409, newer version `evidence_stale`, recheck inside the write transaction, absent/legacy manifest forced to
  `historical_unverified` on freeze and on recheck, retry pin matching.
- DATA-2 projection: `effective_scope` is used by the envelope, provider span resolver, and dependency blockers; a
  stale projection or a partly-cleared raw import is private there. (The drawer summary still prints the stored
  column; display only, no outward effect.)
- Audit stale-decision resolution (`resolve_decisions`): caller value can only lower, clamped to the branch.
- `ui_close_recorded`: `bound_to_current_tree` and `recorded` are True for the working tree (record digest matches
  `ui_input_digest()`); the digest covers the whole `api/axiom` package and `web/src`.
- Quote-length client/server agreement after R3 (`Array.from(quote.trim())` vs `len(quote.strip())`).
- Protocol save/finalize: per-case draft lookup, version compare-and-swap, cancelled draft refusal, shareable needs
  consent, superseding chain, evidence links append-only.
- Friction records: all-or-none probabilities, deferred probabilities rank after stated ones, incident grouping key.
- Counterexample lines stay within the server's 500-character per-line bound (`COUNTEREXAMPLE_LINE_LIMIT = 500`).
