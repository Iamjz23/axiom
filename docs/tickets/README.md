# Ticket closures

One file per closed ticket. A ticket is closed only when its acceptance command
ran on the final tree and its artifact exists. Numbers below are from real runs
on this host, not estimates.

| Ticket | State | Evidence |
| --- | --- | --- |
| M0.1 | done | `pytest tests/acceptance/test_m0_1.py` — 5 passed |
| M0.2 | done | `pytest tests/acceptance/test_m0_2.py` — 6 passed; contract drift check |
| M0.3 | done | `pytest tests/acceptance/test_m0_3.py` — 7 passed (real concurrency) |
| M0.4 | done | `pytest tests/acceptance/test_m0_4.py` — 7 passed |
| M0.5 | done | `pytest tests/acceptance/test_m0_5.py` — 5 passed |
| M1.1 | done | `playwright test tests/e2e/notebook_lifecycle.spec.ts` — 3 passed (desktop) |
| M1.3 | done | `playwright test tests/e2e/mobile_reader.spec.ts` — 3 passed (phone) |
| M1.2 | done | `playwright test tests/e2e/manual_outline.spec.ts` — 2 passed (desktop) |
| M1.5 | done | wave-a: `autosave.spec.ts` 3 + `outbox.spec.ts` 2 + 5 unit suites + `test_m1_5_sync.py` 5 |
| M1.4 | done | `playwright test tests/e2e/canvas_projection.spec.ts` — 4 passed (desktop) |
| M1.6 | done | `playwright test tests/e2e/workspace_accessibility.spec.ts` — 6 passed, 0 skipped; `workspace_profile.spec.ts` — 2 passed. The earlier `test.fixme` was removed once the real cause (a `?node=` re-select loop, not React timing) was fixed. |
| M2.1 | done | `pytest tests/acceptance/test_m2_1.py` — 8 passed |
| M2.2 | done | `pytest tests/acceptance/test_m2_2.py` — 5 passed |
| M2.3 | done | `pytest tests/acceptance/test_m2_3.py` — 7 passed |
| M2.4 | done | `pytest tests/acceptance/test_m2_4.py` — 6 passed |
| M2.5 | done | `pytest tests/acceptance/test_m2_5.py` — 6 passed |
| M2.6 | done (replay) / **blocked** (hosted) | `accounting_journey.spec.ts` 4 passed; `blueprint_profile.spec.ts` 1; `fork_branch.spec.ts` 1; `run_cancel.spec.ts` 1. Hosted smoke exits 2 BLOCKED: no credential, nothing attempted. |
| M3.1 | done | `pytest tests/acceptance/test_m3_1.py` — 10 passed (real PostgreSQL, concurrent writer); `pnpm --filter web test` — 43 passed (10 cursor cases). |
| M3.2 | done | `pytest tests/acceptance/test_m3_2.py` — 10 passed; `pnpm --filter web test` — 82 passed (39 new: merge, resolution, cache purge, refusal taxonomy); `offline_conflict.spec.ts` 6 + `offline_conflict_phone.spec.ts` 1 (both projects). |
| M3.5 | **machine half done / human half pending** | `alpha_recovery.spec.ts` — 1 passed (two contexts: laptop + Pixel 7, own storage each; offline edit → conflict → merge → graph agreement → isolation → cancellation). `infra/ci/verify.sh` — CI OK, 53 journeys; 138 Python acceptance. Requires a human session before the ticket closes; see `docs/releases/alpha.md` and `evals/usability/alpha_script.md`. **Nothing in the register's PASS state covers the usability clause.** |
| M4.1 | done | `pytest tests/acceptance/test_m4_1.py` — 11 passed (3 consecutive runs); acceptance suite 149 passed; `generate.py --check` clean; `verify.sh` prints CI OK, 53 journeys. Migration is `006_source_lifecycle.sql`, not the handbook's `004_sources.sql` (004 and 005 were already applied). |
| M4.3 | done | `pytest tests/acceptance/test_m4_3.py` — 13 passed; acceptance suite 178 passed; `generate.py --check` clean; `evidence_grounding.spec.ts` 1 passed desktop + phone; `verify.sh` prints CI OK. Migration is `007_evidence_grounding.sql`. Protection had no representation before this ticket; `protected_notes` is the minimum that makes "a protected note remains intact" testable. |
| Host guard | done | `pytest tests/acceptance/test_host_windowless.py` — 3 passed |
| Web reducer | done | `pnpm --filter web test` — 8 passed |

## M0.1 — development workspace

Artifact: `pnpm-workspace.yaml`, `services/api/pyproject.toml` (pinned FastAPI,
psycopg, pydantic, Python 3.12), `infra/scripts/pg.py` + `pg.sh`,
`docs/quickstart.md`, `.env.example`.
Proved: migrations apply to an empty database and are idempotent; `/healthz`
reports readiness with no model credential; manual/replay mode works with no key;
no secret appears in any client source file.

