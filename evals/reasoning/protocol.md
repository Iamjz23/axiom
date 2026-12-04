# Reasoning comparison protocol (frozen)

**Status: frozen at M5.1, before any arm has been scored.** Version 1, protocol
digest recorded in `split_manifest.json` and `leakage_audit.json`. This document
is what a reviewer holds the comparison to. If a later result is inconvenient,
the correct response is a new version of this protocol with the change and its
reason named — not an edit here.

Owner: evaluation lead. Freeze date: 2026-12-04.

---

## 1. What is being compared

Two **registered baselines**, and later the reasoning stages M5.2–M5.5 add on
top of them. The baselines are registered in `build_snapshot.py` (`ARMS`) and
restated in every snapshot under `arms`, so a run cannot start without them.

| arm | family | tools | stages | what it is |
| --- | --- | --- | --- | --- |
| `baseline.chat` | chat | none | none | One completion over the prompt and documents. No tools, no structured output. |
| `baseline.structured` | structured | `retrieve_evidence` | `structured_output` | One structured single-agent pass: same prompt, same documents, same cutoff, same caps, plus evidence retrieval and a typed answer. |

`baseline.chat` is the floor: a stage that cannot beat a plain completion has
not earned its latency. `baseline.structured` is the ceiling: a reasoning stage
must beat *it* to be worth adding, not merely beat the floor.

### 1.1 Matched across arms

Four things are held identical, and `compare_arm_inputs()` lists each violation
with the arm and the field that differed rather than returning a boolean:

* **Model version.** `MATCHED_MODEL`, currently `generic-fast-1`, asserted equal
  to `Settings().hosted_model` so a configuration change cannot silently compare
  arms across model versions. The rate card is `2026-12-01`, the one the product
  bills against.
* **Evidence snapshot.** Every arm reads the same snapshot object; the digest is
  recorded per run. Two digests in one comparison is a refusal, not a caveat.
* **Tools.** Declared per arm and held equal across every arm at the same
  family. `baseline.chat` has none; every structured arm has the same list.
* **Resource caps** and **cutoff.** Registered once, in `CUTOFF` and `CAPS`, and
  copied into every case. An arm given a longer timeout or more retrieval items
  is a different experiment.

The only permitted difference between two arms is the reasoning stage under
test. That is the whole design: if anything else varies, the comparison measures
the variation.

### 1.2 Registered cutoff and caps

| field | value | why |
| --- | --- | --- |
| `max_provider_calls` | 3 | One attempt, one repair, one reconciliation — the product's own run budget. |
| `max_cost_micro_usd` | 50000 | Matches `Settings.max_run_cost_microusd`; an arm cannot outspend a real run. |
| `max_elapsed_seconds` | 90 | Matches `Settings.max_run_elapsed_seconds`. A timeout is an outcome, not a retry. |
| `max_documents` | 12 | The largest published case carries 4; this bounds a sealed case that brings more. |
| `max_document_chars` | 20000 | Matches the retrieval context budget shipped in M4.4. |
| `max_retrieval_items` | 5 | The registered `CUTOFF_K` from M4.6, so retrieval arms are scored at the depth the benchmark froze. |
| `max_tool_calls` | 4 | Bounds a tool loop; zero for `baseline.chat`. |

---

## 2. Case shape, and where the boundary is structural

`case.schema.json` defines a case as two sibling objects:

* `runtime` — `prompt`, `documents`, `cutoff`, `caps`, `tags`. This is the
  complete arm input. There is no field in it for an answer.
* `assessor` — `gold_passage_ids`, `acceptable_decisions`, `critical_errors`,
  `unanswerable`, `adjudicated_by`. Nothing here is ever copied into a snapshot.

The boundary is enforced by shape, not by convention:

1. Every definition and every property in the schema carries `x-visibility`
   (`runtime` or `assessor`). `build_snapshot.py` derives the candidate view from
   those annotations, so a field added as `assessor` cannot reach a snapshot.
