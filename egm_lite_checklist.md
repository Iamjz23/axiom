# EGM Lite checklist - AXIOM v3 gap closure

**Task:** close the machine-verifiable handbook surfaces that the drift audit found missing.
**Baseline:** branch `v3`, commit `0ab4a70`, clean tree.
**Authorization:** the user explicitly asked for an automatic, non-stop EGM workflow; every
"halt for user" gate in the skills is pre-authorized and executed in order without waiting.
**Status:** complete. Full gate `CI OK`.

## Targets

- [x] Add three practice families to `web/src/domain/mastery.ts`: capacity, accountable handoff,
  missing input. Fingerprint includes the family; both phases still required.
- [x] Add a family selector and family-specific answer labels to `web/src/panels/DrillPanel.tsx`.
- [x] Add a view-only `lens` to `web/src/state/blueprint.ts` and a lens line to `Card.tsx`, with
  a business/role/workflow control in the header.
- [x] Replace the Inspector body with four tabs: How it works, Inputs, Evidence, Practice. Keep
  every existing `field-*` control under Inputs. Evidence lists linked evidence cards; Practice
  shows the current family's mastery and opens the drill.
- [x] Add `sensitivity()` to `web/src/domain/compare.ts` and a low/base/high table to
  `ComparePanel.tsx`; keep the comparable-delta guard.
- [x] Add `cases: {low, base, high}` plus payer, owner, burden and discriminating-test fields to
  candidate records in `types.ts`, `graph.py`, `OpportunityPanel.tsx`; Ready needs a positive
  base case, an owner, a stop rule and an available sample.
- [x] Add `source_key` to the source API client and a **New version** action in
  `SourcesDrawer.tsx`; old versions remain listed and immutable.
- [x] Add unit tests for the three families, sensitivity, field-log conversion and candidate
  cases.
- [x] Add browser journeys for lens, inspector tabs, new source version, sensitivity, keyboard
  slider and stale-preview refusal.
- [x] Run `infra/ci/verify.sh`, run the Goldfish diff review, resolve findings, write
  `docs/v3/DRIFT_REPORT.md`, and commit.

## Deferred empirical tests

- **M9 human rehearsal** - cannot be run by the agent; the record stays empty.
- **Hosted provider** - no key; fixture mode is the release path.

## Unverified blind-spot risks

- [⚠️ UNVERIFIED] Real browser paint budget on other hardware; only this laptop measured.
- [⏳ ACK] No real operator or buyer has validated the accounting case; all sources synthetic.

### 🔍 Assumption Lifecycle Legend
- `[⚠️ UNVERIFIED]`: evidence outside the readable workspace.
- `[⏳ ACK]`: acknowledged assumption with an empirical test scheduled.