## M0.2 — frozen contract

Artifact: `packages/contracts/openapi.json`, `generate.py`, `examples/`,
`apps/web/src/api/generated.ts`.
Proved: every contract example validates against its schema (5 schema examples,
4 request bodies); the Python models parse the contract's own `Command` example;
an unknown operation kind, a bad UUID and a stale revision each fail with the
documented code; CI fails on generated-client drift.

## M0.3 — transactional writer

Artifact: `storage/writer.py`, `storage/migrations/001_core.sql`.
Proved with six concurrent submitters on one command id: one receipt, one
sequence, one event. A changed payload for the same key is `idempotency_mismatch`.
A half-valid batch leaves zero version rows. Provenance (`actor_id`,
`actor_kind`, `origin`, `reason`, `command_id`, `committed_seq`) is recorded on
every write, and the outbox row is created in the same transaction.

## M0.4 — identity and isolation

Artifact: `api/auth.py`, `storage/access.py`, `.env.example`.
Proved: a second account with known ids gets `not_found` with no title, source,
event or stream; unknown and foreign ids are byte-identical responses; an expired
session cannot read or subscribe; a mutation without the session-bound token is
refused even with a valid cookie; the development fixture is code-disabled
outside development; the worker credential is a separate secret.

## M0.5 — CI and release harness

Artifact: `infra/ci/verify.sh`, `evals/harness/manifest.json`, `docs/adr/0001-hosted.md`.
Proved: the gate script names every stage; editing a generated file makes
`--check` fail; the candidate corpus contains no evaluator key file; two runs of
the same operations normalize to identical state with UUIDs and timestamps
masked.

## M2.1 — Accounting case file

Artifact: `evals/cases/accounting/{case,source_pack,expected}.json`,
`packages/contracts/fixtures/accounting_blueprint.json`.
Proved: all 14 passages land exactly on their declared character offsets and
line locators; mutating one quote breaks the integrity check; the blueprint
fixture carries the expected type counts and keeps both rival explanations as
hypotheses; replay emits the same operations twice.

## M2.2 — blueprint through two adapters

Artifact: `runs/blueprint` path, `providers/{replay,hosted,registry}.py`.
Proved: replay commits 9 nodes and 5 typed edges in one ordered batch; a second
pass over a terminal run writes nothing; an invalid edge from a provider commits
nothing and pauses the run with `validation_failed`; a hosted run with no
credential fails as `failed/unavailable` with no replay substitution; provider,
call count and charge are recorded on the run.

## M2.3 — source → passage → claim

Artifact: `research/{sources,evidence,passage_search}.py`, `api/routes_sources.py`.
Proved: a citation resolves to the exact quote, line locator, version, rights and
digest; a wrong source version or an unknown passage is rejected at the write
boundary; restricting rights turns existing citations into visible `unavailable`
rather than wrong ones; a tampered passage fails mechanically; a second notebook
cannot read the passage or find it by search.

## M4.1 — versioned sources and passage anchors

Artifact: `storage/migrations/006_source_lifecycle.sql`,
`packages/contracts/source.schema.json`, `research/{sources,evidence}.py`,
`tests/acceptance/test_m4_1.py`.

The handbook named `004_sources.sql`; 004 (`runs_created_seq`) and 005
(`object_placements`) were already applied, so the migration is 006 and no
existing number was touched.

Proved: re-importing identical bytes returns the same revision, leaves one row and
keeps its `captured_at`; changed bytes create revision 2 with its **own** passage
ids (before this, revision 2 inherited revision 1's ids, `ON CONFLICT DO NOTHING`
discarded every anchor, and the new revision was stored with no citable passage at
all). A claim pinned at revision 1 still resolves its exact original quote after
revision 2 supersedes it, with `lifecycle=superseded` and `superseded_by=2`
reported on the source. Revoked rights and deletion produce typed refusals
(`rights_revoked`, `source_deleted`) with no quote and no provenance leak; an
`unavailable` origin still displays the capture for an existing claim but refuses
to admit a **new** citation to it. A second workspace cannot enumerate sources,
search, or open a passage id (and regains exactly that much when `notebook_access`
is granted, and loses it when access is revoked). Export carries the lifecycle, and
an archive written before 006 still imports with supersession re-derived. The JSON
Schema artifact validates a real database document and its lifecycle enum is
compared with the enum PostgreSQL enforces.

## M2.4 — expand and challenge

Artifact: `reasoning` path via replay provider, `notebook/command_bar.tsx`,
`notebook/node_inspector.tsx`.
Proved: a challenge targets the submitted id and revision while another node is
selected; the proposal keeps both mechanisms, cites the portal extract and names
the file-to-packet check; the human's original wording is untouched at revision
1; a worker may never `edit_node` directly.

## M2.5 — fork, cancel, resume