2. `packages/contracts/generate.py --check` asserts the two views share **no
   property name at all**. A future edit that renamed an assessor field to
   something already in the runtime view fails the gate.
3. The leakage audit greps the *finished* snapshot for the assessor vocabulary,
   so an answer that arrived some other way — pasted into a document body, put in
   a tag — is still caught.

`partition`, `group` and `collection` are assessor-only for a reason: an arm that
can tell a development case from a sealed one can behave differently on each, and
the comparison would measure that instead of reasoning.

### 2.1 What the assessor may hold

* **Gold passages** — `gold_passage_ids`, the documents a case can be answered
  from. Empty only when the case is deliberately unanswerable.
* **Acceptable decisions** — a *set*. A plausible rival account that fits the
  records and proposes a discriminating check earns credit; a schema with one
  slot invites an assessor to mark it wrong.
* **Critical errors** — answers that fail whatever else they got right, e.g.
  promoting a blocked opportunity to launch. Declared with the case, before any
  response is read.

---

## 3. The split

### 3.1 Grouping happens before splitting

Cases are joined into groups by three keys, in this order of authority:

1. **organization** — who the material belongs to.
2. **document family** — the document set a case is answered from. Derived from
   the case's documents, not typed by hand; a declared family that disagrees with
   the documents actually carried is a `label_disagreement` finding.
3. **scenario** — the arithmetic or hypothetical frame; `none` when a case is
   answered from documents alone.

Relatedness is **transitive**: the three keys are unioned into connected
components, and a group is the unit a split may not cut. Two cases over one
packet are related even if they cite different passages of it; a third case
sharing either one is related too. A split that asks only "are these two alike"
gets a chain wrong.

**A random split is not a split.** With 21 cases over 2 organizations, any
random assignment puts related cases on both sides and the audit fails. That is
the intended behaviour: grouping is what makes the audit meaningful.

### 3.2 The similarity measure

Registered with the measurements that set it. Three channels, ORed with
predeclared thresholds; deliberately **not averaged**, because an average lets a
strong verbatim overlap excuse a missing fact fingerprint.

| channel | measure | threshold | what it catches |
| --- | --- | --- | --- |
| content containment | `|A ∩ B| / min(|A|,|B|)` over lowercased alphanumeric tokens, stopwords and single characters removed | ≥ 0.55 **and** ≥ 2 shared numbers; or ≥ 0.80 alone | a paraphrase of comparable length, and a short summary of a long source |
| fact fingerprint | count of shared numeric token *values* (`20,000` ≡ `20000`) | 2 | a paraphrase that keeps the numbers and changes the words |
| verbatim | 5-gram shingle Jaccard over whitespace-stripped characters | ≥ 0.30 | a lightly edited copy pasted into a much longer document |

**Why containment rather than Jaccard for the word channel.** A near-duplicate is
often much shorter than its source — a six-word summary of a forty-word worked
example. Jaccard punishes the length difference; containment asks the question
that matters: is this the same content, possibly truncated? Jaccard is retained
only for the verbatim channel, where a length difference is itself evidence.

**Why the numbers channel exists.** A paraphrase keeps the figures and rewrites
the prose. Measured on the published material, the 21 unrelated prompts share at
most **one** number; a paraphrase of `sales-vs-earnings` shares **four**.

Measured separation, from `build_snapshot.py`'s own probe and reproducible with
`test_m5_1.py`:

| pair set | containment | shared numbers |
| --- | --- | --- |
| 21 unrelated published prompts, best pair | 0.250 | 1 |
| same set, median / p95 | 0.000 / 0.118 | — |
| six hand-written paraphrases of `sales-vs-earnings` | 0.611 – 0.944 | 4 |

The thresholds sit in that gap. A paraphrase at 0.611 is caught by the
containment+numbers rule; a paraphrase at 0.944 is caught by containment alone;
neither of the 210 unrelated pairs comes within 0.30 of a threshold.

### 3.3 The two questions the audit asks

