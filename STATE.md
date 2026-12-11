# Loop state - AXIOM v4 - 2026-12-10 (session 2): verification pass and W8

**Pause:** false
**Pattern:** verification pass / fix queue (W8)
**Last updated:** 2026-12-10 (session 2)

The engineering "CLOSED" statement below was written before a full-handbook verification pass.
That pass (`docs/v4/2026-12-10_DRIFT_REPORT.md`, `docs/v4/reviews/drift-2026-12-10-verify-{a,b,c}.md`)
found gaps the closure had missed, and W8a-W8h (the queue at the bottom of the drift report;
commits in `docs/v4/V4-WORK-QUEUE.md`) fix them on `v4-completion`: server-resolved evidence
manifests, routed release gates, a durable protocol UI, stress patches that can fail, legacy
amounts and synthetic labels, event-dated cash (schema 37), the six-step restore drill and perf
probe, and the W8h record repair (generated evaluation measures with real denominators, paired
evaluation over all eight served skills, the transfer-change form, stale counts removed).

**UI close recorded:** `docs/v4/restore-drill-ui.json` was re-recorded at `5133946` with input digest `6df913d88fb1d1873c3259a593b71e7efa035f8cbdb25ecf31dc0f047182090f` (redo it after any later change to the server, web source or lockfiles). The W8 EGM review loop ran rounds 1-5 and stopped at its cap (`docs/v4/reviews/egm-loop-w8-r*.md`).

**Pending (the orchestrator runs these next):** the final gate
(`docs/v4/gate-receipt.json`) and the mutation sweep (`docs/v4/mutation-receipt.json`; its case ids
now include the `M2.1-*` to `DATA1-*` rename), plus the external/human-gated list below. Until then the receipt
numbers in the 2026-12-10 section below describe commit `f5046a5`, not the current tree, and
this file asserts no current counts: read the two receipts. The human/external gates are
unchanged.

---

# Loop state - AXIOM v4 (handbook 2026-12-08) - CLOSED 2026-12-10

**Pause:** false
**Pattern:** handbook-sequence / wave completion
**Last updated:** 2026-12-10

## Final receipt

- Gate: `docs/v4/gate-receipt.json` is **CI OK** at commit `f5046a5`, `dirty=false`, 499
  inputs, digest `d105cb14…`: 36 engine, 720 Python + 21 subtests, 805 web unit,
  196 browser journeys; bundle 1,229.01 kB (358.94 gzip); schema 35; release 4.0.0.
- Mutation: `docs/v4/mutation-receipt.json` — **236/236** real cases caught, three no-op
  controls not caught, merged from four shards with exact case coverage. Credit requires the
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