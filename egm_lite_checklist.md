# EGM Lite checklist — closure pass (2026-12-06)

**Task:** close every code-level item left by the AXIOM v3 review and fix pass, and verify the result with the gate, a two-axis code review, a Goldfish diff review, and an independent loop verifier.
**Baseline:** branch `v3`, commit `0d902bb` plus the uncommitted fix-pass tree (recorded in `docs/v3/review-2026-12-06/2026-12-06_FIXES_IMPLEMENTED.md`).
**Authorization:** the user explicitly requested an automatic, non-stop EGM workflow; every "halt for user" gate in the skills is pre-authorized and executed in order without waiting.

## Targets

- [x] Re-close the P0/P1 findings from the review: first view, numeric volume, prediction, unknown-vs-zero, provider packet, export redaction, drill integrity, gate merge, assist chain, route guard, data-loss flush, accounting desk/reviewer split, accessibility, cost transparency.
- [x] Add project rename/delete, compare-against-any-saved-branch, persisted citation anchors, serial add-process insertion, flush-before-AI, error boundary, print label.
- [x] Add deterministic local evidence selection so a plain one-click export has a selected section.
- [x] Add restore proof for a drill result.
- [x] Bump the small typography scale and verify the one-page print still holds.
- [x] Add a 900 px window regression: no horizontal overflow and the app remains reachable.
- [x] Clarify the two action surfaces in the UI: **Templates** (local five-action hub) and **AI actions** (provider-backed).
- [x] Run the full gate after the closure edits (49 Playwright, 72 unit, 67 Python, 17 engine, p95 17.70 ms).
- [x] Run the two-axis code review on the fix pass (fresh-context standards and spec reviewers); `docs/v3/review-2026-12-06/axes/{standards,spec}.md`.
- [x] Run the independent loop verifier to a final APPROVE (first pass REJECTed only scope/doc hygiene; final verdict APPROVE with a clean scope).
- [x] Run the Goldfish diff review and resolve findings; `docs/v3/review-2026-12-06/axes/goldfish.md`.
- [x] Record the accepted external/human-gated items and update the fix log + `2026-12-06_CLOSURE_REPORT.md`.

## Review findings resolved in this pass

- Standards: citation arithmetic moved to `grounding.bind_quote`; route count corrected in `MIGRATION_MAP.md`; unit nouns centralized; seed-shadow removed; delete reset extracted; ESLint dead directive removed.
- Spec: hydrate unit/owner, provider fields, drill units, hint persistence, actual parent label, route-warning copy, 1280/accounting tests.
- Goldfish: battle-card stale revision, one-downside candidate, candidate allowlist, zero-time drill predicate, delete history reset, duplicate public field.
- Blank-seed bug found while reproducing the review failures: `startSeed` used the imported shelf `seedNodes` for the board after creating a blank/accounting project; fixed and covered by the existing unknown/accounting journeys.

## Accepted / human-gated (not closable by an agent)

- **M9 / T20–T21:** requires a real posting and a human answer; `REHEARSAL.md` stays blank.
- **Live provider ledger:** no `GEMINI_API_KEY`/network call; the fixture path is the release contract. The live adapter remains unexercised.
- **m6 live-ledger usage reconciliation:** only meaningful on the unexercised live path; recorded as an accepted external limit.
- **m8 astral Unicode:** the existing `test_unicode_before_and_inside_quote_uses_absolute_code_points` already includes emoji before and inside the quote; no new code needed.
- **m14 tab count:** a skip link now reaches the board; the remaining topbar tab stops are a design trade-off, not a defect.
- **m15 sensitivity:** the ±2 sample around the saved request is intentional; the book's 6/8/10 crossing is visible in the slider and the shelf case. Recorded as a design choice.
- **m16 pilot word budget:** the app warns and the printed page is tested at one page; a hard block would prevent a legitimate longer brief. Recorded as a warning, not a blocker.
- **Arbitrary two non-current branches:** Compare can select any saved branch against the current draft; comparing two saved branches that are both non-current requires promoting one to current. Recorded as a follow-up feature.

## Verification log

- `infra/ci/verify.sh` → `CI OK` (17 engine, 67 Python + 21 subtests, 72 web unit, 49 Playwright, build, p95 17.70 ms).
- New coverage: `tests/e2e/fixes.spec.ts` (18 journeys), `mastery/presets/compare/documents/hydrate` unit cases, API rename/delete/citation/restore/battle-card tests.

---

## v4 round (handbook 2026-12-06) — sequence closure