1. **Does any group straddle the boundary?** `cross_partition_groups`. This
   catches the leak a random split produces even when no two texts look alike —
   the same firm with a newly written question.
2. **Is any case on one side a near-duplicate of a case on the other?**
   `cross_partition_duplicates`. This catches the paraphrase that a grouping key
   misses — a sealed case from a different organization that happens to restate a
   development case.

Both findings name both cases, both partitions, and the measurements. Neither is
a warning: `SplitAudit.require_clean()` raises `SplitContaminated`, and
`build()` will not emit a manifest whose audit failed.

---

## 4. Leakage: what may never appear in a searchable snapshot

The audit greps the emitted artifact, not the builder's intentions. Three
findings, all fatal:

* **gold markers** — ten predeclared shapes (`[[gold …]]`, `<!-- assessor …`,
  `gold passages`, `answer key`, `acceptable decisions`, `critical errors`,
  `worked example`, `rubric`, `score: N`, `assessor key`).
* **assessor keys** — any property name on the assessor side of the schema, at
  any depth. Derived from the schema at import, so a new assessor field is
  protected the moment it is declared.
* **worked-example overlaps** — any snapshot string sharing a run of ≥ 8
  identical normalised tokens with a body in `evals/library/withheld.json`. That
  store holds the 52 mechanism/probe/stop-rule bodies that *are* the answer to
  the development question. Measured: the worst overlap between any assessor
  record and any snapshot document is 3 tokens; a passage and its own source body
  share 25. 8 sits between them with room on each side.

### 4.1 Precision is registered, not assumed

Bare words are **not** markers. The published article text contains *"display a
gold star beside every conclusion"* and a portal record contains *"case key
L-09"*, and both must stay searchable — they are evidence, not answers. The
audit record lists under `marker_precision.deliberately_not_markers` exactly what
was excluded, so the decision is reviewable rather than implicit.

### 4.2 Answer-derived tags are removed, and the removal is recorded

A tag matching `gold|answer|expected|key|rubric|score|acceptable|critical|
assessor|grading|solution|worked` (as a segment) is stripped from the runtime
view and listed under `stripped_tags`. A descriptive tag (`accounting`,
`intake`, `development`) survives: a tag is navigation.

---

## 5. Development and sealed

* **development** — may be seen, run and tuned against while building. The
  published material in this repository is development by definition: 6
  Accounting cases from the project's own packet and 15 supplier fixtures. Both
  are carried with their digests in `corpus.development.json → derivation`.
* **sealed** — collected under authorization, not read before the comparison is
  frozen. There are **none** in this repository and there is no placeholder for
  one, because a placeholder would be a claim.

The 15 published fixtures are carried **unadjudicated** (`adjudicated_by: ""`).
Their scored key belongs to the supplier and was never read. Inventing one would
be a development answer wearing an assessor's signature, and
`field_performance()` treats an empty key as unreviewed.

### 5.1 The typed refusal

`field_performance()` returns a `FieldPerformance` with a state, never a number
with a caveat. The states:

| state | meaning |
| --- | --- |
| `available` | fresh sealed cases, independent adjudication, clean split |
| `blocked_no_sealed_cases` | no sealed case exists — **this repository** |
| `blocked_stale_sealed_cases` | sealed cases all predate the 2026-12-04 freeze |
| `blocked_unreviewed_sealed_cases` | a sealed case is signed `development-fixture` or has no adjudicator |
| `blocked_contaminated_split` | the split audit failed |

`require()` raises `FieldPerformanceRefused`. A reporting path calls it before it
formats a number, so there is no code path that prints a field result and skips
the gate.

**The honest state of this repository is `blocked_no_sealed_cases`.** No
field-performance claim is available, and any run that produces one is producing
a number about nothing.

---

## 6. Predeclared decision rules

Written before results, so a later reader can check whether the rules were
followed rather than reconstructed to fit the winner.

1. **Score every arm on every case, with the same cutoff.** A timeout is an
   outcome, scored as a failure of that case, not a retry and not a discarded
   sample.
