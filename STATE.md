# Loop state - AXIOM v4 - 2026-12-11: verification pass, W8, W9 and drift remediation

**Pause:** false
**Pattern:** verification pass / fix queue (W8, W9, 2026-12-11 remediation)
**Last updated:** 2026-12-12

The historical checkpoint below was written before the full-handbook verification passes.
The 2026-12-10 pass (`docs/v4/2026-12-10_DRIFT_REPORT.md`, `docs/v4/reviews/drift-2026-12-10-verify-{a,b,c}.md`)
found gaps fixed in W8a-W8h (`docs/v4/V4-WORK-QUEUE.md`). The 2026-12-11 handbook verification
(`docs/v4/2026-12-11_DRIFT_REPORT.md`, `docs/v4/reviews/egm-loop-2026-12-11-r1.md`) then audited
the full tree against `docs/v4/HUMAN-GATED-TASKS-GUIDE.md` and the implementation handbook, and
resolved its confirmed Blockers and Majors (schema **39** with migration `039_ai_runs_actions_and_offer_currency.sql`,
paired-eval abstention/stub-case/budget fixes, historical `as_of` cutoff on cohort reports, routed
observed-case UI, trailing shared-step reunion, `uses_resource` pool fallback, and field-form fixes).

**UI close recorded:** `docs/v4/restore-drill-ui.json` is the single authority for the browser UI-close commit and input digest (re-recorded with `AXIOM_DRILL_RECORD=1` before the final gate after every change to server, web source, lockfiles, or drill spec). The W8 EGM review loop ran rounds 1-5 and stopped at its cap (`docs/v4/reviews/egm-loop-w8-r*.md`).

**W9 (field-recording forms, schema 38 -> 39):** forms that close guide gaps (first-day assessment and pretest links, clock times, learner confidence, commercial artifact form, typed trial measurements, usability artifact link; migration `038_field_clock_confidence.sql`, followed by schema `039_ai_runs_actions_and_offer_currency.sql`). The human-gated tasks are still open; `docs/v4/HUMAN-GATED-TASKS-GUIDE.md` is the solo beginner guide.

**Final gate and mutation sweep:** read `docs/v4/gate-receipt.json` and `docs/v4/mutation-receipt.json` directly as the sole authorities for the current release commit, schema version, and counts (historical W9 baseline at `05d12c7` had 232/232 browser journeys and 278/278 mutants before 2026-12-11 remediation). **Still pending: only the external/human-gated list below.**

---

# Loop state - AXIOM v4 (handbook 2026-12-08) - Historical checkpoint 2026-12-10

**Pause:** false
**Pattern:** handbook-sequence / wave completion
**Last updated:** 2026-12-10

## Final receipt

- Gate: `docs/v4/gate-receipt.json` is **CI OK** at commit `05d12c765f8d`, `dirty=false`, 553
  inputs, digest `5154f30880817b2153f91fb68a967873c72e114cfb9232545bd0d3758844c720`: 42 engine, 862 Python + 21 subtests,
  941 web unit, 232 browser journeys (0 failed); bundle 1,346.85 kB (393.71 gzip); schema 38; release 4.0.0.
- Mutation: `docs/v4/mutation-receipt.json` at `05d12c765f8d` — **278/278** real cases caught, three no-op
  controls (`CONTROL-no-op`, `-receipt`, `-web`) not caught, merged from four shards with exact case coverage. Credit requires the
  runner's own failing test name to contain the intended test.
- Reviews: `docs/v4/reviews/waves-1-2-review.md` (rounds 1–7, clean),
  `wave3-goldfish-round1.md` (3 P1 fixed), `w4a-goldfish-round1.md` +
  `w4a-a11y-round1.md` (fixed), `waves-4c-7-goldfish.md` (5 P1 + 4 P2 fixed),
  `loop-verifier-final.md` (independent verdict).
- Open external gates: M2.1/M2.4 operator session, M7.2/M7.3 learner studies, M8.1/M8.2
  buyer/hiring evidence, a screen-reader user, the live hosted provider, and the real UCI/BPI/
  O*NET files. The qualification page separates those from the engineering pass.

---

**Pause:** false
**Pattern:** handbook-sequence / handoff-cap
**Last updated:** 2026-12-07

## Release receipt