**Task:** follow the new handbook handoff item by item, with a regression per correction, and
verify with the full gate plus an independent verifier.
**Record:** `docs/v4/HANDOFF.md`, `docs/v4/PROGRESS.md`, `docs/v4/VERIFIER.md`.

- [x] 1 · Six P1 corrections (units, restricted facts, stale accept, dominance, gate merge,
      hydrate retention) plus the units/currency/predict P2s.
- [x] 2 · Versioned pack contract: manifest validation, remapped instantiation, registry, adapter.
- [x] 3 · Scenario library as the start screen, case brief, case-specific predictions,
      currency resolved from the branch contract.
- [x] 4 · CSV import preview/commit (schema 2, idempotent receipt) and bookmarked evidence spans
      instead of the file's opening characters.
- [x] 5 · `evaluateCandidate` shortlist (typed estimates are never Ready) and frozen decision
      runs (schema 3).
- [x] 6 · Field trials (schema 4) and a case-specific transfer key that changes with its condition.
- [x] 7 · Six further playbooks through the same manifest, with a per-pack engine test.
- [x] 8 · Deterministic packet retrieval, a held-out evaluation suite, and a usage ledger.
      Live provider remains unexercised (no key).
- [x] Full gate `CI OK` (17 engine, 91 Python, 98 unit, 61 journeys, p95 18.30 ms).
- [x] Independent verifier: REJECT → REJECT → **APPROVE** across three passes. Fixes: provider
      packets and printed artifacts withhold every modeled quantity (including the promise and
      buyer deadline) under a private source; the packet regression hardcodes the expected field
      list; the v1 preservation test starts from the released schema fixture; the record carries
      measured numbers.

---

### 🔍 Assumption Lifecycle Legend
- `[⚠️ UNVERIFIED]`: evidence outside the readable workspace.
- `[⏳ ACK]`: acknowledged assumption with an empirical test scheduled.
---

## W4a completion round (handbook 2026-12-08; automatic authorization 2026-12-09)

**Baseline:** v4-completion @2f13762 + uncommitted W4a.3/.5 slice inventoried in git status. **Spec Review Status:** round2 findings incorporated below (masked-leak test, edge-clear matrix, period-source ACK, outline-search assertion, T8 records-only clarification).

- [x] T0 checklist section appended to disk (round1/2 P0 was a failed edit anchor; verified by line count after append).
- [x] T1 fix diff-review findings: P1 RoutedStatus masked leak (badge text AND colour class; diagnostics hidden; serial strip too); P2 stale selectedEdgeId cleared on reloadSaved/applyPreview/graph replace; P2 routed strip fixedCosts headline; P3 arm only for decision-family source, ghost endpoint -> null, conditional attaches_evidence contract, occupied format parity, EDGE_INTERACTION_WIDTH private.
- [x] T2 unit: web/tests/unit/edgeDetail.test.ts (9 hand oracles); resultStrip fixed-costs headline; survivor refresh wording; reloadRescue (2); selection across undo/redo/applyGraph (4). 654 unit tests pass in 62 files.
- [x] T3 e2e tests/e2e/w4a-shell.spec.ts (7 legs): (a) routed AP throughput data-metric + headline, retail contribution, accounting #contribution unknown; (b) Predict-masked routed strip: no #routed-comparison, no pool minutes, requested/state/contribution "•••", no badge-- class; (c) Inspect wire -> inspector -> node-select clears it -> Remove wire -> undo restores wire with no selection -> redo clears again; (d) outline search filters, row click selects, keyboard-session 1366/900 pass (200-tab budget); (e) delete selected node -> survivor selected, focused article, announcement; (f) removing a selected wire from the list has one survivor message; (g) removing an unselected wire keeps focus on the nearest wire. Typecheck + build clean.
- [x] T4 W4a.4 rail outline/search with one roving tab stop, aria-current, unit/route disclosure deferred to W4c (UX-07).
- [x] T5 W4a.6 survivor rescue at store seam: deleteNode/deleteEdge/undo/redo/reloadSaved; workspace focusRequest + pendingAnnouncement; Blueprint focuses the card's <article> via CSS.escape; unreachable React-Flow remove branches deleted. Edge selection cleared on card select, undo, redo, applyGraph, reloadSaved.
- [ ] T6 full gate, mutation sweep; receipts (three W4a mutants added: edge-arm, fixed-costs headline, survivor tie-break).
- [x] T7 Goldfish diff rounds + a11y round. Round 1: 8 findings; round 2 (independent, committed tree): 1 P1 + 5 P2 + 2 P3. Fixed since: P1 node-creation actions now clear the wire selection; refresh rescue covers a dropped wire; the survivor card keeps its real Tab stop; the duplicate occupied-minutes value is gone; undo/redo/applyGraph selection now has store tests; the outline roving tab stop and ArrowDown are asserted; the evidence-dedupe oracle has two reachable claims. Routed to W4c: outline disclosure/go-to actions, empty-outline announcement, <=960 px order, card Enter/Space announcement (UX-07). Loop-verifier: pending the clean gate.
- [ ] T8 records only (not W4a exit criteria): update V4-WORK-QUEUE status + follow-ups (UX-11 human, UX-12 denominator report, M3.2 observed mode, M5.2 durable resume, M6.3 UI creation, DATA-3 shipment grain, M2.3 adapters); commit W4a follow-ups.

