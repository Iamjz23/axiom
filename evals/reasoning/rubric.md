# M5.6 — ablation rubric, blinding procedure and decision rules

**Status: registered at M5.6, before the ablation was scored.** This is the file
`protocol.md` §6.2 promised: the frozen protocol declares what a *case*, an *arm*,
a *split* and a *snapshot* are; this declares how the stages are **judged**. It
adds measurement and relaxes nothing — §2 (the boundary), §4 (leakage) and §5.1
(the field refusal) apply here unchanged and are called rather than restated.

Owner: evaluation lead. Registration date: 2026-12-04. Protocol version 1.

Artefacts: `evals/reasoning/ablation.py` (the harness),
`services/api/tests/acceptance/test_m5_6.py` (the rules under test),
`docs/waves/wave-e-m5.md` (the result record).

---

## 1. The matrix

Sixteen arms: two baselines, four individual stages, three cumulative prefixes, per
base. Cumulative runs start at two stages because a one-stage cumulative arm is the
same experiment as the individual arm with the same name, and two rows for one
experiment is how a matrix double-counts itself.

| form | stages added | arms per base |
| --- | --- | --- |
| `baseline` | none | 1 |
| `individual` | `frontier`, `budget`, `challenge`, `debate` — one at a time | 4 |
| `cumulative` | `frontier+budget`, `frontier+budget+challenge`, `+debate` | 3 |

Stage order is milestone order (`STAGE_ORDER`), not a permutation, so a cumulative
arm reads as what M5.6 actually asks: frontier, then budget, then challenge, then
debate.

### 1.1 Model and scaffolding identity, per arm

Every arm records two things, derived from `build_snapshot.ARMS` rather than typed:

* **`model_id`** — the registered `MATCHED_MODEL` (`generic-fast-1`), which
  `test_m5_1.py` already asserts equals `Settings().hosted_model`.
* **`scaffolding_id`** — a digest over the base arm's family, tool list and
  scaffolding stages. A digest rather than a label, so two arms that differ in any
  of the three cannot share it.

`structured_output` is classified as **scaffolding**, not protocol, because it is
part of `baseline.structured`'s own definition in M5.1. That classification is what
makes the cross-baseline comparison refuse itself.

---

## 2. The blinding procedure

| step | mechanism | why it can fail |
| --- | --- | --- |
| seal | `blind(arms, seed)` gives every arm a digest-derived label `arm.<10 hex>` | `_assert_opaque()` refuses a label containing an arm or stage name |
| score | `score_blinded(drafts, keys, cases)` — three parameters, none an arm | a fourth parameter is how an arm would arrive; the test asserts the signature |
| audit | `build_snapshot.blinding_audit()` over the emitted payload | the M5.1 leakage audit, run on the bytes a scorer reads, plus an identifier scan |
| open | `open_seal(scores, seal, expected_digest=…)` | opening under a different permutation silently relabels every number, so it raises |

The audit is an **extension of M5.1's**, not a second one: `blinding_audit()`
calls `audit_snapshot()` over the blinded payload — so gold markers, assessor keys
and worked-example overlaps are checked on exactly the material the scorer sees —
and then adds the one question M5.1 did not have to ask: *can the scorer tell which
arm produced this?*

Two things make the blinding structural rather than conventional:

1. **`BlindedDraft` and `BlindedScore` have no field an arm could travel in.** Not
   by convention: the dataclass field sets are asserted exactly.
2. **Permuting the seed moves the arm table and leaves every score identical.** The
   test seals the same case-and-text pairs under two seeds, requires the states and
   reasons to match, and requires at least one arm to have changed label.

**No evaluator-only material.** The scoring path reads only
`evals/reasoning/snapshot.development.json` and `corpus.development.json`, and the
test records every path the run reads and asserts none resolves under a forbidden
directory. `ablation.py` contains the word nowhere, so a future edit cannot pass by
never being executed.

---

## 3. Scoring rules

| rule | value | source |
| --- | --- | --- |
| credit | the draft quotes a resolved gold document for ≥ **8** tokens | `build_snapshot.WORKED_EXAMPLE_RUN`, reused not re-chosen |
| critical error | the draft restates a declared critical error by the M5.1 duplicate measure | `DUPLICATE_CONTAINMENT` 0.55 + `DUPLICATE_SHARED_NUMBERS` 2 |
| precedence | a critical error dominates credit | protocol §6 rule 3 |
| absent key | `unscored_no_development_key`, counted and **not** in any denominator | §5 below |
| denominator | adjudicated cases only — **6 of 21** | measured |

