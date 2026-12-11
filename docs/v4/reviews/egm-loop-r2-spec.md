# EGM loop R2 — remaining defects and overclaims (fresh context)

**Tree:** `v4-completion` @ `cba7353` (HEAD, after the round-1 fixes). Read-only;
this file is the only write. **Tests run:** `pytest tests/test_drills.py
tests/test_evaluation_corpus.py tests/test_paired.py tests/test_friction_records.py
tests/test_source_context.py -q` (39 pass) and `vitest run
tests/unit/{layers,mechanisms,compare}.test.ts` (44 pass). `scripts/paired_eval.py`
was rerun to a temp path (5 rows, 9 packet fields, `max_output_tokens` 65536).
Two throwaway probes in `%TEMP%` (outside the repo) exercised the drill.

## Major

### 1 · The drill's pre-upgrade/restored coverage does not support "row-for-row" or "any mismatched row"

The restored-side defect itself is fixed: `quote_survived`, `field_observation_survived`
and `drill_attempt_survived` now read `restored["expected"]`
(`api/axiom/drills.py:374-381`), and the new regression blanks the restored copy and
sees the checks fail (`api/tests/test_drills.py:82-103`).

What remains:

- `pre_upgrade_rows_survived` compares only four scalars for v13 (graph hash, source
  sha, field observation, drill score) and one for v1 (graph hash) —
  `drills.py:364-368`. It does not compare per-table row values, a source text, or
  v1's source/field/drill rows at all.
- `counts_survived` compares restored-only counts against upgraded-only counts
  (both post-migration), not pre-upgrade counts (`drills.py:382`).
- Probe (temp script): after `upgrade_and_verify(v1.db)`, deleting the v1
  `field_logs` and `drill_attempts` rows still gives `passed: True`; changing the
  restored `field_logs.sample_scope`/`observed_at` still gives `passed: True`;
  a v1 `field_logs.observation='LOST'` is not read by any check. The v1 row counts
  fell to 0/0 and no check failed. (Direct UPDATE of `sources` is trigger-guarded by
  "append a new source version", so the source-text case is partly blocked; the
  other tables and columns are not.)
- The documents still state more than the drill does: `docs/v4/2026-12-09_RELEASE.md:103-104`
  ("fails the release on any mismatched row"), `docs/v4/QUALIFICATION.md:42-43`
  ("checks every row"), and `docs/v4/2026-12-10_DRIFT_REPORT.md:20`
  ("row-for-row restore and rollback"). Rollback itself checks schema, one count and
  integrity only (`drills.py:392-394`).

Fix: compare pre/post/restored row values for every table on both the v1 and v13
paths (and use `load_graph` on the graph), or amend those three sentences to the
actual check set.

### 2 · Minor — the release docs still describe a v3 drill the code does not run

`docs/v4/2026-12-09_RELEASE.md:83` ("restore drill (v3 → current …)") and
`docs/v4/QUALIFICATION.md:21,41,46` ("builds a v3 notebook", "copies the v3 file")
describe a v3 source. `drills.py` builds schema 1 and schema 13 notebooks
(`build_v1_database`, `build_v13_database`); the round-1 code and the drift report
itself name v1/v13. The docs were not updated.

### 3 · Minor — the Work layer still prints a register count as "the denominator"

Unchanged from round 1: `web/src/domain/layers.ts:299-301` falls back to
`${register.length} register row(s)` when no routed summary is in context. On a
serial board that labels demonstration rows as the eligible-population denominator;
the handler passes `summary` through only when a routed summary exists
(`web/src/screens/Blueprint.tsx:1961-1966`). The new test supplies a summary
(`web/tests/unit/layers.test.ts:154-172`), so the fallback is untested. This keeps
the drift claim "the Work layer names … denominator" (`docs/v4/2026-12-10_DRIFT_REPORT.md:35-37`)
overclaimed.

### 4 · Minor — the pool resolves by wire, but not by the projector's id fallback

`web/src/domain/layers.ts:278-293` now resolves the `uses_resource` wire. Its
fallback, however, only matches `node.data.resourceId === resourceId`. The
projector registers a pool as `resourceId ?? node.id` and resolves a step's pool
the same way (`web/src/domain/project.ts:80,105,117,132`). A legacy draft with a
capacity card whose id is the pool (no `resourceId`) and a matching
`process.resourceId` but no wire is computable by the projector and still reads
"pool not recorded" in the layer. The new test only clears the process field while
keeping the wire (`web/tests/unit/layers.test.ts:162-171`); the id-only card the
round-1 fix explicitly asked for is absent.

### 5 · Minor — the conflict detector suppresses same-source version conflicts

