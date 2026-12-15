# AXIOM v4.2 | Decision-workspace evidence map

**Developer and reviewer notes, 14 December 2026. Contains exercise answers.** Do not hand this page, the fixtures or the test key to a blinded participant. The 12 rows below follow the merged implementation order. They are not 12 claims of successful field validation.

**How to read this.** *Implemented* means there is an inspectable product path and a regression oracle for the stated contract. *Bounded* means part of the broader goal remains deliberately unsupported. *External* means software can record or reject evidence, but cannot generate the necessary independent observations. The links point to implementation files and regression tests. Search for backticked test names to find a specific assertion.

## What can be checked locally

### 01. Comparison, eligibility and provenance | Implemented for supported contracts

[Decision witnesses](../../web/src/domain/decisionWitness.ts) distinguish a saved parent revision from a pinned old-route time. [Plan comparison](../../web/src/domain/planComparison.ts) checks the actual ordered cohort, contract, resource assignments, gates and retry policy **before** aliasing. A local preview is not a saved branch. A stale or unpaired baseline does not support a delta. A matched comparison can still displace cases; nine completions on each side do not prove equivalent service or savings.

Check [raw matching](../../api/tests/test_plan_export.py) (`test_pairing_precedes_redaction`) and [released artifacts](../../tests/e2e/advanced-export.spec.ts): changed overlap, equal totals with two changed positions, order, missing approval, cent precision beyond safe JS integers. [Release checks](../../api/axiom/studio_export.py) and the [offline compiler](../../web/src/domain/offlineSimulator.ts) protect the boundary. Offline results are local scenarios, not new signed receipts.

### 02. Case witness and number origin | Implemented

In the original AP model, eight routine reviews and one exception use **840 of 1,140 reviewer seconds**. Invoice 10 needs 360, finds 300 and spends 0 on that step. Its previous 60 clerk seconds remain charged (CAD 0.37 modeled marginal cost). This is a capacity deferral, not measured queue time or a payment. The practice reviewer rule is separate from an absent modeled gate.

[Witness tests](../../web/tests/unit/decisionWitness.test.ts) check the actual debits, known/unknown and hold/rejection distinctions, missing reviewer, revision and evidence changes. [Input origin](../../web/src/inspector/InputOrigin.tsx) and [browser recovery checks](../../tests/e2e/studio-recovery.spec.ts) show an edited quote becoming an assumption without disclosing the excerpt.

### 03. Challenge and reversible change | Implemented for authored practice

[AP practice](../../api/axiom/ap_practice.py) records a first answer before revealing the footer PO, blank extraction field and successful manual lookup. A missing-match flag is not proof the supplier omitted the number. The correction changes the hypothesis, not the elapsed time or authority. The original practice branch is immutable and synthetic. It is not a customer baseline. Inspect, edit a local What-If, revert or save a distinct variant.

[Studio practice](../../tests/e2e/studio-practice.spec.ts) covers the real trace, unsafe release, reopening and policy change. [What-If tests](../../web/tests/unit/whatIf.test.ts) exercise the write and outward-action barriers.

### 04. Source relationships and permissions | Bounded

[Evidence check](../../api/axiom/evidence_check.py) filters before ranking, distinguishes quote location from reviewed support, reserves room for contrary evidence and rejects stale pins. [Inspection](../../api/axiom/inspection.py) stages claim-specific evidence. [Question ordering](../../api/axiom/friction.py) puts mandatory authority first and distinguishes answers that change an action from repeated wordings; the legacy sensitivity ranking is not an estimated information value.

Try [permission and conflict tests](../../api/tests/test_evidence_check.py) (`test_nonpermitted_peers_are_never_ranked_or_exposed`) and [decision-order tests](../../api/tests/test_friction_order.py). Authored relevance and verified offsets do not prove causation or general semantic retrieval on unseen documents.

### 05. Exact boundaries and counterexamples | Implemented within bounds

[One split](../../web/tests/unit/breakpoints.test.ts): 8 × 60 + 2 × 330 = 1,140; 331 per exception fails. A 5% cut leaves 1,083. At 270 seconds, a third exception raises demand to 1,230. On the declared three-exception assisted scenario, 3,333 versus 3,334 basis points changes rounded review from 61 to 60 seconds, not a probability inferred from confidence.

[Advanced limits](../../web/src/domain/planLimits.ts) certify a full-cohort boundary only when the model establishes a fixed load, known constraints and actual adjacent pass/failure. Otherwise report tested values, omissions and limitations (at most 24 evaluations). [Independent oracles](../../web/tests/unit/planLimitOracle.test.ts) include a reviewer increase from 329 to 330 **reducing** completions from five to one and a missed one-second feasible island. [Pinned probes](../../tests/e2e/advanced-limits.spec.ts) replay one scalar server-side, not a user-supplied verdict or permission override.