### 3.1 The gold-id defect this run found

`build_snapshot` fills `gold_passage_ids` from the Accounting packet's **passage**
keys (`H-PENDING`, `H-RESCUE`, `H-TEMPLATE`) and the runtime documents from its
**source** keys (`S-LOG`, `S-HANDOFF`, `S-PORTAL`, …). On all six adjudicated cases
those id spaces do not intersect, so the keys name no document their own case
carries. `resolve_gold()` reports three states and this run lands on two of them:

| state | cases | meaning |
| --- | --- | --- |
| `gold_ids_resolved` | 0 | the key's ids name a carried document |
| `gold_ids_unresolved` | 4 | `ac-01`, `ac-02`, `ac-03`, `ac-06` name passages, not sources |
| `no_gold_declared` | 2 | `ac-04`, `ac-05` declare no gold document at all |

The four are scored against the documents their case carries, and the substitution
is recorded in the report (`scoring.gold_id_fallback_cases`). It is **not** silent,
and it is **not** a pass: a key whose gold ids do not resolve is a key that cannot
say which document answers its case. Fixing it is a M5.1-artefact change (the
derivation in `build_snapshot._accounting_case`) and is out of scope here; it is
recorded as a limit of this comparison.

---

## 4. Decision rules

Registered before any score. `ALPHA = 0.05`, restated as a literal in
`test_m5_6.py`, so moving it takes two coordinated edits and a protocol version.

### 4.1 Significance

An exact two-sided sign test over **discordant pairs only**:
`p = 2 · P(X ≥ max(w, l))` under `Binomial(w + l, ½)`. A pair with no discordant
case returns `p = 1.0` — "identical" is not "significant".

`resolvable_pairs()` computes the fewest unanimous discordant pairs that clear the
bar, rather than quoting it:

| discordant pairs | unanimous p | resolves at α = 0.05 |
| --- | --- | --- |
| 4 | 0.125 | no |
| 5 | 0.0625 | no |
| 6 | 0.03125 | **yes** |

### 4.2 Verdicts, in fixed order

1. **Cost first.** If `1 + stage.calls > max_provider_calls` the stage is `revise`
   with `earned = no`. A stage that cannot run inside the protocol it is measured
   under has an unpayable cost, not an unmet one: no outcome of any size justifies
   it, and deferring would imply that more evidence could rescue it.
2. **Conclusive win, no conclusive loss** → `enable`, `earned = yes`.
3. **Conclusive loss, no conclusive win** → `revise`, `earned = no`.
4. **Conclusive in both directions** on different bases → `revise`, `earned = no`.
   A stage that earns its cost on one base and not the other has not earned it.
5. **Anything else** → `defer`, `earned = unproven`, **and the simpler policy is
   retained**. The stage is off today and stays off; the follow-up evidence is
   named, in the count §4.1 demands.

A `StageVerdict` that resolves to anything but `enable` **cannot be constructed**
without a follow-up: `__post_init__` raises `AblationRefused`. An inconclusive
comparison that ends in a shrug is unrepresentable, not merely discouraged.

### 4.3 Cost model

Call counts are read from the product, not typed here:

| stage | calls | read from |
| --- | --- | --- |
| `frontier` | 0 | M5.2 builds proposals in-process |
| `budget` | 0 | M5.3 ranks records |
| `challenge` | 5 | `debate.personas.MAX_PERSONAS` |
| `debate` | 4 | `debate.resolve.DebateBudget().max_checks` |

Money is `providers.base.DEFAULT_RATE_CARD` (version `2026-12-01`) over the case's
own prompt and document length, at 4 characters per token and 400 output tokens per
call. Both constants are registered and restated in the test.

Against `max_provider_calls = 3`, `challenge` needs 6 and `debate` needs 5. Neither
fits.

---

## 5. The two refusals

### 5.1 No field-performance claim

`field_claim()` calls `build_snapshot.field_performance(...).require()`, catches
`FieldPerformanceRefused`, and records the typed state. In this repository that
state is **`blocked_no_sealed_cases`**: zero sealed cases, zero fresh sealed cases.

