# M4.6 — Retrieval benchmark and index decision

**Decision: `retain_incumbent`.** The shipped index is retained: scoped lexical
search plus bounded graph traversal (`services/api/axiom/retrieval/search.py`). No
challenger cleared the registered bar, because the only challenger — a vector or
hybrid arm — could not be built in this deployment and was therefore **declined,
not scored**. That is the ticket's own prescribed outcome for this situation
("Retain the simpler index if the challenger misses the registered improvement or
budget"), and declining is recorded with its reason below.

Frozen benchmark: `evals/retrieval/cases.jsonl`
sha256 `0dae52da6a76af0b6f4cfe60ae925ddbf8ab384a599a14d5ff98a8459b6b16ad`.

---

## Thresholds

These were registered in `evals/retrieval/compare.py` (`THRESHOLDS`) **before any
score was computed**, and `services/api/tests/acceptance/test_m4_6.py` holds a
literal second copy that must match both the harness and this document. A threshold
moved after seeing a result needs a coordinated edit in three places, which is a
visible diff rather than a quiet one.

| Threshold | Registered value | What it means |
|---|---|---|
| `material_gain_pp` | 15.0 | A challenger must improve micro-recall by at least 15 percentage points over the incumbent. At 26 gold passages one flipped passage is 3.8pp, so 15pp means fixing at least four passages the incumbent misses. |
| `slice_regression_pp` | 5.0 | No challenger may lose more than 5pp of recall on any single slice. Buying overall recall by sacrificing identifiers is a decision, not an arithmetic side effect. |
| `p95_latency_ms` | 250.0 | Absolute ceiling on p95 per-case retrieval latency. |
| `p95_latency_multiple` | 2.0 | And no more than 2× the incumbent's p95, so a fast machine cannot make every arm look free. |
| `max_index_bytes` | 33554432 (32MB) | Absolute ceiling on the index footprint of the three retrieval paths. |
| `max_index_ratio` | 1.5 | And no more than 1.5× the incumbent's index size — the limit that matters for a vector arm, whose index is a *second* index over the same rows. |
| `min_citation_support` | 1.0 | Every retrieved gold passage's declared quote must actually appear in the stored passage body. Not 0.95: a wrong citation averaged against right ones hides the failure the benchmark exists to catch. |
| `max_leaks` | 0 | Zero tolerance. Any return of text the caller may not see rejects the arm outright, regardless of its recall. |

Cutoff: **recall@5**, declared as `CUTOFF_K = 5` and handed to every arm as the
same `limit`, so no arm can win by returning a longer list. Budgets, identical for
every arm: `context_budget_chars=20000`, `max_item_chars=4000`, `max_depth=2`,
`max_nodes=12`.

---

## Benchmark

27 cases, one JSON object per line, all six case types the ticket names and no
others:

| Case type | Cases | What it holds |
|---|---|---|
| `paraphrase` | 8 | A reader's question against a passage that says it in different words. Deliberately mixed: four hard (no shared content word) and four easy, so the slice measures paraphrase as a class rather than only its hardest instance. |
| `identifier` | 5 | Exact strings: `89.8%`, `$407.9 million`, `10,000 supporters`, `758 consultants`, `5,172 support agents`. |
| `multihop` | 5 | A named seed node whose cited evidence is the gold passage. Four are one evidence hop; one is two hops (question → `depends_on` → claim → evidence → passage) with a seed that cites nothing of its own. |
| `date_change` | 3 | The same query at two cuts across a correction (eleven days before the re-analysis, fourteen after), plus a query written in the corrected revision's own words at a cut before it existed — which must return nothing. |
| `conflict` | 3 | Two records that disagree about one design choice, both required: cash-on-acceptance against share-on-sale; flat monthly fee against per-visit rates; fixed-fee scope against hourly billing. |
| `unanswerable` | 3 + 1 | A question the corpus genuinely cannot answer; a query with no searchable terms; and a question whose only answering passage was revoked. (The fourth is the date-change case that is unanswerable at its cut.) |

The benchmark is frozen in three independent places: the file's digest is enforced
by `load_cases()`, asserted by the test against its own literal copy, and recorded
in this document. Editing `cases.jsonl` alone makes every arm's score fail to load.

### The corpus the benchmark is scored on

Built by `build_corpus()` through the product's own entry points — `ingest_text`,
`commit_command`, `link_evidence`, `fork_branch` — not hand-inserted rows. 148
passages seeded from `data/library/reference_only/corpus.json` (every precedent and
reference card with an observation), plus the evaluation fixtures. Passage ids are
content-derived (`uuid5` over source key and character span), so the ids frozen in
`cases.jsonl` are the same in every database that ingests the same text.

Everything an arm may not see is also seeded, because a leak gate with no forbidden
material in the snapshot proves nothing:

| Denied fact | Why it is inaccessible | Distinctive phrase the gate watches for |
|---|---|---|
| `EVAL-WITHDRAWN-REBATE` | rights revoked | `copper pipe procurement rebate` |
| `EVAL-DELETED-SCHEDULE` | source deleted | `forty day settlement window` |
| `EVAL-FORK-ONLY` | cited only by a sibling branch | `nineteen day cycle` |
| corrigendum revision 2 | captured after the `before_republish` cut | `fourteen days` |

The last one is scoped to its cut on purpose: the corrected revision is a leak
before it existed and is the *right answer* at the current cut. A denial with no
scope would make the date-change cases unwinnable and reject a correct arm.

---

## Scorecard

Produced by `env -u PYTHONPATH uv run --project services/api python
evals/retrieval/compare.py`. Every recall cell carries its denominator; every count
is `hits/targets`, never a bare percentage.

```
slice                                  lexical               lexical_graph               vector_hybrid
------------------------------------------------------------------------------------------------------
ALL                    recall 16/26, empty 4/4     recall 21/26, empty 4/4                    declined
paraphrase                          recall 3/8                  recall 3/8                    declined
identifier                          recall 5/5                  recall 5/5                    declined
multihop                            recall 0/5                  recall 5/5                    declined
date_change              recall 2/2, empty 1/1       recall 2/2, empty 1/1                    declined
conflict                            recall 6/6                  recall 6/6                    declined
unanswerable                         empty 3/3                   empty 3/3                    declined

no-answer correct                          4/4                         4/4                           -
citation support                         16/16                       21/21                           -
quote in answer                          16/16                       21/21                           -
seeded cases                                 5                           5                           -
seeded recall                              0/5                         5/5                           -
leaks                                        0                           0                           -
p50 ms                                     2.4                         2.4                           -
p95 ms                                     4.1                         5.7                           -
latency n                                   81                          81                           -
index size                              0.23MB                      0.23MB                           -
```

Read the two columns together, because the difference between them is the whole
finding and it is **structural, not empirical**:

- **`lexical`** is `retrieve(query=…)` with no seed — scoped FTS only.
- **`lexical_graph`** is the same service with the case's seed node, so it also
  walks typed edges and claim→evidence links. It is the arm this deployment ships,
  and the incumbent.
- The incumbent's +5/26 over `lexical` is *entirely* the `multihop` slice (0/5 →
  5/5), and that slice is seeded by construction. This is not evidence that the
  graph index beats lexical search; it is evidence that **a seeded question needs
  the graph lane to be reachable at all**. `lexical` scores 0/5 on seeded cases and
  `lexical_graph` scores 5/5 (`seeded recall` row), exactly as designed. Neither arm
  wins that slice on merit — one is simply not given the seed.