**`docs/v4/gate-receipt.json`** is written by the gate itself (`infra/ci/receipt.mjs`) on every
run: code commit, working-input digest, dirty flag **and the basis for it**, every test count,
**the credential state the gate ran under**, browser and build identity, elapsed time, latency
percentiles, the gate's own exit code and the known omissions.

**This file no longer copies the numbers.** It carried a stale snapshot (17 engine / 102 Python /
112 web unit / 66 journeys / 690.9 kB / 148 inputs) while the receipt already recorded a larger
run, which is exactly the competing-totals problem the handbook's "release record repair" was
meant to end. Read the receipt for counts; it is the only authority.

Two rules the receipt now enforces, because the 2026-12-07 review proved the old one could lie:

- `result` comes from the gate's own exit code plus any "N failed" in the transcript, never from
  the mere presence of counts. A failure writes `gate-receipt.json.failed.json` and deletes any
  publishable receipt, so a broken run cannot be committed as a release.
- `dirty` excludes only the receipt this script writes, and says so in `code.dirty_basis`.

Transcript: `docs/v4/gate-latest.log` (ignored by git). The 2026-12-06 transcript is preserved as
`docs/v4/gate-final.log`.

## Handbook sequence (docs/v4/HANDOFF.md)

- [x] 1 · Stabilize the decision boundary (six P1 + the P2 units/currency/predict/shortlist items).
- [x] 2 · Publish the pack contract (manifest, instantiation, registry, adapter, case contract).
- [x] 3 · Scenario library, case brief, active-case predictions, branch currency.
- [x] 4 · Import preview/commit (schema 2), bookmarked evidence spans.
- [x] 5 · `evaluateCandidate` shortlist (contribution, minutes and throughput) + frozen runs (schema 3/5).
- [x] 6 · Field trials (schema 4) + case-specific transfer key.
- [x] 7 · Eight playbooks through one manifest, each with its limits declared.
- [ ] 8 · Retrieval, held-out evaluation suite, usage ledger. **Live provider unexercised by the
      gate**; the 2026-12-07 smoke is operator-reported and not reproducible from this checkout.

## What the 2026-12-07 round changed

Each item has a regression through its normal entry point; see
`docs/v4/2026-12-07_DRIFT_REPORT.md` for the full finding list.

- The shortlist can rank a throughput contract, so the AP case loses at 42 reviewer minutes,
  ties at 45 and wins at 48 — the handbook's own acceptance row, now in the browser.
- A stored shortlist verdict is bound to the revisions it used and goes stale after an edit.
- A decisive claim can be named, and Ready no longer claims a review that never happened.
- Comparison eligibility includes unit of work, observation period, committed load and the
  quality floor, and prints no delta when those differ.
- A frozen decision run keeps both canonical snapshots, its contract, case set, evidence
  manifest and a fingerprint (schema 5 + migration 005 + preservation test).
- The canvas card reads the branch currency instead of a literal CAD.
- The handoff drill keys the authority (owner, else the step's gate reviewer) and accepts any
  justified hold.
- Every pack declares what it does not model; the case brief shows the artifact, exception,
  rival, reversing observation and limits.
- The gate writes a machine-readable receipt, and the traced latency run exists.
- A Goldfish review round (two fresh-context reviewers) and a two-axis code review both
  reported; every Blocker and Major is fixed and regression-tested
  (`docs/v4/goldfish_review_report.md`).

## Watchlist (open, recorded — not claimed)

- `docs/v4/2026-12-07_DRIFT_REPORT.md` lists the remaining divergence: three named entry
  points, a "Trace one case" view, the return-visit screen, far transfer across sectors,
  streaming import with cancellation, event traces and claim previews, trial observation
  history, the AP exception register and disposition memo, elapsed-time fields, and the
  human-gated usability and field-usefulness records.
- M9 / T20-T21 (real posting, human answer) remain human-gated.
- Hosted provider: the OpenCode Go adapter runs `deepseek-v4.1-flash` at `reasoning_effort:
  max`. A measured live smoke on 2026-12-07 validated all five actions (12–59 s, $0.0013–$0.0060
  each) and the app path settled the gateway's own `list_cost` (5,241 micro-USD) instead of the
  reservation. The key was supplied ad hoc and is **not stored** in the repo; a hosted release
  default is still not enabled and no spending guarantee is published.
- The real UCI workbook is not in the workspace; the fixture reproduces its basket shape.

## Exit condition

Sequence items closed or recorded as human/external limits; full gate CI OK with a current
receipt; drift report and verifier record written.