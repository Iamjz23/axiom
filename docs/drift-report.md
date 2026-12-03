# Drift report — 2026-12-02

Written because a prior status document asserted work that the code contradicts.
A status that claims DONE where the code has no implementation is the most
expensive kind of drift: it causes work to be skipped that was never done.

Method: for each claim, open the artifact the claim depends on and check it
exists and does what is described. Claims listed as *accurate* were checked too —
silence from this file means "not examined", so the clean list is part of the
result.

## Claims that were false

| Claim (source) | Reality at `89c1d3c` | Evidence |
| --- | --- | --- |
| M1.5 "autosave, restore, reconcile two devices" was built and exercised by hand | No draft persistence, no conflict surface, no history, no undo in the client | `apps/web/src/sync/draft_cache.ts` absent; `undo_command` appears only in `generated.ts` and server code |
| The ticket register's "built_but_unproven" wording implied working software | Four of seven M1 tickets had UI but no spec; M1.5 had neither | `docs/tickets/README.md` open-work section |
| `infra/ci/verify.sh` browser phase exercised anything | It ran `playwright test --grep @smoke`, and no spec carried that tag, so it passed while running zero tests | `infra/ci/verify.sh` history; fixed in `4b05c1d` |
| A word-started notebook could support an evidenced claim | Notebooks created from the home input had zero passages, so every claim was unsupported by construction | fixed in `f83b90e`; `POST /sources/packet` now attaches |

## Claims checked and accurate

| Claim | Evidence that it holds |
| --- | --- |
| Server undo is a guarded compensating command | `writer.py:551-608` — refuses unknown, already-undone, wrong-branch, or later-edited targets; restores prior content at `head+1` with reason `undo_restore` |
| Cursor-based reconnect exists and recovers from gaps | `sync/notebook_events.ts:56-101` — resumes from `model.seq`, refetches the range, falls back to a snapshot |
| The command writer is idempotent per `command_id` with payload hash | `writer.py` receipt lookup; `test_m0_3.py` runs six concurrent submitters to one receipt |
| Revisions are optimistic with `409 revision_conflict` | `test_m1_2_manual_outline.py` asserts the conflict and that the first writer's text survives |
| Containment is owned by the outline, not by typed edges | `test_m1_2_manual_outline.py::test_containment_cannot_be_created_as_a_typed_edge` |
| Evidence attachment is idempotent and rights-gated | `test_m4_2a_attach_packet.py` — 5 checks |
| The host launcher creates no console window | `test_host_windowless.py` asserts the flag constants by AST and enumerates console windows |
| CI gate covers contract drift, compile, tests, typecheck, unit, journeys | `infra/ci/verify.sh`; last run `CI OK` with 11 journeys |

## Known-good but unexercised by any test (not drift, but not proof)

- Canvas projection (M1.4): renders and pins survive reload, verified manually only.
- Accessibility (M1.6): keyboard outline navigation exists; no spec asserts it.
- Scope capture (M1.7): the command bar computes and shows a scope; no spec asserts
  the four scope kinds end to end.
- `hermes verify` cannot complete on this repo: its readiness phase boots the app
  successfully but the harness hangs in teardown. `infra/ci/verify.sh` is the gate
  that completes, and it covers the same ground.

## What this report did not examine

- The handoff's `evaluation/evaluator_only/` contents beyond confirming they are
  excluded from any candidate corpus.
- Retrieval quality (recall@5 and citation coverage): no labelled pack exists yet,
  so M4.6 is unstarted rather than drifted.
