# Loop state - AXIOM v4 (handbook 2026-12-06)

**Pause:** false
**Pattern:** handbook-sequence / handoff-cap
**Last updated:** 2026-12-07

## Release receipt

**`docs/v4/gate-receipt.json`** is written by the gate itself (`infra/ci/receipt.mjs`) on every
run: code commit, working-input digest, dirty flag, every test count, browser and build
identity, elapsed time, latency percentiles and the known omissions. The current run:

- **CI OK** — 17 engine, 102 Python (+21 subtests), 112 web unit, **66 browser journeys**,
  production build 690.9 kB (206.6 kB gzip), elapsed 122 s on a 20-core laptop at 1440×900.
- 148 gate inputs (dirty tree on `0d902bb`); the digest is in the receipt. Documentation is
  excluded from the digest, so writing up a result cannot change the identity of the tree that
  produced it.
- 40-node marked edits: p95 17.6 ms (limit 50).
- Traced run with Compare open: first painted frame p95 18.1 ms, 0 overruns. Continuous drag:
  painted p95 7.3 ms, and the final drag value survives a reload.

Transcript: `docs/v4/gate-latest.log`. The 2026-12-06 transcript is preserved as
`docs/v4/gate-final.log`.

## Handbook sequence (docs/v4/HANDOFF.md)

- [x] 1 · Stabilize the decision boundary (six P1 + the P2 units/currency/predict/shortlist items).
- [x] 2 · Publish the pack contract (manifest, instantiation, registry, adapter, case contract).
- [x] 3 · Scenario library, case brief, active-case predictions, branch currency.
- [x] 4 · Import preview/commit (schema 2), bookmarked evidence spans.
- [x] 5 · `evaluateCandidate` shortlist (contribution, minutes and throughput) + frozen runs (schema 3/5).
- [x] 6 · Field trials (schema 4) + case-specific transfer key.
- [x] 7 · Eight playbooks through one manifest, each with its limits declared.
- [x] 8 · Retrieval, held-out evaluation suite, usage ledger. **Live provider unexercised.**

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
