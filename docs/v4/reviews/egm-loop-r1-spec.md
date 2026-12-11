# Goldfish spec review — drift closures at 9d75507 (fresh-context, adversarial)

**Tree:** v4-completion @1b6769c (change at 9d75507). Read only. Targeted suites passed (73). Handbook v4 is not on disk; I quote it through the drift audits' citations.

## Major

### 1 · Claim 7 — the "six-step" restore drill compares the upgraded file to its own copy
`drills.py:157-183` reads `_expectations` only from the **already-upgraded** database;
`run_all` (336-341) takes `expected = upgraded_v13["expected"]`, then `backup_and_restore`
(219-247) copies that same file. `graph_hash_survived` (352-353) and `source_sha` (354-356)
compare upgraded→restored, never pre-upgrade→post; `counts_survived` (362) is count-only.
A migration that rewrites `branches.graph_json` (even to invalid JSON: `_expectations` hashes
bytes, never `load_graph`), changes `sources.source_text`, or drops rows keeps every check green. `docs/v4/2026-12-09_RELEASE.md:103-104` says the
drill "fails the release on any mismatched row"; it compares no row values at all. The regression
(`api/tests/test_drills.py:20-36`) freezes this check set. Fix: capture
`_expectations`/`_row_counts` on `v13-pre-upgrade.db` (and `v1-pre-upgrade.db`) and assert
pre == post == restored for the graph hash, source sha, text and per-table row values; parse the
graph with `load_graph`; amend the dossier sentence.

### 2 · Claim 11 — the held-out exclusion is vacuous
`api/tests/test_evaluation_corpus.py:158-163` iterates `HELD_OUT["cases"]` but guards with
`if "industry" in case` / `if "period" in case`. Every held-out case carries only `topic`
(`fixtures/evaluation/held_out.json:4-11`, all six cases). The loop therefore checks nothing
for held-out: the prior leak ("Marine survey handover…", replaced at :9) could be reintroduced
verbatim and the suite stays green. The drift report's "the exclusion check covers validation and
held-out" is true only syntactically; handbook 436/440 require the sealed case to be unseen.
Fix: match the sealed industry/period against every string value of each held-out case
(`json.dumps(case).lower()`), and assert the check fails on a reintroduced marine topic.

### 3 · Claim 12 — the recorded "packet-field allowlist" is always empty
`scripts/paired_eval.py:57` passes a provider instance into `run_case`; `corpus_harness.py:303-309`
only builds a `CapturingFixture` when `provider is None`, and `:410` then returns
`packets = []`. So `packet_fields` (paired_eval.py:61-62) is always empty, and the committed
`docs/v4/paired-evaluation.json` records `"packet_fields": []`. The claim that the script "records
the … packet-field allowlist" is false in the artifact, and the handbook 440-442 comparison the
audit asked for still cannot say what the provider saw. Budget config also records no token
budget (only `request_budget_microusd`/`daily_budget_microusd`), while the claim says
"token/request budget". Fix: read `provider.packets` in `run_case`, assert non-empty, regenerate, add token limits.

## Minor

### 4 · Claim 4 — the Work layer's pool is not the projected pool
`web/src/domain/layers.ts:278-283` finds a constraint by `node.data.resourceId ===
process.data.resourceId`. The projector (`project.ts:80`, `:100-106`) resolves a pool by the
`uses_resource` wire first and by `resourceId ?? node.id` otherwise. On an older draft whose
process has no `resourceId` both sides are `undefined`, so the layer can name the first
constraint card as the pool, or a wired pool with the id fallback reads "pool not recorded".
Handbook 481 wants the Work layer to name the actual pool. Fix: resolve via the wire, then
`(resourceId ?? id)` on both sides; test an id-only capacity card and a wired legacy draft.

### 5 · Claim 4 — a register row count is printed as "the denominator"
`layers.ts:289-291` falls back to `${register.length} register row(s)` when no routed summary
exists. On serial boards this labels demonstration rows as the eligible-population denominator; the claim
that the layer names "denominator" is not met. Fix: print "not recorded" without a summary, and test it.

### 6 · Claim 9 — conflict detection is an untested heuristic
`api/axiom/fixtures.py:108-144` fires whenever any two issued quotes contain different numbers and
three shared 4+ letter words, then overwrites the open question (:194-200). There is no negative
control, so two non-contradictory quotes (volume vs time) would produce a false "which version is
in force". The test (`test_evaluation_corpus.py:217-230`) covers only the designed conflict; `conflict_check`
is not read by code. Fix: key the question on a declared conflict and add a no-conflict case.

### 7 · Claim 6 — the evidence doc still advertises the unscoped route
`docs/v4/2026-12-09_M2-EVIDENCE.md:103` still documents `POST /case-events/{id}/objects`, which
9d75507 removed for `/blueprints/{id}/case-events/{id}/objects` (`routes.py:994`). The
regression (`test_source_context.py:122-147`) calls the store directly; the route is untested.
Fix: update the evidence line and add one HTTP-level 404 test.

## Count
Blocker 0 · Major 3 · Minor 4 (7 findings). Claims 1, 2, 3, 5, 8, 10 and 13 survive hostile
reading: handles are normalised in `EdgeIn` while a decision arm is still refused
(`graph.py:448-462`, `:504-509`); `order` is exposed and replayed (`routedProjection.ts:326`,
`routed.mjs:114`); Compare's "Operator minutes" now reads unknown (`compare.ts:479`, `:651-660`);
friction permission is stored and denied 422 without `permitted_by` (`store.py:4530-4545`);
held-out validated/useful is 6/5 (`EVALUATION-MEASURES.md:10-18`); condition occurrences and
contradictions are separate (`evaluation.py:812-855`); and the two panels are wired
(`Blueprint.tsx:1057-1068`, `main.py:30`).