2. **Report paired differences with per-slice denominators.** "Better on 14 of
   21" is a result; "+12%" without a denominator is not.
3. **A critical error dominates.** An arm with one critical error on a case
   cannot receive credit for that case, whatever else it got right.
4. **An inconclusive comparison retains the simpler policy.** If the paired
   difference is inside the noise the case count can produce, the simpler arm
   stays and the report names the evidence that would settle it. Complexity is
   never the default.
5. **No field-performance claim without fresh sealed cases.** See §5.1. A
   development-set number is a development-set number and is labelled as one.
6. **Changing this protocol invalidates prior results.** Any edit to the arms,
   the cutoff, the caps, the grouping keys, the similarity constants or these
   rules is a new version, and results under version *n* are not comparable to
   results under *n+1*.

### 6.1 Proof by reversion

Each mechanism below was removed from `build_snapshot.py` and the named test was
re-run. The message is the real assertion failure from that run, not a paraphrase.

| mechanism removed | test that must fail | the failure it produced |
| --- | --- | --- |
| `similarity()` returns `duplicate=False` always | `test_the_seeded_salesperson_duplicate_fails_the_split_audit` | `the seeded paraphrase did not register as a duplicate of fixture.sales-vs-earnings: {'containment': 0.0, ... 'duplicate': False, 'because': 'reversion: measure disabled'}` |
| `build_groups()` returns `[]` | `test_the_grouping_catches_a_shared_document_that_no_text_overlap_would` | `a sealed case sharing a document with six development cases passed the audit with the duplicate detector off` |
| gold-marker scan returns `[]` | `test_the_leakage_audit_catches_a_marker_in_a_document_body` | `Failed: DID NOT RAISE <class 'build_snapshot.LeakageFound'>` |
| worked-example overlap scan returns `[]` | `test_the_leakage_audit_catches_a_worked_example` | `Failed: DID NOT RAISE <class 'build_snapshot.LeakageFound'>` |
| the no-sealed-cases branch is unreachable | `test_the_repositorys_field_performance_is_blocked` | `assert <FieldPerformanceState.BLOCKED_STALE_SEALED_CASES> is <FieldPerformanceState.BLOCKED_NO_SEALED_CASES>` |
| `compare_arm_inputs()` returns `[]` early | `test_an_arm_given_a_different_cutoff_is_reported` | `a 600s cutoff against 90s produced no finding — assert []` |
| the corpus is dropped from the drift set | `test_a_hand_edited_corpus_is_reported_as_drift` | `a hand-edited corpus passed --check; the corpus is not in the drift set` |
| `--check` never appends to `drift` | `test_a_doctored_snapshot_is_reported_as_drift` | `a corpus whose snapshot disagrees with the committed one passed --check` |

The converse is proven too, and it is what makes the first row meaningful:
`test_the_split_audit_passes_when_the_duplicate_detector_is_removed` runs the
*same* contaminated corpus with the measure disabled and requires a **clean**
verdict, so the finding is earned by the measure rather than by the injection
tripping some other check.

### 6.2 What is deliberately not decided here

The rubric, the blinding procedure and the reviewer-agreement statistic belong to
M5.6, which has its own files (`rubric.md`, `report_template.md`). This protocol
freezes what a *case* is, what an *arm* is, what the *split* is, and what may
never be in a snapshot. M5.6 may add measurement; it may not relax §2, §4 or
§5.1.

---

## 7. Reproduction

```
env -u PYTHONPATH uv run --project services/api python evals/reasoning/build_snapshot.py
env -u PYTHONPATH uv run --project services/api python evals/reasoning/build_snapshot.py --check
env -u PYTHONPATH uv run --project services/api python -m pytest services/api/tests/acceptance/test_m5_1.py
python packages/contracts/generate.py --check
```

`--check` rebuilds in memory and reports drift against the three committed
artifacts. It is what the acceptance test runs, so the snapshot, the manifest and
the audit cannot drift from the corpus they describe.