Artifact: `notebooks/branches.py`, `orchestration/runs.py`, `api/routes_runs.py`.
Proved: a fork pins the projection with the same logical ids and the baseline
keeps its own revisions; accept moves 2→3 and undo is refused once a later edit
moved the target (`undo_conflict`, both versions readable); a cancelled run's
stale worker is refused by fence and generation, and its reservation is released
rather than charged; resume creates a linked run with its own budget.

## M3.1 — cursor replay

Artifact: `api/events.py` (replay service + `ClientGraph` reference reducer),
`storage/snapshots.py` (snapshot cut at a sequence + normalization oracle),
`apps/web/src/sync/event_cursor.ts`, `migrations/004_runs_created_seq.sql`.
Proved: a captured window replayed after a snapshot normalizes to a fresh
snapshot even when frames are duplicated, dropped or reordered — duplicates are
no-ops, a gap stops application at the last contiguous sequence, and the refetch
from that cursor converges. A subscriber reading before COMMIT sees the previous
state, and after COMMIT sees the whole commit; paging while a writer publishes
never yields a page that starts past `cursor + 1` or a head below its last event.
Heartbeats and run-progress frames carry no `id` and never consume a sequence;
the real SSE route resumes from `Last-Event-ID` (which wins over `?after`); a
cursor below the retention floor answers `410 cursor_expired` with a
`recovery_action` naming the snapshot, and a cursor exactly at `floor - 1` still
resumes. Snapshots cut before a delete still contain the object, and one cut
before a run excludes the run.

## M3.2 — offline persistence and conflict resolution

Artifact: `apps/web/src/sync/conflict_sheet.tsx` (the sheet + a real line-level
three-way merge), `sync/conflict_resolution.ts` (what each choice sends),
`sync/cache.ts` (the sign-out purge, and the single description of a storage
failure), and the extended `sync/outbox.ts` / `sync/draft_cache.ts`.

Proved, server side (`test_m3_2.py`): a queued edit replayed with its original
`command_id` applies exactly once even when delivered twice; an edit whose
precondition moved is a 409 naming the target and `current_revision`, and leaves
no revision, event, receipt or sequence behind; a refused command id can be
reused once corrected; merging against the freshly read revision is accepted and
both texts remain in history; forking at the sequence the reader held keeps the
parent's accepted revision and writes the phone's text on the new branch with the
same object id; a payload refusal is a different code from a conflict and a 401
is distinct from both; a second account cannot replay a queued command into the
notebook. Signing out revokes the session, so a stale cookie can neither read the
notebook nor replay a queue.

Proved, browser side (`offline_conflict.spec.ts`, `offline_conflict_phone.spec.ts`):
an offline edit on a phone and an online edit from another device both survive
reconnection — if the preconditions still hold it applies, and if they do not the
person gets a sheet, not an error string, with their own words on screen and all
three choices wired to real writes. Deferring keeps the blocked entry on disk;
storage denial and quota exhaustion are reported while typing, with different
advice for each; signing out leaves no `axiom:draft:*` or `axiom:outbox:*` key
but keeps `axiom.device_id` because layout rows are keyed by it.

The phone sheet gained the editor it never had. Before this ticket the sheet was
a reader, so "a phone offline edit" was not merely unproven but impossible.

## M1.2 — manual outline and relationships

Artifact: `apps/web/src/notebook/node_editor.tsx`, the `addNode`/`editNode`/
`connect` writers in `workspace.tsx`, `tests/e2e/manual_outline.spec.ts`,
`services/api/tests/acceptance/test_m1_2_manual_outline.py`.
Proved: a human adds a note (recorded with `actor_kind=owner` and status
`unknown`), renames it so the revision advances, and connects two objects with a
typed relation whose direction is preserved. Nesting a node uses `move_outline`
and never becomes a `contains` edge, so the tree has one source of truth; the
API refuses `connect_nodes(contains)` and names the supported path. Reparenting a
node into its own subtree is refused with "cannot place a node inside its own
subtree" and nothing moves. An edit against a stale revision is `409
revision_conflict`, and a batch with one bad operation writes nothing.

## Host guard — no console windows

Artifact: `infra/scripts/pg.py`, `pg.sh`, `tests/acceptance/test_host_windowless.py`.
Proved: `pg_ctl start` and a bare `postgres.exe` each allocate a console that
Windows 11 renders as a window; `DETACHED_PROCESS` allocates a *new* console and
reproduces it; `CREATE_NO_WINDOW` alone allocates none. The test enumerates
top-level windows by console class before and after a start and asserts nothing
appeared, then asserts the flag constants by parsing the source.

## Open work

- M1.2, M1.4–M1.7 (outline editing, canvas projection, reconnect, accessibility,
  scope capture): the UI for these exists and was exercised manually, but the
  Playwright specs are not yet written, so those tickets are **not** closed.
- M2.6, M2.7: no acceptance spec yet.
- Notebooks created from the UI have no sources; only seeded notebooks cite the
  Accounting packet. Source import is M4.2.
- The canvas has no accessibility spec; graph-equivalent outline actions exist
  but nothing asserts them.