Period source DECISION (queue follow-up W4a.3): demand card period, as already documented in resultStrip.ts StripInput.period — pack cadence is always "week" and cannot distinguish cases.
- [⏳ ACK] React Flow card focusable by selector — T3(e) focus assertion is the empirical test.
- [⚠️ UNVERIFIED] Live provider — gate clears credentials; fixture path is the contract.


---

## Wave 3 repair + W7d round (automatic authorization 2026-12-09)

**Baseline:** v4-completion @79d66c2 (W4a, W4b.1 API and Wave 3 review recorded). The Wave 3
Goldfish round 1 returned 3 P1 + 4 P2 + 2 P3; the v4 handbook's version-boundary line (ch.2) and
the graph-upgrade rule (ch.4 step 2) exposed two queue gaps, D-06 and D-13, collected as W7d.

- [x] T1 W7d code: /api/health names release, schema, graph (current 2 + legacy 1), serial and
      routed engines, replay runner and decision policy separately; save_branch refuses a
      schema-1 -> 2 upgrade on a parentless baseline and a 2 -> 1 downgrade on any branch.
- [x] T2 W7d tests: api/tests/test_release_dimensions.py (6: dimensions, baseline refusal,
      fork upgrade, downgrade, schema-1 control, stale-revision precedence) and mutant
      W7d-upgrade-guard (caught). split.spec.ts forks first and its second leg proves the
      refusal, the "Save failed" state and that a reload still shows schema 1 / rev 0.
- [x] T3 Wave 3 P1/P2 fixes: observed figures need a source+locator and a reproduced value to
      be accepted; independence is counted from standing review events (an independent
      rejection is negative); redaction uses notebook-wide identities; synthetic cash is out of
      real totals and offer collections; the as-of cutoff covers every contributing record; the
      drawer records an independent review with a reproduction; the ledger has a UI caller;
      outcome counts and pooling precede the 200-result cut.
- [x] T4 API suite (685 passed, 21 subtests), web typecheck/unit (800 tests), targeted journeys
      and the complete gate (CI OK, 1611cf7; 36 engine · 685 Python+21 · 800 web · 194 journeys)
      on the tree; mutant anchors and the NODE_TEST_CONTEXT inheritance repaired.
- [x] T5 two fresh Goldfish rounds (Wave 3 and Waves 4c–7) triaged and every P1 fixed with a
      regression; the Wave 3 web surface (ReviewDrawer/ledger) was re-tested in the same pass.
      Loop-verifier runs on the final receipt.
- [⏳ ACK] UI wording for synthetic_excluded ("synthetic pilot(s)") now also covers a rehearsal
      money row inside a real engagement — W3c owner updates the label with the next UI touch.
- [⚠️ UNVERIFIED] Live provider — unchanged; gate clears credentials.

---

## Waves 4c–7 completion round (handbook 2026-12-08; automatic authorization 2026-12-09)

**Baseline:** v4-completion @d1730c5 plus the Wave 4c–7 working tree. One interrupted worker pass
was recovered and each finding re-tested from the ordinary entry point.

- [x] W4c assistive navigation: outline rows name unit/routes/issue, one roving tab stop and
      `outline-go-up/down/source/return`; named pins; Enter/Space announcement; four nudge
      controls with one undo per press; forced-colours/reduced-motion/narrow/200% CSS;
      `a11y.spec.ts` at 1366/900/360 and zoom.
- [x] W5c.2 sensitivity: picker (input/objective/pool/range/scope), module worker with
      generation + digest guard and cancel, confirmed-revision label, Freeze gated, exhaustive
      oracle differential, minutes-at-same-completions sentence; replay runner bumped to
      `axiom-replay/4` with `/3` runs reported as historical, not mismatched.
