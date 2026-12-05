# Wave E — M5.6 ablation: the stages judged, the policy retained

Result record for M5.6, the last ticket of M5 and the one that judges the other
four. Written from real tool output, not from a plan.

**Decision: the simpler policy is retained.** Two stages are `defer` (unmeasured,
so not earned), two are `revise` (they cannot run inside the frozen cutoff). No
stage is `enable`. **No field-performance claim is made**: there are no sealed
cases.

Registration: `evals/reasoning/rubric.md` (written before scoring).
Harness: `evals/reasoning/ablation.py`. Rules under test:
`services/api/tests/acceptance/test_m5_6.py` (39 passed).

---

## What the matrix is

Sixteen arms: two baselines, four individual stages, three cumulative prefixes per
base. The two bases are M5.1's registered arms.

| form | stages | arms per base |
| --- | --- | --- |
| `baseline` | — | 1 |
| `individual` | `frontier`, `budget`, `challenge`, `debate` | 4 |
| `cumulative` | `frontier+budget`, `+challenge`, `+debate` | 3 |

336 cells (16 arms × 21 development cases). Every arm records a `model_id`
(`generic-fast-1`, asserted equal to `Settings().hosted_model` by M5.1) and a
`scaffolding_id` (a digest over family, tool list and scaffolding stages). Within a
base the identity is constant, which is what makes a stage ablation attributable;
across the two baselines it is not, which is what makes the cross-baseline
comparison refuse itself.

### Executed cells: 0

```
corpus axiom.reasoning.development.v1: 16 arms, 336 cells, 0 executed
  keys: 6 cases adjudicated, 15 carried without a key
  resolvability: 6 discordant pairs at alpha 0.05
```

`Settings().provider_status()` reports `mode='replay'`, `hosted=False`. The
`ReplayExecutor` returns `not_executable` for every cell with that measurement
attached:

> provider mode is 'replay' and hosted is False; no arm can be executed against a
> model, so a draft would be a replay fixture scored against a different case's key

A replay provider answers from a recorded blueprint rather than from the case, so a
draft it produced would be the fixture's words scored against this case's key. That
is not an arm result; it is the confound the ticket refuses, one level up. The
scoring and decision rules are exercised end-to-end by the acceptance test handing
`run_matrix()` a declared executor — the same shape M4.6 uses when it hands
`decide()` a synthetic challenger.

---

## Stage verdicts

| stage | provider calls / case | fits cutoff (3) | verdict | earned |
| --- | --- | --- | --- | --- |
| `frontier` (M5.2) | 1 (base only) | yes | **`defer`** | `unproven` |
| `budget` (M5.3) | 1 (base only) | yes | **`defer`** | `unproven` |
| `challenge` (M5.4) | 6 (1 base + `MAX_PERSONAS`=5) | **no** | **`revise`** | `no` |
| `debate` (M5.5) | 5 (1 base + `max_checks`=4) | **no** | **`revise`** | `no` |

### `challenge` — `revise`, does not earn its cost

> 6 provider calls per case (one base pass plus 5 for challenge) against the
> registered `max_provider_calls` of 3. The stage cannot run inside the protocol it
> is being measured under, so its cost is unpayable rather than merely unmet: no
> outcome of any size could justify it, and the stage has to be revised to fit (a
> smaller panel, a cheaper check, or a protocol version that raises the cutoff).

This is `revise`, not `defer`, and the distinction is the point: deferring implies
more evidence could rescue it, but no amount of evidence pays for a provider call
the cutoff forbids.

### `debate` — `revise`, does not earn its cost

> 5 provider calls per case (one base pass plus 4 for debate) against the registered
> `max_provider_calls` of 3.

Same reasoning, same consequence.

### `frontier` — `defer`, unproven, simpler policy retained

> nothing was compared: no arm produced a draft for any case, so `frontier` has no
> measurement at all against the simpler policy, and an unmeasured stage is not an
> earned one. The shipped configuration is unchanged: the stage stays registered
> and off.

Follow-up named:

> a comparison with at least **6** discordant pairs of adjudicated cases at
> alpha 0.05 — six scored cases resolve a unanimous 6-0 and nothing else, so the
> required evidence is more independently adjudicated development cases (a sealed
> set of at least 6 being the honest form), scored through this same blinded path
> under protocol version 1.

### `budget` — `defer`, unproven, simpler policy retained

Identical verdict and follow-up. Both stages cost zero provider calls, so their
cost is ranker time and their outcome is coverage or ordering, neither of which this
corpus can measure without a draft.

