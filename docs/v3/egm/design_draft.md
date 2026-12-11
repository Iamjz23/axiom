# AXIOM v3 gap-closure design

* **Author:** Iamjz23
* **Date:** 2026-12-05
* **Status:** approved for automatic execution by standing user instruction

## The Problem

The shipped v3 proves the engine, persistence, evidence anchors, forks, drills, exports and
five-action boundary. A handbook audit still finds product surfaces that are described but not
present: only one practice family, no lens control, no four-tab evidence drawer, no
low/base/high comparison, no candidate cases and no UI path for a new source version. Without
them the "M1–M8 closed" claim is broader than the product.

## Overview

This change adds those surfaces as thin layers over the existing store, engine and API. It does
not change the economic engine, the SQLite schema, the five-action contracts or the release
claim. Every addition is observable in the browser and has a unit or journey proof.

## Goals

* A person can practice capacity, accountable handoff and missing-input decisions.
* A person can switch business/role/workflow lenses without changing the graph.
* The inspector exposes How it works / Inputs / Evidence / Practice for the selected card.
* Compare can evaluate both saved branches at low, base and high volume.
* An opportunity candidate can record low/base/high cases.
* A source can be versioned from the drawer; old text stays immutable.

## Non-Goals

* No hosted model, no new dependency, no schema migration.
* No claim that M9 was run. The rehearsal record stays visibly unfilled.

## Technical Plan

```
mastery.ts ── family item + key ──> DrillPanel (family switch)
seeds/types ── lens view ─────────> Card + header control
blueprint store ── lens, candidates -> Inspector tabs / OpportunityPanel
compare.ts ── sideOf(units) ──────> ComparePanel sensitivity selector
SourcesDrawer ── addSource(source_key) -> new immutable version
```

The graph document is unchanged except the candidate `cases` field, which the existing strict
`CandidateIn` model accepts after a small schema addition. No migration is needed: old rows
without cases load with nulls.

## Alternatives Considered

* Separate practice store per family: rejected; the existing `drill_attempts` rows already carry
  `family` and `input_fingerprint`.
* Persist lenses in the branch: rejected; a lens is a reading mode, not evidence.
* Put evidence in a second drawer: rejected; the handbook names four tabs inside one drawer.

## Detailed Implementation

| File | Change | Why |
|---|---|---|
| `web/src/domain/mastery.ts` | Add `family` parameter, three item builders, generic two-check scoring | T09/T16 require three decision families |
| `web/src/panels/DrillPanel.tsx` | Family selector and family-specific answer labels | Make the three families usable |
| `web/src/state/blueprint.ts` | Add `lens` state and setter | T11 lens control, view-only |
| `web/src/canvas/Card.tsx` | Render a lens-specific line | The lens must change what a card says |
| `web/src/screens/Blueprint.tsx` | Lens control, pass projection/attempts into Inspector | Wire the view |
| `web/src/screens/Blueprint.tsx` (Inspector) | Four tabs; Inputs keeps existing fields, Evidence lists linked cards, Practice shows mastery | T07/T09 surface |
| `web/src/domain/compare.ts` | `sensitivity()` evaluates left/right at three volumes | T08 low/base/high |
| `web/src/panels/ComparePanel.tsx` | Case selector and three result rows | Make sensitivity usable |
| `web/src/domain/types.ts`, `api/axiom/graph.py` | Candidate `cases` object | Handbook candidate contract |
| `web/src/panels/OpportunityPanel.tsx` | Three case inputs and display | Store the sensitivity cases |
| `web/src/api/client.ts`, `web/src/panels/SourcesDrawer.tsx` | `source_key` on add, New version action | T07 immutable source versions |
| `web/tests/unit/mastery.test.ts` etc. | New family, lens, sensitivity and candidate tests | Prove the surfaces |
| `tests/e2e/inspector.spec.ts` | One journey across lens, tabs, source version | Prove the product path |

## Risks

* The Inspector refactor could hide an existing field. Mitigation: keep the Inputs tab body
  byte-for-byte in behavior and assert the existing `field-*` ids in a journey.
* Sensitivity can imply a probability. Mitigation: the UI says these are sampled scenarios, not
  probabilities, and the comparable-delta rule still applies.

## Rollback

Every change is view/contract-local. Reverting the commit returns the previous M8 surface; the
database is unchanged apart from optional candidate `cases` values.