- [x] W6a mechanisms: all six operators typed, five executable (`change_offer` the documented
      non-executable sixth), real fork through `forkPrepared`, local bindings and labelled
      assumptions, machine retries/handoff charged, issuer-forbids rule, low-tech-wins designs,
      AP manual fallback and assumed-vs-observed 20%.
- [x] W6b stress/loop: typed patches with unit/cards/origin/reversal and a stored frozen baseline;
      malformed capacity reported as refused; schema 34 persisted loop (`loop_runs`, `loop_api`),
      parent/round/policy/fingerprint, resume without double charge, budget/duplicates/unknown/
      operator stops. A preview's protected gate is a hard condition: blocked pending evidence
      pauses the loop and is never retired (opt-in `honorProtectedGates`, wired by the panel).
- [x] W6c skills/evaluation: skill registry with contracts and owned test cases; attempted /
      validated / fallback / abstention / supported / useful denominators; reason tied to a card
      and a permitted evidence id; challenge/rewire D-57 fields; validation + sealed corpora;
      stage diagnostics keep parse/schema/reference apart; full API suite 673 passed.
- [x] W7a import depth: per-use dispositions, physical lines, duplicate/late/ambiguous/cancelled
      rows, second-export preview, object-grain events, capacity while receiving, GBP suppression,
      pinned UCI/BPI/O*NET recipe scripts with provenance.
- [x] W7b artifacts: vertical-product envelope, dated interview card with simulated-vs-prior
      split, time-bounded pilot ask, post-artifact tracking with decline/no-response; downloads and
      print bytes rechecked; one page at Letter/A4 after the print set was tightened.
- [x] W7c release fixtures/ladder: schema-13 legacy-null migration fixture, fee variants,
      duplicate-title board, AP series with tie/missing approval/objection/losing candidate,
      career role + synthetic fallback, interrupted import/migration tests, stable-id permutation,
      extended mutation receipt (policy/fixture/intended/expected/observed), reproducer catalog and
      ticket-receipt template; restore drill green.
- [x] Final: full gate `CI OK` at `978daea` (dirty=false, 490 inputs, digest `697835c2…`):
      36 engine · 685 Python + 21 subtests · 801 web unit · 194 journeys; bundle 1,210.33 kB
      (353.86 gzip); 40-node visible p95 18.0 ms. Mutation sweep 225/225 real cases caught
      (3 no-op controls not caught), sharded 4 ways and merged with an exact-coverage guard;
      receipt committed beside the gate receipt. Fresh Goldfish round over Waves 4c–7 (5 P1 +
      4 P2) triaged and fixed with regressions before the gate; the release dossier names the
      failed AP case and its flipping constraint. Loop-verifier runs on this final tip.
- [⏳ ACK] Screen-reader user and live hosted provider remain external (qualification page).

---

## Post-completion drift pass (2026-12-10)

- [x] Three fresh-context handbook audits (lines 24–260, 260–351 + 445–560,
      352–445 + 560–666); findings in `docs/v4/reviews/drift-2026-12-10-{a,b,c}.md`
      and consolidated in `docs/v4/2026-12-10_DRIFT_REPORT.md`.
- [x] Restore drill expanded to the six-step rehearsal (populated v1/v13, graph
      hash, source version+quote, field observation, drill attempt, interrupted
      migration, newer-than-supported refusal, row-for-row restore, rollback).
- [x] Unscoped `POST /case-events/{id}/objects` replaced by the notebook-scoped
      route; a foreign event is 404 and no link is written.
- [x] Authority claims require attachment to the release step and a non-denying
      sentence; a branch-wide or "may not release" claim no longer moves ownership.
- [x] Flow handles normalised on write; declared routed arrival order reachable in
      the inspector and replayed by the projection; incomplete Compare minutes read
      "unknown"; Decision layer names its reversal; Work layer names unit, cohort,
      artifacts, pool and denominator.
- [x] Held-out measures carry `validated` (6/5, not 0/0); conflicting-source case
      asks for the effective date and cites both quotes; every condition occurrence
      counted, contradictions recorded apart from omissions.
- [x] Sealed industry removed from development corpora and exclusion covers both;
      paired evaluation runs the validation corpus through template baseline and
      fixture candidate with recorded terms.
- [x] Skills registry panel (`#skills-panel`, eight contracts, no model call) and
      D-72 friction record surface (schema 35, permission gate, ranked purchases,
      three alternatives, e2e).
- [x] Gate `CI OK` at `0d934f9` (dirty=false, 499 inputs, digest `5d00756d…`):
      36 engine · 719 Python + 21 subtests · 805 web unit · 196 journeys; schema 35.
      Mutation sweep 236/236 on this tree; receipt committed.