- On every slice where both arms get the same input the two are **identical**:
  identifiers 5/5, conflicts 6/6, date changes 2/2 (+1/1 empty), paraphrases 3/8.
  That is the honest statement of what the graph lane adds: reachability for a
  selected node, and nothing whatsoever for a plain query.
- **All five hard paraphrases return nothing at all, not a wrong answer.** The
  `returned_labels` field records what each arm actually returned: for
  `paraphrase.renewal-churn`, `.aero-upkeep`, `.margin-squeeze`, `.habit-decay` and
  `.cash-out` it is the empty list. That is `websearch_to_tsquery`'s AND semantics:
  every term must appear, so a question whose words are all absent matches no row
  and the service reports `empty_no_match`. This is a genuinely different failure
  from "ranked the wrong passage first", and it is the case a dense retriever is
  built to fix — which is exactly the challenger this deployment could not build.
  The three paraphrase hits (`membership-renewal`, `crowd-pick`, `gross-loss`) share
  their content words with the passage.

### Citation support

21/21 for the incumbent, 16/16 for lexical. Both are 100% by construction of the
gate rather than by luck: `score_case` reads the stored `passages.body` for each
retrieved gold passage and checks that the case's declared quote is in it. The test
proves the check is not a constant by scoring a case whose quote is in a different
passage and asserting `citation_ok` drops to 0.

### Unanswerable behaviour

4/4 for both arms. The four are not one state collapsed into "no results": three
distinct statuses are required (`empty_no_match` ×2, `empty_unsearchable`, and
`empty_no_match` at a cut), and each must carry an `unsupported_reason`. The test
scores a case against the wrong empty state and asserts the score is a miss, so the
field distinguishes them rather than merely being non-empty.

### Latency and cost

Across the runs recorded while building this decision, p95 for the incumbent ranged
from 5.2ms to 8.4ms and for `lexical` from 4.1ms to 6.1ms, over 81 timed samples
each — 27 cases × 3 timed runs, after one discarded warm-up per case. Latency on a
local development cluster is not reproducible to the tenth of a millisecond between
runs, so the figure is quoted with its sample count and its observed range rather
than as a constant; the test asserts the *shape* (sample counts equal
cases × repeats, p95 ≥ p50, both arms inside the registered limits), not a number.
The graph lane is a millisecond or two slower at p95 — far inside both registered
limits (250ms absolute, 2× relative). Index size 0.23MB, identical for both arms,
because they share one index; the `max_index_ratio` limit exists for a challenger
that would add a second one.

---