---

## Why `defer` is the honest verdict, in numbers

Only **6 of the 21** development cases carry an adjudicated key: the six Accounting
cases. The fifteen published fixtures are carried `adjudicated_by: ""` with empty
`acceptable_decisions` by design — the supplier's key was never read, and inventing
one would be a development answer wearing an assessor's signature. They are
`unscored_no_development_key` and are **excluded from every denominator**, so they
cannot inflate a shared tie.

Six scored cases resolve very little. The registered rule is an exact two-sided sign
test at α = 0.05 over discordant pairs only:

| discordant pairs | unanimous p | resolves |
| --- | --- | --- |
| 4 | 0.125 | no |
| 5 | 0.0625 | no |
| 6 | 0.03125 | **yes** |

`resolvable_pairs()` computes 6 from `ALPHA` rather than quoting it. So this corpus
can resolve a unanimous 6-0 and nothing else — a 5-1 splits is `inconclusive` by
construction, not by a judgment call.

---

## The confound refusals

Fourteen attributions are `attributable` (every stage arm against its own base: same
model, same scaffolding, so only the stage set differs). **One is refused**, and it
is the comparison a report would reach for first:

```
('baseline.chat', 'baseline.structured', 'refused_scaffolding_confound')
```

> `baseline.chat` and `baseline.structured` differ in scaffolding:
> baseline.structured: family structured, tools ['retrieve_evidence'], scaffolding
> stages ['structured_output'] against baseline.chat: family chat, tools none,
> scaffolding stages []. The difference is the scaffolding's, and attributing it to a
> reasoning stage would be reporting the tool list as a protocol result

That is derived, not asserted: `identity_of()` reads the identities out of
`bs.ARMS`, and `structured_output` is classified as scaffolding because it is part
of `baseline.structured`'s own definition in M5.1.

`Attribution.claim()` is the only constructor path for a `ProtocolClaim`, and it
raises `AttributionRefused` from any state but `attributable`. A protocol claim that
exists is therefore already separated from the model and the scaffolding. There is
no code path that formats one and skips the check.

---

## The blinding

| step | mechanism |
| --- | --- |
| seal | `blind(arms, seed)` → digest labels `arm.<10 hex>`; `_assert_opaque()` refuses a label naming an arm or stage |
| score | `score_blinded(drafts, keys, cases)` — three parameters, none an arm; the signature is asserted |
| audit | `build_snapshot.blinding_audit()` — M5.1's leakage audit run on the payload, plus an identifier scan |
| open | `open_seal(scores, seal, expected_digest=…)` raises on a permutation mismatch |

The audit is an **extension** of M5.1's, not a second one: `blinding_audit()` calls
`audit_snapshot()` over the blinded payload, so gold markers, assessor keys and
worked-example overlaps are checked on exactly the material the scorer sees, and then
adds the one question M5.1 did not have to ask — can the scorer tell which arm
produced this?

The production run audited itself: `blinding.verdict == "clean"`, zero identifiers.

**No evaluator-only material.** The test records every path the run reads (through
`Path.read_text` and `builtins.open`) and asserts none resolves under a forbidden
directory, then parses `ablation.py` and asserts no non-docstring string constant or
identifier contains the name — so a future edit cannot pass by never being executed.

---

## The gold-id defect this run found

`build_snapshot` fills `gold_passage_ids` from the Accounting packet's **passage**
keys (`H-PENDING`, `H-RESCUE`, `H-TEMPLATE`) and the runtime documents from its
**source** keys (`S-LOG`, `S-HANDOFF`, `S-PORTAL`, `A-WEEK`, `B-BATCH`). The two id
spaces do not intersect, so on all six adjudicated cases the key names no document
its own case carries:

| state | cases | which |
| --- | --- | --- |
| `gold_ids_resolved` | 0 | — |
| `gold_ids_unresolved` | 4 | `ac-01`, `ac-02`, `ac-03`, `ac-06` |
| `no_gold_declared` | 2 | `ac-04`, `ac-05` |

Those cases are scored against the documents their case carries, and the
substitution is recorded in the report (`scoring.gold_id_fallback_cases: 6`) with its
reason. It is not silent and not a pass. Fixing it is an M5.1-artefact change in
`build_snapshot._accounting_case` and is out of this ticket's scope; it is recorded
here as a limit of this comparison, and `resolve_gold()` has three states precisely
so the two different facts are not collapsed into one.

---

## The field claim

