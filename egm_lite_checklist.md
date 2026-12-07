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