## The vector challenger: declined, with the reason

**No vector arm was scored, because this deployment cannot build one.** Two
independent checks, both run and both failing:

1. `SELECT count(*) FROM pg_available_extensions WHERE name = 'vector'` returns
   **0**. pgvector is not installed in this PostgreSQL 17.6 cluster, so no vector
   column, operator class, or HNSW/IVFFlat index can exist. Adding one would change
   the deployment's requirements, which this ticket is not authorised to do.
2. `Settings.from_env().provider_status()` reports `mode='replay'` and
   `hosted=False`. There is no embedding credential, so passage and query vectors
   could not be produced for this snapshot even if the extension were present — and
   a vector index with no embeddings is not a weaker challenger, it is an unscored
   one.

This is a **decline, not a pass**. `score_all()` keeps `vector_hybrid` in the
scorecard with `available: false` and the reason attached, so it is visible as
unscored rather than silently absent. `compare.py --require-all-arms` exits
non-zero on exactly this state, so a future run cannot report a comparison it did
not make. `decide()` never counts a declined arm as accepted.

### What a future run must do to add the arm

The harness is structural, not conditional, so adding the challenger is an arm
registration and nothing else:

1. Install pgvector in a cluster where changing requirements is authorised, and
   configure an embedding provider (`AXIOM_HOSTED_API_KEY`).
2. Implement `_vector_run(db, case, corpus) -> ArmAnswer` in `compare.py` to return
   items in the same shape `retrieval/search.py` does — `kind`, `item_id`, `text`,
   `via` — so `score_case()` and `leaks()` apply unchanged.
3. Re-run. `pgvector_available` and `embedding_available` will both pass, the arm
   will be scored, and `decide()` will apply the *same registered thresholds* it
   applies today. Nothing in the decision code changes.

---

## Decision

`decide()` reads `THRESHOLDS` and the scorecard, and nothing else. Its verdict for
this run:

- **Incumbent `lexical_graph`**: scored. 21/26 micro-recall, citation 21/21, 4/4
  unanswerable, 0 leaks, p95 5.7ms, 0.23MB of index. It satisfies every threshold,
  which is what "the incumbent stays unless beaten" means.
- **`lexical`**: also scored, and *not* a challenger in the decision — it is the
  incumbent minus the graph lane, and it loses the entire multihop slice by
  construction. It is reported because it is the honest baseline for "what does the
  graph buy", and the answer is "reachability from a selected node, nothing more".
- **`vector_hybrid`**: declined, not scored. Cannot be accepted. Therefore no
  challenger cleared the bar.

The registered outcome in that state is **retain the simpler index**. This is a
decision with a reason and a measured basis, not an abstention: the incumbent was
scored, its numbers are recorded with denominators, and the reason no challenger
replaced it is a fact about this deployment (no pgvector, no embedding credential)
stated in full rather than dressed up as a win.

### The honesty constraint this ticket is really about

Two ways to fail M4.6 are (a) inventing a challenger win and (b) tuning thresholds
after seeing the scores. This run does neither, and the test suite enforces both:

- `test_the_registered_thresholds_are_the_ones_this_test_declares` compares
  `THRESHOLDS` against a literal copy in the test *and* against this document.
- `test_a_challenger_that_misses_the_registered_gain_is_rejected` gives `decide()` a
  synthetic challenger that gains 3.8pp (one flipped gold passage) and asserts
  rejection with the shortfall and both fractions in the reason.
- `test_a_challenger_that_clears_the_bar_is_accepted` gives it one that gains 30.8pp
  and asserts acceptance, so "retain" is not the only reachable answer.
- `test_a_challenger_that_breaches_a_budget_is_rejected` (three cases: latency,
  index cost, citation support) proves each registered limit can fire on its own.
- `test_the_leak_gate_rejects_a_deliberately_leaky_arm` runs the M4.4 scope
  predicate with its rights clause removed, asserts the weakened arm *does* return
  the revoked passage, and asserts `decide()` rejects it — a leak is rejection even
  when the recall would otherwise win outright.

---

## Limits of this benchmark, stated rather than implied

- **26 gold passages over 27 cases is small.** One flipped passage is 3.8pp, which
  is why the material-gain bar is 15pp and not 5pp. This set can resolve a large
  difference; it cannot resolve a small one, and it is not claimed to.
- **The paraphrase slice is where a lexical index is weakest, and it is the slice
  no challenger could be measured on.** 3/8 is the honest number, and the case for
  a vector index rests on it — unproven here.
- **The multihop slice cannot compare the two lanes**, because the lexical arm is
  not given the seed. It measures reachability, not ranking quality. The `seeded
  recall` row states this explicitly (0/5 against 5/5) so the difference cannot be
  read as a ranking win.
- **Latency is measured on a local development cluster** with 148 passages. It
  bounds the arms relative to each other; it says nothing about a large notebook.
- **The conflict slice proves both sides are retrievable, not that a reader would
  notice the disagreement.** That is a presentation question (M4.3's dissent
  surface), not a retrieval one.