`field_claim()` calls `build_snapshot.field_performance(...).require()`, catches the
typed `FieldPerformanceRefused`, and records the state:

| field | value |
| --- | --- |
| `state` | `blocked_no_sealed_cases` |
| `available` | `false` |
| `sealed_cases` | 0 |
| `fresh_sealed_cases` | 0 |
| `claim` | no field-performance claim is available; this ablation is a development-case comparison and is labelled as one |

There is no numeric field on `FieldClaim`, and the test asserts the payload carries
no figure beyond the two case counts — a claim object that can hold a number is one
somebody eventually prints.

---

## Proof by reversion

Seven mechanisms were removed and the named test re-run; the real messages are in
`test_m5_6.py`'s §Reversions. The two that carry the ticket:

| mechanism removed | test that must fail | failure produced |
| --- | --- | --- |
| the `model_id` comparison in `attribute()` | `test_a_model_difference_is_refused` | `assert <AttributionState.ATTRIBUTABLE> is <AttributionState.REFUSED_MODEL_CONFOUND>` |
| the `scaffolding_id` comparison in `attribute()` | `test_a_scaffolding_difference_is_refused` | `assert <AttributionState.REFUSED_NOTHING_DIFFERS> is <AttributionState.REFUSED_SCAFFOLDING_CONFOUND>` (and the real baseline pair failed identically) |

After the seven edits and reverts, `sha256sum evals/reasoning/ablation.py` matched its
pre-reversion digest `e34665c3…f3ea` byte for byte.

---

## Reproduction

```
env -u PYTHONPATH uv run --project services/api python evals/reasoning/ablation.py
env -u PYTHONPATH uv run --project services/api python evals/reasoning/ablation.py --json
env -u PYTHONPATH uv run --project services/api python -m pytest services/api/tests/acceptance/test_m5_6.py
python packages/contracts/generate.py --check
```

---

## What would settle each `defer`

| stage | required evidence |
| --- | --- |
| `frontier` | ≥ 6 discordant adjudicated cases separating it from its base, through this same blinded path |
| `budget` | the same |
| `challenge` | a revision costing ≤ 2 calls per case, or protocol version 2 raising `max_provider_calls` to ≥ 6 with the change recorded |
| `debate` | a revision costing ≤ 2 calls per case, or version 2 raising the cutoff to ≥ 5 |

None of them is "run it again". A protocol version change invalidates every result
under version 1, which is why the follow-ups name the version explicitly.

---

## The gate, and one pre-existing journey failure

`bash infra/ci/verify.sh` with the browser journey step enabled reports **63 passed,
1 failed**. The failure is `tests/e2e/debate_panel.spec.ts:244` — "accepting moves
the claim and says so" — and it is **not** M5.6's, **not** the documented
`canvas_projection.spec.ts:86` flake, and **not** caused by anything in this ticket:

* `git status` shows **zero** changes under `services/api/axiom/` or `apps/web/src/`.
  M5.6 touches `evals/reasoning/` and adds one acceptance test.
* It was reproduced on **clean HEAD with every M5.6 file stashed** — twice, both
  failing identically. So the defect exists in the settled tree independently of
  this work.
* It is deterministic, not flaky: 5 of 5 in-suite runs failed, and the single spec
  passes only when run alone (`6 passed in 7.5s`).

Mechanism, traced through the code rather than guessed. `decide()` in
`apps/web/src/notebook/DebatePanel.tsx` calls `state.announce(...)`, which changes
`AppState`; `apps/web/src/routes/debate.tsx`'s `load` depends on `[state]`, so the
effect refires; the discovery loop looks for a claim whose **current** revision has
a contradicting link, and accepting moves the claim to revision 2 while the link
stays on revision 1 — so the route finds no dispute, renders
`debate-no-contradiction`, and unmounts the panel. That destroys
`data-testid="debate-decision"` (the only occurrence in the tree, at
`DebatePanel.tsx:351`), which the spec asserts two lines later. The assertion cannot
be satisfied by any timing: the element the accept writes is removed by the same
accept.

`AXIOM_SKIP_E2E=1 bash infra/ci/verify.sh` prints **CI OK**: contract ok (10
examples), python types clean, **528 passed** (489 baseline + 39 M5.6), web
typecheck clean, 84 web unit tests passed.

This is recorded rather than fixed: the repair belongs to M5.5's panel or its spec
(either keep the decision visible after the claim moves, or assert the decision
before the refetch), and editing a settled ticket's journey to make M5.6's gate green
would hide a real product defect behind a green checkmark.