`api/axiom/fixtures.py:127-132` now requires the two spans to differ in
`source_id` before calling them a conflict. Two versions of one source (same
`source_id`, different `source_version_id`) — the case the "which version is in
force" question is written for — return `None`, although the comment at
`:129-130` says "or two versions". The new negative control only proves the
same-source/same-version case (`api/tests/test_evaluation_corpus.py:235-255`);
there is no same-source/different-version case, and `conflict_check` is still not
read by production code (the question keys on the heuristic at
`fixtures.py:198-204`). The drift claim's fixture wording is true; the detector is
narrower than its rationale.

### 6 · Minor — the paired receipt has no non-empty packet-allowlist guard

The capture is fixed: `api/tests/corpus_harness.py:303-306` keeps an explicit
`CapturingFixture`, `scripts/paired_eval.py:61-62` reads `run.provider_packets`,
and a rerun at HEAD produced nine fields and `max_output_tokens: 65536`
(`docs/v4/paired-evaluation.json:19-29,13`). Nothing asserts the set is non-empty
and no test runs the script, so the previous silent `"packet_fields": []` can
return without a failure. The round-1 fix asked for exactly that assertion.

### 7 · Minor — "release-dossier counts now match the receipt" is not true

`docs/v4/2026-12-10_DRIFT_REPORT.md:13-15` claims the dossier's counts match the
receipt at 804 web-unit tests and schema 35. The committed dossier still says
`801 web unit tests` (`docs/v4/2026-12-09_RELEASE.md:78`) and `schema 34`
(`:6`); the HEAD receipt says `tests.web_unit = 804` and `versions.schema = 35`.
The Python/subtest, journey, input-count and p95 figures do match.

### 8 · Minor — the receipts no longer belong to the reviewed tip

`docs/v4/2026-12-10_DRIFT_REPORT.md:10-12` says the mutation receipt belongs to
the final tree. Both `docs/v4/mutation-receipt.json` and
`docs/v4/gate-receipt.json` name `9d75507`; HEAD is `cba7353`, whose round-1
commit changed `api/axiom/*` (drills, fixtures, friction, store, paired) and
`web/src/domain/*`. `docs/v4/2026-12-09_RELEASE.md:80` still calls the receipt
"the authority for the final tip". The receipt is one source commit behind the
tree it is being cited for; rerun the gate/mutation or scope the claim to
`9d75507`. (Workspace note, not a source defect: the working tree has an
uncommitted deletion of `docs/v4/gate-receipt.json` and a modified
`gate-latest.log`; HEAD still contains both.)

## Verified fixed (no finding)

- Restored-copy readings for quote, field observation and drill attempt, with the
  blanked-copy regression (`drills.py:374-381`, `test_drills.py:82-103`).
- Sealed exclusion now scans `industry`/`topic`/`title` across validation and
  held-out (`api/tests/test_evaluation_corpus.py:158-166`); the held-out corpus no
  longer contains the marine topic (`fixtures/evaluation/held_out.json:9`).
- Paired capture and token limit as above; the artifact was regenerated and its
  packet fields equal a fresh run.
- Work-pool resolution by `uses_resource` wire, with the wired-legacy-draft test
  (`web/src/domain/layers.ts:278-287`, `layers.test.ts:162-171`).
- M2 evidence line points at the scoped route
  (`docs/v4/2026-12-09_M2-EVIDENCE.md:103`) and the route is exercised through
  `TestClient` (`api/tests/test_source_context.py:155-183`). The test asserts the
  raised `ApiProblem.status` rather than a serialized HTTP 404, but the route and
  its ownership check are covered and the global handler is
  `api/axiom/main.py:108-109`.
- Authority-denial phrasings (`mechanisms.ts:270-271`, `mechanisms.test.ts`),
  friction clipping (`friction.py:242-250`, `store.py:4575-4580`), duplicate
  purchases (`store.py:4613-4622`), Compare's per-pool `used` label
  (`compare.ts:512-514`, `compare.test.ts:497`), and the same-source conflict
  guard all pass their tests.
- Drift claims that hold on hostile reading: handles (`graph.py:448-457,504-509`),
  declared order (`routedProjection.ts:326`, `NodeInspector.tsx:806-813`),
  Decision reversal (`EdgeInspector.tsx:146`), stress table
  (`2026-12-09_M5-EVIDENCE.md:13`), sweep second crossing
  (`web/tests/unit/sweep.test.ts:696-726`), held-out 6/5
  (`EVALUATION-MEASURES.md:11-18`), condition occurrences
  (`evaluation.py:817-851`), and the 5-action paired table.

## Count

**Blocker 0 · Major 1 · Minor 7 (8 findings).** Of the seven round-1 items named in
the brief: sealed exclusion, paired capture, and the M2 route doc/test are fixed;
the restored-side drill checks are fixed but the pre-upgrade/row-for-row claim is
not; the work-pool wire is fixed but the id-only fallback is not; the conflict
negative control exists but is narrower than the fix; denominator wording is
unchanged.