There is no numeric field on `FieldClaim`, and the test asserts the payload carries
no figure beyond the two case counts — a claim object that can hold a number is one
somebody eventually prints. This ablation is a **development-case** comparison and
is labelled as one everywhere it appears.

### 5.2 No protocol attribution across a confound

`attribute(left, right)` compares `model_id` and `scaffolding_id`:

| state | when |
| --- | --- |
| `attributable` | same model, same scaffolding, different stage set |
| `refused_model_confound` | the models differ |
| `refused_scaffolding_confound` | the scaffolding differs |
| `refused_both_confound` | both differ |
| `refused_nothing_differs` | no difference at all |

`Attribution.claim()` is the **only** constructor path for a `ProtocolClaim`, and
it raises `AttributionRefused` from any state but `attributable`. A protocol claim
that exists is therefore already separated from the model and the scaffolding.

**The registered baselines cannot be compared as a protocol result.**
`baseline.chat` has no tools and no typed output; `baseline.structured` has
`retrieve_evidence` and `structured_output`. Their `model_id`s are equal and their
`scaffolding_id`s are not, so the comparison is `refused_scaffolding_confound` by
derivation — the test reads the identities out of `bs.ARMS` rather than asserting
the outcome in prose.

---

## 6. What is deliberately not measured

**No arm is executed against a model.** `Settings().provider_status()` reports
`mode='replay'` and `hosted=False`, so `ReplayExecutor` returns `not_executable` for
every cell with that measurement attached, and the production report has
`executed: 0`. A replay draft would be the recorded blueprint's words scored against
a case's key — a fixture result wearing an arm's name, which is the confound this
ticket refuses, one level up.

The machinery is exercised end-to-end by the acceptance test handing `run_matrix()`
a declared executor, exactly as M4.6 hands `decide()` a synthetic challenger: the
rule is proven now, and the production run says plainly that it had nothing to
score.

**The critical-error measure is coarse.** It cannot distinguish "states the error"
from "quotes the error in order to refute it". In this repository that costs
nothing, because no draft is scored; it is recorded so a future run with real
drafts knows what it is trusting.

---

## 7. What would settle it

| question | evidence required |
| --- | --- |
| does `frontier` earn its (zero-call) cost? | ≥ 6 discordant adjudicated cases separating it from its base, through this same blinded path |
| does `budget` earn its (zero-call) cost? | the same |
| can `challenge` run at all? | a revision costing ≤ 2 calls per case, or protocol version 2 raising the cutoff to ≥ 6 with the change recorded |
| can `debate` run at all? | a revision costing ≤ 2 calls per case, or version 2 raising the cutoff to ≥ 5 |
| is any of it a field result? | fresh sealed cases collected after 2026-12-04 with independent adjudication (`field_performance().require()` must return, not raise) |

Every one of those is a named next check. None of them is "run it again".

---

## 8. Proof by reversion

Each mechanism was removed from `ablation.py` and the named test re-run. The
message is the real assertion failure from that run. The full table lives in
`test_m5_6.py`'s §Reversions; the two that carry the ticket:

| mechanism removed | test that must fail | the failure it produced |
| --- | --- | --- |
| the `model_id` comparison in `attribute()` | `test_a_model_difference_is_refused` | `assert <AttributionState.ATTRIBUTABLE: 'attributable'> is <AttributionState.REFUSED_MODEL_CONFOUND: 'refused_model_confound'>` |
| the `scaffolding_id` comparison in `attribute()` | `test_a_scaffolding_difference_is_refused` | `assert <AttributionState.REFUSED_NOTHING_DIFFERS: 'refused_nothing_differs'> is <AttributionState.REFUSED_SCAFFOLDING_CONFOUND: 'refused_scaffolding_confound'>` |

The converse is proven too, and it is what makes the refusal meaningful rather than
blanket: `test_a_stage_added_within_one_base_is_attributable` requires
`attributable` and requires `claim()` to succeed.

The other five reversions — the cutoff gate, the label opacity check, the identifier
scan, the seal digest check and the field gate — are tabulated with their real
messages in `test_m5_6.py`'s §Reversions.

---

## 9. Reproduction

```
env -u PYTHONPATH uv run --project services/api python evals/reasoning/ablation.py
env -u PYTHONPATH uv run --project services/api python evals/reasoning/ablation.py --json
env -u PYTHONPATH uv run --project services/api python -m pytest services/api/tests/acceptance/test_m5_6.py
python packages/contracts/generate.py --check
```