### 06. Buyer outcome and simplest alternative | Bounded

[Modeled alternatives](../../web/src/domain/synthesis.ts) and [cost tests](../../web/tests/unit/synthesis.test.ts) separate standardization, prefill and assisted review from conditional escaped-error loss, fees and actual review burden. Missing rates remain unknown. Faster intake alone still serves nine when review binds. The legacy synthesis workflow does not run an advanced plan as a one-split graph.

[Invoice cutoff reader](../../api/axiom/imports/ap_outcomes.py) and [tests](../../api/tests/test_ap_outcomes.py) distinguish explicit unclosed work, missing coverage and unsafe advancement at the declared grain and cutoff. Capacity, customer outcomes, invoicing and collected cash are separate. No measured customer benefit or AI advantage is established.

### 07. Evaluation and learning instrument | Implemented instrument; external comparison

[Paired harness](../../scripts/skill_trials.py) and [regressions](../../api/tests/test_skill_trials.py) run two local arms, 19 paired cases across eight skills, twice. Fixture/template repetition is not a live-provider evaluation. [Label tests](../../api/tests/test_label_sheet.py) distinguish missing marks from explicit abstention; unanimous constant panels have undefined kappa, not perfect reliability. [Pairing checks](../../api/tests/test_paired.py) reject disjoint case identities even when counts agree.

The [comparison protocol](TRANSFER-AND-COMPARATORS.md) needs two separate paired cohorts (AXIOM vs chat; AXIOM vs a decision note and sheet), consent, fresh matched tasks, counterbalanced order, unaided time and error capture, method-blind grading and delayed unseen tasks. Do not substitute a rehearsal for a participant.

### 08. Contextual interaction | Bounded

[Trace](../../web/src/panels/TraceTour.tsx), [joint claims](../../web/src/panels/JointWitness.tsx) and [adaptive HUD](../../web/src/panels/AdaptiveHud.tsx) link a selected position to attempted work, withheld claims and the stopping rule. [Workspace tests](../../tests/e2e/plan-workspace.spec.ts) cover invalid-edit clearing, undo/return and response time. [Joint-workspace tests](../../tests/e2e/joint-workspace.spec.ts) check touch targets, reduced motion and forced colors at a 200%-equivalent viewport. [Scale tests](../../tests/e2e/studio-scale.spec.ts) exercise keyboard/drag, save, reload, export and worker cancellation. Browser checks do not measure first-time comprehension or certify every device.

### 09. Edit, session and execution boundaries | Implemented incrementally

[Edits](../../web/src/state/edits.ts), [session](../../web/src/state/branchSession.ts), [projection](../../web/src/state/derived.ts) and [save commands](../../api/axiom/save_commands.py) separate gestures from revision-bound writes. A lost acknowledgement retries the identical command. A moved revision requires explicit conflict resolution. A child ID alone is not sufficient proof of a successful fork.

[Session tests](../../web/tests/unit/branchSession.test.ts), [transaction tests](../../api/tests/test_save_commands.py) and [two-tab browser checks](../../tests/e2e/studio-recovery.spec.ts) cover a lost reply, concurrent writer and failed discard. This is not a replacement of the entire store or an event-sourced rewrite.

### 10. Richer plan language | Implemented bounded subset

[Compiler](../../web/src/domain/planProjection.ts), [engine](../../web/src/engine/routedPlan.mjs), [server boundary](../../api/axiom/plan_boundary.py) and [replay entry](../../web/src/replay/entry.ts) agree on explicit fork upgrades. Graph 2 → 3 (`routed-week/2`) adds two sequential binary decisions with specified joint counts or aligned ordered rows; no independence guess. Graph 3 → 4 (`routed-week/3`) adds at most three secondary resources per process and one retry-enabled process with at most one repeat per named case. No arbitrary cycles. Limits: 10,000 arrivals, 64 visits per case, 250,000 visits and 250,000 claims total, including repeats. A saved unsupported draft is not a verified execution.

[Two-split](../../web/tests/unit/decisionPlanOracle.test.ts) and [joint](../../web/tests/unit/jointPlanOracle.test.ts) hand oracles: the 330-second AP alternative is explicit. With a passing gate, signer 120 and translator 20, position 8 consumes 60 + 20. Position 10 spends neither at that step and retains 390 earlier resource-seconds. At 40 translator seconds both fit; 39 fails. Replay compatibility: [plan](../../api/tests/test_plan_replay.py) and [vector](../../api/tests/test_vector_replay.py).

