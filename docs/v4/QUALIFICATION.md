# AXIOM v4 — qualification, scope and open claims (2026-12-12)

This page separates four things the handbook insists on: an **offline gate pass**,
a **public-dataset qualification**, a **live-model qualification** and **field
validation**. A green gate is only the first. The external-use gate is **closed**
until a real operator decision and its evidence exist (M8.1), and a simulated pass
cannot close it.

## By capability and cohort

| Capability | Offline gate | Public dataset | Live model | Field / cohort |
|---|---|---|---|---|
| Serial arithmetic (contribution, capacity) | passed (engine + web unit) | synthetic packs only | not applicable | operator replay: not run |
| Routed week (split, hold, ledger) | passed (engine suite) | synthetic | not applicable | live trial: **not run** |
| Import, row dispositions, trace | passed (Python suite) | the published UCI file is not in this workspace; the fixture is synthetic | not applicable | operator import: not run |
| Eight AI actions | passed (fixture + offline template) | not run | **hosted smoke not run** (authorized-only) | operator use: not run |
| Stress library and failure loop | passed (web unit) | synthetic | not applicable | not run |
| Trials and observations | passed (store + journeys) | synthetic and operator-replay rows | not applicable | **live trial: not run** |
| Outcomes lookup / transfer | passed (store) | synthetic patterns | not applicable | cross-company use: not run |
| Assessments and return visits | passed (store + journey) | synthetic | not applicable | first-day study and retention: **not run** |
| Release drills | passed: restore drill in the gate (populated v1 and v13 → current, pre-upgrade row snapshots, backup → restore, pre-upgrade rollback, forced interruption, newer-than-supported refusal), replay contract, migration tests, release fixtures | — | — | a new worker can rerun the gate commands |
| Intent and return screen (UX-01) | passed (API + journeys) | synthetic | not applicable | operator first-day use: not run |
| Assistive navigation (UX-07) | passed: keyboard, 360/900/1366 px, 200% zoom, forced colours and reduced motion | — | — | screen-reader user: **not run** |
| Destination artifacts (UX-10) | passed (unit + download/print journeys) | synthetic | not applicable | buyer/interviewer review: not run |
| Non-builder usability (UX-11) | form + assistive/journey checks passed (expert review solo proxy on `34e991a`) | synthetic | not applicable | 3 non-builder participants & cold-start self-test: **not run** |
| Import depth and object grain (DATA-1/3) | passed (Python + journeys) | UCI/BPI/ONET recipes are pinned scripts; the real datasets are not in the workspace | not applicable | operator file refresh: not run |
| Skill registry and evaluation corpora (AI-1/EVAL) | passed (fixture + offline template, paired table) | held-out fixture corpus | **hosted smoke not run** | independent human review: not run |

## Open claims

- **No claim of achieved savings**, throughput improvement, or industry mastery.
- **No claim of learning, retention or transfer.** M7.2/M7.3 were not run.
- **No paid pilot, buyer receipt or hiring outcome.** M8.1/M8.2 were not run, so
  the external-use gate remains closed.
- The AP comparison is a worked example on synthetic cases; its "old route" is a
  recorded baseline, not field data.
- The AI actions were exercised through the fixture adapter and the offline
  template; the hosted smoke was not authorized or run.

## What is rehearsed by the gate

- **Restore:** `scripts/restore_drill.py` builds a populated v1 notebook and a
  populated schema-13 notebook, migrates both, snapshots every pre-upgrade row
  (value for value, on the columns it had), backs up, restores and re-checks the
  snapshots, forces a failed migration on a disposable copy, refuses a
  newer-than-supported file and rolls the pre-upgrade copy back. The gate runs it
  before the browser journeys.
- **Replay:** `infra/replay/replay.test.mjs` proves the stored run replays to its
  recorded semantic output; a mismatch is reported, not smoothed.
- **Rollback:** the drill copies the v13 file before the upgrade, restores that
  copy and checks schema 13, its rows and integrity — rehearsed, not asserted. A
  graph edit is undone in the client and a branch revision is the server-side
  history.
- **Refuted results:** a trial that refutes the model keeps its failure and any
  disputed review in the record; there is no delete path
  (`test_a_refuted_trial_stays_in_the_release_record`).

## Human work still open

| Ticket | What it needs |
|---|---|
| M2.1 / M2.4 decision interview | an AP operator’s ordinary release, difficult hold, override owner, artifacts and a contrary case; two accounts of one exception |
| M8.1 field-use qualification | a dated operator decision on a real case, including a refusal |
| M8.2 destination-specific proof | buyer receipt, operator measurement or hiring reviewer evidence |
| M7.2 first-day study | a practitioner-prepared unseen exception and an unaided explanation |
| M7.3 retention and transfer | a delayed revisit and a blind transfer case |
| UX-11 non-builder usability | 3 outside participants (operator, learner, buyer/hiring reviewer) plus screen-reader walkthrough and Day 8+ cold-start self-test baseline |

Until those exist, this release is a **qualified engineering artifact**, not a
validated commercial or learning result.
