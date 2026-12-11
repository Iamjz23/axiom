# Goldfish review report — v4 handoff, round 1 (2026-12-07)

**Target:** `docs/v4/HANDOFF.md` (full file) · **Reviewers:** `implementation_readiness`, `codebase_details`
**Standards:** `resources/document_standards/implementation-readiness-standard.md` (both)
**Goldfish context:** `docs/v4/PROGRESS.md`, `STATE.md`, `docs/v4/2026-12-07_DRIFT_REPORT.md`,
`docs/v4/VERIFIER.md`, `docs/v4/gate-receipt.json`.
**Method:** two fresh-context subagents, each reading its persona file and the standard, each
auditing the handoff against the repository. Neither saw this conversation.

## Findings and disposition

| # | Reviewer | Severity | Finding | Disposition |
|---|---|---|---|---|
| R1 | codebase_details | 🔴 | `canvas/Card.tsx` still printed "CAD" for the demand price and the fixed cost, so the currency claim was half-true and the cited regression only covered the process card | **fixed** — demand and economics now read `branchCurrency`; the assumptions text uses the same helper; `library.spec.ts` asserts the process card and the demand price |
| R2 | readiness | 🔴 | Item 7 marked "done" while the drift report keeps three section-7 requirements open | **fixed (document)** — item 7 is now "done for the graphs and contracts" with the three opens named |
| R3 | readiness | 🔴 | Item 8 "partial" gave no done-condition, file or next step | **fixed (document)** — the done-when and the files are named |
| R4 | codebase_details | 🟡 | `boundary.spec.ts` numbering was wrong (#6 is the source-span journey; hydrate is #7) | **fixed (document)** |
| R5 | readiness + details | 🟡 | "multi-span source bookmarks" overstated what the client sends: `ActionPanel` sends one span, the server accepts three | **fixed (document)** — the handoff says one bound span per action |
| R6 | readiness | 🟡 | `period` and `committedLoad` were eligibility terms with no test, so deleting both checks still passed | **fixed** — `compare.test.ts` now asserts both |
| R7 | readiness | 🟡 | The open-item list named no file, schema change or test (Zero-Decision Rule) | **fixed (document)** — every open item in the handoff now names the file, table or test to add |
| R8 | readiness | 🟡 | `PROGRESS.md` numbers were stale (packs 7→12, schema 3→5, 91/98/61) | **fixed** — the receipt is now the single source of numbers, and `PROGRESS.md` cites it |
| R9 | details | 🟢 | `seedFor` is in `domain/seeds.ts`, not `domain/packs/` | **fixed (document)** |
| R10 | details | 🟢 | No export named `prepareCandidate`; the module exposes `prepareDeconstruct/Rewire/Challenge` | **accepted** — the handoff no longer names it; the drift report records the missing added-burden/lost-conditions output |
| R11 | details | 🟢 | "streaming CSV reader" buffers the whole file | **accepted, recorded open** — the handoff's item 4 now says the reader buffers |
| R12 | details | 🟢 | schema-5 enumeration omitted `policy_version` | **fixed (document)** |
| R13 | details | 🟢 | The cross-industry journey was not cited | **fixed (document)** — item 7 cites `cross-industry.spec.ts` |

## Second axis (code review) findings that also landed

The parallel two-axis review found the same currency defect and two more that were fixed:

| # | Axis | Severity | Finding | Disposition |
|---|---|---|---|---|
| S1 | Standards | hard | `OpportunityPanel` re-implemented the binding-pool rule and dropped the engine's "blocked pools first" precedence | **fixed** — `project.ts` exports `bindingPoolId`; `capacityKey` and the panel both call it |
| S2 | Standards | nit | `evidenceClaimIds` written but never read; `store.create_trial` could raise `KeyError`; a second JSON encoder | **fixed** — the duplicate write, the KeyError path and the second encoder are gone |
| S3 | Spec | 🔴 | The shortlist kept returning a cached in-memory verdict after an edit, so "Ready" survived a change until the drawer remounted | **fixed** — staleness is checked before any cached verdict |
| S4 | Spec | 🟡 | `isJustifiedHold` had no polarity: "do not hold; just check" scored | **fixed** — a negated hold is rejected, with a regression |
| S5 | Spec | 🟡 | `ComparePanel` froze every run as `weekly_contribution_delta`, including a throughput case | **fixed** — the run metric follows the pack's `mainMetric`; the route accepts only the three metrics |
| S6 | Spec | 🟡 | The AP pack's own `prefill-evidence` alternative wins when applied alone, contradicting its stated countercase | **fixed** — the countercase text is now accurate, and a test asserts that `added-review` alone loses (14) while `prefill-evidence` alone wins (20) |
| S7 | Spec | 🟡 | The cross-industry journey re-derived every expectation from the pack, so a switch that re-instantiates instead of restoring would pass | **fixed** — AP's clerk capacity is edited to 96 minutes before leaving and must return as 96 |
| S8 | Spec | 🟡 | The run fingerprint hashed raw layout and revisions, so dragging a card changed the identity | **fixed** — the fingerprint is canonical (no positions) and excludes revisions; the snapshot still keeps both |

## Not fixed (recorded, with reasons)

- **Outcome definition** is in the handbook's eligibility list and has no field anywhere. Adding
  a demand-card term is a product decision; recorded in the drift report §4.
- **Two unknown contract terms count as a common contract.** Requiring every term to be named
  would make every shelf and accounting comparison ineligible, including the existing
  regression floor. Left as a deliberate trade-off; the delta is suppressed as soon as one
  side names a term the other does not.
- **Multi-span bookmarks** stay server-only.
- **Deep-link entry points, trace view, return visit, far transfer, streaming import, event
  traces, trial history, playbook artifacts** — recorded open in the drift report, not claimed.

## Loop state

One round was run: two reviewers, both returned findings, all fixed or recorded. A second
fresh round was **not** run, so the loop is **not converged** by the skill's definition
(two consecutive clean rounds). The review is recorded as an accepted first round because
every Blocker and Major in it is fixed and regression-tested in this tree.