### 11. Transfer to a different workflow | Bounded; real external transfer not established

[Service-order practice](../../api/axiom/bike_scope.py) runs only after AP review. [Local witness](../../web/src/domain/bikePractice.ts) loads the fixed synthetic graph after the revised answer and checks its canonical SHA-256. Order 1 uses two inspector bookings. Order 4 retains 330 seconds of earlier work, finds 360 technician seconds for a 120-second claim but zero of 30 inspector seconds. Neither partner is charged. Extra technician time still yields 5/6. Inspector capacity 60 → 90 gives 6/6 with assumed approval; unknown authorization holds 1 and 4. Only a qualified service inspector has this decision right. See [scope](../../api/tests/test_bike_scope.py), [numerical proof](../../web/tests/unit/bikePractice.test.ts) and [browser exercise](../../tests/e2e/bike-practice.spec.ts).

Separately, the [BPI Challenge 2019 derivative, attribution and CC BY 4.0 license](../../scripts/recipes/PO_LINES.md) document a nonrandom public sample: **12 purchase-order lines, 170 events**. [Reconciliation tests](../../api/tests/test_po_traces.py) check seven earlier receipt postings, two ambiguous, one missing pair and two not applicable. These are not 12 invoices or labor measurements. Timestamps alone do not identify a queue, settlement, SLA or forecast.

### 12. Qualified field use and paid diagnostic | External

[Attestation storage](../../api/axiom/migrations/046_field_transfer_attestations.sql) binds the recorded return, first day and current assessment. [Transfer checks](../../api/axiom/transfer_qualification.py) require current evidence and consent, the declared delay, unaided work and independent method-blind grading. [Qualification tests](../../api/tests/test_transfer_qualification.py) and [withdrawal checks](../../tests/e2e/qualification-guards.spec.ts) separate historical results from current credit. Distinct pseudonyms and declarations are not identity verification. Report passes over **all due** and separately over **assessed**; keep nonreturns, open cases and unqualified returns visible. The test with four due, one open, one non-return, one unqualified return and one pass reports **1/4 due, 1/1 assessed**.

[Field tests](../../api/tests/test_field.py) preserve refusals, silence and receipt boundaries. A real operator decision may be a refusal. Before a pilot agree the owner, cohort, metric, comparison, stop and rollback rules. A paid claim needs separate actual receipt evidence. See the [study runbook](HUMAN-STUDY-RUNBOOK.md). No independent learner outcome, operator acceptance, pilot, live model quality or commercial return is claimed here.

## Intentionally outside this evidence

- **Calendar scheduling and waiting-time forecasts:** need working calendars, event coverage and censoring checks. Weekly resource-seconds are not elapsed time.
- **General process execution:** simultaneous reservations are not arbitrary parallel programs. General joins, unbounded loops, probabilistic retries and global optimization need separate semantics, replay versions and independent oracles.
- **Fine-tuning or model promotion:** first establish a repeatable failure on permission-cleared, independently scored held-out work. These fixture checks provide neither training consent nor a case for promotion.

## Evidence boundaries

- **Historical full gate:** v4.1 source `9267013d`, receipts `d05f387` / `f526918`. The 267 Chromium journeys and 278 intended mutation kills plus three controls belong to v4.1 only.
- **v4.2 scoped checkpoints** (source → restore-drill commit): A `65bdf6f → e23a50b`, B `258eae0 → 442f089`, C `c2874bb → 72b2ea6`, D1 `d0e10e1 → 3b4c783`, D2 `2119c06 → 93885c8`, D3 `7209952 → f055352`, D4 `6f40bd7 → 33445af`. C had one legacy warm-start miss (758 ms vs 675 ms); two isolated unchanged reruns passed (420/462 ms).
- **D4 only:** 1,014 Python checks plus 13 subtests, 1,602 Vitest, 50 engine, 18 replay CLI, 131 Chromium and 612 parity checks; old runner-7 record preserved under runner 8. The 10k ordered edit/drag p95 was 27.1/17.3 ms on that run, separate from save and export. A mutation-anchor census is not a fresh mutation sweep.
- **Phase E:** this map identifies source paths and test oracles. Check the separately generated [full verification status](V42-RELEASE.md), [gate](gate-receipt-historical-4.2.0.json), [restore](restore-drill-ui-historical-4.2.0.json) and [mutation](mutation-receipt-historical-4.2.0.json) receipts **against the tested source and input manifest**. A receipt in the folder may cover an earlier edition. Never carry a previous gate forward onto new source.
