# Drift report — 2026-12-10 (post-completion audit)

Second full-handbook audit, run against the final tree by three fresh-context
auditors. Each read its assigned handbook span, opened the modules and the
regressions that exercise them, and reported only divergences. The per-auditor
detail is in `reviews/drift-2026-12-10-{a,b,c}.md`.

## A. Build review, architecture and M0–M8 (lines 24–260)

- **Fixed.** The mutation receipt now belongs to the final tree (the sweep was
  rerun after the last code change), and the gate transcript is committed beside
  it.
- **Fixed.** Release-dossier counts now match the receipt (720 Python + 21
  subtests, 805 web unit, 196 journeys, 499 inputs, schema 35, p95 18.0/16.6 ms).
- **Fixed.** The blind two-reviewer instrument is reachable: `scripts/label_sheet.py`
  writes the empty sheet and refuses to score a partially filled one.
- **Fixed.** The restore drill is now the six-step rehearsal: populated v1 and
  populated v13 paths, per-table counts, graph hash, source version + quote, field
  observation, drill attempt, interrupted migration with atomic recovery,
  newer-than-supported refusal, pre-upgrade row-snapshot restore and rollback.
- **Accepted.** M3.4's old/new map is a schematic, not two boards at one scale;
  the dossier and M3-EVIDENCE state that limit and the W5c canvas diff carries the
  board-level comparison.

## B. Engine, decision integrity and UX (lines 260–351, 445–560)

- **Fixed.** Omitted flow handles are normalised to the declared ports on write,
  so a graph the API accepts is computable by the projections; a split arm is
  still refused when it is not declared.
- **Fixed.** The routed projection replays the card's declared arrival order
  (`standard_first`, `exception_first`, `interleaved`) instead of a hardcoded
  `standard_first`; the inspector exposes the field.
- **Fixed.** The Compare "Operator minutes" row prints `unknown` for an incomplete
  load instead of its lower bound; per-pool rows already did.
- **Fixed.** The Decision layer states the fact that would reverse it
  (`#edge-reversal`), and the Work layer names unit, cohort, period, artifacts,
  pool, denominator and the ordinary/held cases.
- **Fixed.** `M5-EVIDENCE` now records `coupled_mix` as `costs_more`, matching the
  shipped stress library.
- **Fixed.** The sweep oracle has a second-crossing fixture, so a truncating
  regression cannot pass on the single-crossover case.

## C. Evidence, qualification and release (lines 352–445, 560–666)

- **Fixed (blocker).** The restore drill above.
- **Fixed.** The held-out measures harness carries `validated` and `attempted`;
  the published row is 6 validated / 5 useful, not 0/0.
- **Fixed.** The "conflicting source" case asks which version is in force and
  from what effective date, cites both contradictory quotes, and the test asserts
  the fixture's `conflict_check`.
- **Fixed.** Condition denominators count every node occurrence; a contradicted
  echo is recorded apart from an omitted one. Two nodes with different
  `unitOfWork` values are two conditions.
- **Fixed.** The sealed "marine survey" industry no longer appears in the held-out
  development corpus; the exclusion check covers validation and held-out.
- **Fixed.** `scripts/paired_eval.py` runs the frozen validation corpus through a
  template-fallback baseline and a fixture candidate, records the corpus digest,
  packet-field allowlist, settings, token/request budget and fallback policy, and
  writes a paired table that covers all five actions.
- **Documented.** Rendering/assembly is a browser stage; the server-side measures
  name parse, schema and reference failures, and the browser journeys cover the
  composition.

## Still external

The human gates are unchanged: M2.1/M2.4 operator session, M7.2/M7.3 learner
studies, M8.1/M8.2 buyer/hiring evidence, a screen-reader user, a live hosted
model and the real UCI/BPI/O*NET files. The engineering tree does not close them,
and the release record says so.
---

# Verification pass — 2026-12-10 (second session)

The full gate was rerun on this machine at `e661f3f`: **CI OK**, `dirty=false`, 499 inputs,
digest `d105cb14…` (identical to the checked-in receipt), 196/196 journeys. Three fresh-context
auditors then checked every ticket against the handbook without trusting the repo's records
(`reviews/drift-2026-12-10-verify-{a,b,c}.md`). Every numeric oracle reproduces, and no wrong
number reaches an output today. However, the claim that "every engineering wave is closed"
overstates the tree. These gaps are confirmed:

## P1

- UX-12: cash by period is bucketed by record-entry month (`field.py` `created_at[:7]`), not
  event date; `commercial_artifacts` has no event-date column. Latent (no field data yet).

## P2 — fix queue (W8)

| Ticket | Gap | Handbook |
|---|---|---|
| W8a | Decision-run evidence manifest is client-asserted, never resolved/version-checked on the server | M1.3, freeze exchange |
| W8b | Routed projection ignores `requiredGates`; `missingCases` has no UI or journey; observed routing mode refused | M3.2/M3.3, split steps 3 & 7 |
| W8c | Protocol drawer lacks assistance/observer/consent/evidence links/finalize/amend/autosave; assessor decision not recordable; no elapsed/active time | F09, M7.1, UX-09, line 496 |
| W8d | `budget_refusal`/`incumbent_response` stress patches are observe-only and report "passed"; LoopPanel never passes `hardScenarios`/`decisiveEvidence`, so retirement with an exact counterexample is test-only; no underdetermined-demand case | M5.1, AI-2 |
| W8e | PROOF-2 legacy "saved $2,000" historical state; synthetic label in every export; DATA-2 shareable column projection; AI-1 Audit and Stress skill outputs | PROOF-2, DATA-2, AI-1 |
| W8f | UX-12 event-date period; human-gate record client methods; friction step 1 and deferred probabilities; UX-01 start_mode derived from action; UX-04 edge→source→return; UX-06 persisted pending source + exact retry sentence | UX-12, UX-01/04/06, friction 1–5 |
| W8g | Restore drill steps 3 (shadow projection) and 6 (close in UI), `axiom backup` command; UX-08 probe 200 edges, keyboard/drag/commit/paint split | drill, UX-08 |
| W8h | Records: EVALUATION-MEASURES denominators, paired eval coverage, HUMAN-STUDY-RUNBOOK commit pin, stale counts (225/228/236), M8-EVIDENCE drill text, V4-WORK-QUEUE closure claim | M5.3, records |

Still external, unchanged: M2.1/M2.4, M7.2/M7.3, M8.1/M8.2, UX-11, screen-reader user, live
provider, real UCI/BPI/O*NET files, blinded human reviewers, weight tuning.

Verification pass closed: final gate and mutation sweep receipts at `6cabf1e` (`gate-receipt.json`, `mutation-receipt.json`).
