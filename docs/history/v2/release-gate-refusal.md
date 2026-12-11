# Release gate: the Accounting intake offer

**Ticket:** M6.6 — reopen the decision after contradictory field evidence
**Gate:** `axiom.reasoning.decision_gate` · **Cases:** `evals/economics/decision_cases.jsonl`
**Verdict: BLOCKED — 2 launch recommendations approved, field benefit unverified**

A person can sign this document. It records what the gate checked, what each of the
five cases demonstrates, the blockers the gate found, and the exact commands that
reproduce every number in it. It is written to be read by somebody deciding whether
to launch, not to be skimmed for a green tick — and it refuses to be green, because
one of its questions has no evidence behind it.

---

## 1. What this gate is

It chains six capabilities that already ship and adds no seventh. Every figure below
is another module's own answer, read from that module's own object:

| step | answered by | what the gate reads |
| --- | --- | --- |
| Accounting baseline | `simulation/operating_model.py` (M6.2) | `build_statement` on both bases, and the four-way conclusion |
| alternative | `reasoning/reconstruct.py` (M6.4) | `Design.eligibility` and the reasons an option is not eligible |
| calculation | `simulation/formulas.py` (M6.1) | the formula id behind every reported number |
| challenge | `reasoning/reconstruct.py` (M6.4) | `automation_proposal`'s naive and disciplined nets |
| experiment | `reasoning/experiments.py` (M6.5) | the paid-commitment gate's decision |
| revised decision | `simulation/dependencies.py` (M6.3) | `recalculate`: which branches moved, and which provably did not |

The gate performs **no arithmetic of its own**: no money is added, no rate is
converted, no rounding happens. That is the design constraint, not a stylistic
preference — a gate that re-derived a figure could pass while the product's own
answer was wrong.

### The two verdicts, and why there are two

`launch` and `benefit` are separate questions.

* **Launch verdict** — can this course of action be recommended today? It reads
  demand, control rights, capacity, the period's own conclusion, and whether the
  experiment is funded.
* **Benefit verdict** — what will it save? That is a claim about the field, and it
  requires an adjudicated sample. None exists here.

The viable case **passes** the launch gate. The release as a whole is **blocked**
from claiming a field benefit. Collapsing the two would print a saving nobody
measured, which is the artefact this gate exists to prevent.

---

## 2. What each of the five cases demonstrates

All five run from `evals/economics/decision_cases.jsonl`. Figures are the gate's own
output, reproduced in §6.

### 2.1 `decision.viable` — the one that passes every gate

| | |
| --- | --- |
| Baseline | A-WEEK at the packet's own terms: revenue `648.00`, costs `570.00`, net **`78.00`** accrual and **`78.00`** cash, conclusion `surplus` |
| Alternatives | `alt.current` `+51.00` (rank 1), `alt.partner.intake-bureau` `+33.00`, `alt.incumbent.standardize` `-15.00` — all three eligible |
| Challenge | naive `+36.00` vs disciplined `-21.00`, **overturned: yes** |
| Experiment | `exp.intake.sameday` — **funded**, `240.00` committed, interest contributes `none` |
| Demand | **established** by the paying firm's collected invoices; ceiling `verified_observation`; the Northgate precedent recorded and refused |
| Launch | **1 recommendation** — `alt.current` |
| Field benefit | **verified** against an adjudicated, independent sample |

`78.00` is not a figure this gate chose. It is `evals/economics/operating_cases.jsonl`'s
`A-WEEK.reference` expectation, which is itself AC-04's own arithmetic from the
Accounting packet. Pinning the gate to a committed case is what makes "the baseline is
right" a checkable statement rather than a claim.

This is also the **only** case carrying an adjudicated sample, and it is deliberate:
without a case where `verified` is reachable, `unverified` everywhere would be a
constant rather than a decision. The acceptance suite asserts both states.

### 2.2 `decision.hard-constraint` — a right no pricing lifts

The aim requires automating the intake desk **without** the reviewer's regulated
sign-off. `ControlRight('regulated_sign_off', preserved=False)` raises at
construction:

```
regulated_sign_off cannot be recorded as removed: it is a right somebody is
accountable for, and removing it is a change of who holds it, which this model
refuses to express as a saved task
```

The removal is **unrepresentable**, not expensive. So the gate does not price it —
it tries to construct it, keeps the refusal verbatim, and every option inherits
`control_right_not_removable`. Including the incumbent, because the aim itself
requires the removal.

**Launch recommendations: 0. `recommended`: null.**

This is the distinction that matters: a hard constraint is not a high price. If the
gate had priced it, a large enough fee would have made it look attainable. Because
the model refuses to express it, no fee can.

### 2.3 `decision.unverified-demand` — plausible, and refused twice

The demand block is **replaced** rather than extended, so the only record left is the
Northgate precedent. Two independent modules then refuse the same claim:

| refusal | from | code |
| --- | --- | --- |
| the precedent | M6.4 | `precedent_is_not_paying_demand` — "a precedent is evidence about another setting" |
| three desk acceptances | M6.5 | `invitation_is_not_payment` — `interest_only`, `interest_contribution: none` |

Demand reads `refused`, `established: false`, ceiling `unknown`. Every alternative is
ineligible with `demand_not_established`; the experiment is `interest_only`.

**Launch recommendations: 0.**

**Verified demand is a different state, and the gate says so by existing.**
`decision.viable` reaches `established: true` only because the paying firm has been
invoiced and has paid — a `paid_invoice` record, which is the one basis that reaches
`verified_observation`. No amount of interest, and no named precedent, substitutes
for it. That is why the five cases include both: the difference is visible as two
rows rather than as a footnote.

### 2.4 `decision.exception-doubled` — the dated observation

The intake day at the packet's own figures (four packets, `2.00` licence, no desk
minutes, two exceptions, `100.00` fixed) returns `+9.00` at eighteen reviewer minutes
per exception. A dated field log then reports **thirty-six** — exactly double, which
is `L-19`'s own figure doubled rather than a number fitted to a target.

| | |
| --- | --- |
| Observation | `field.Z-114.exception-minutes`, **observed on `2026-12-05`**, ref `field-log/2026-12-05/Z-114`, `exception_minutes` `18 → 36` (**2×**) |
| Recomputed | `rework_labor` only — `27.00 → 54.00` at **revision 2**; 1 formula executed |
| Unchanged | `desk_labor` `0.00` and `revenue` `144.00`, both still at **revision 1** |
| Graph versions | `1 → 2` |
| Baseline | **preserved** — serialised state byte-identical before and after |
| Observed period | `-18.00`, conclusion `shortfall` |
| Decision | **proposed** at revision 2 — the conclusion a reader sees is unchanged |
| Launch | **0 recommendations** — the period's own conclusion moved |

Three things are separately true and each is asserted:

1. **The date is load-bearing.** `Observation.observed_on` is a `date` with no
   default; an undated reading refuses to exist because it cannot be ordered against
   the revision it contradicts.
2. **Only the descendants recomputed.** The graph is two-armed — `desk_labor` reads
   the desk inputs, `rework_labor` reads the exception inputs — so an observation on
   exception time is upstream of exactly one arm. The other arm's figure is a control,
   and it is the *same object* at version 1, not a recomputation that agreed.
3. **The baseline is untouched.** Its digest is captured before the recalculation and
   after it, from the same immutable object, and compared character for character.
   The declared week still prices at `9.00`.

The launch is withdrawn because the field reading moved the **period's** conclusion
from `surplus` to `shortfall`, not merely a claim about it. A launch the declared week
supported and the observed week does not is not a launch.

### 2.5 `decision.unchanged-control` — the machinery ran and executed nothing

A dated, referenced reading of the rescue count that **confirms** the declared value.

| | |
| --- | --- |
| Observation | `field.Z-118.rescues`, `2026-12-05`, `rescues` `4 → 4` (1×) |
| Recomputed | **none** — 0 formulas executed |
| Graph visited | **16 nodes** — the topology was walked |
| Moved | **nothing** |
| Versions | `1 → 1` — no new version, because nothing was recomputed |
| Decision | **accepted**, unchanged |

This is the branch a naive build drops. A gate that reported "nothing changed" without
walking the graph could not tell a no-op from a page that never loaded. Here `visited`
is 16 and `recomputed` is 0: the machinery ran, found no input that moved, and said so.
`decision.exception-doubled` proves the other direction on the same graph — there it
recomputes one arm and leaves the other.

---

## 3. The four clauses, and how each was proven

Each mechanism was removed, its test re-run, and the failure recorded. The harness is
`tools/m66_reversions.py`; all eight rows fail as recorded.

### Clause 1 — a dated observation reopens, recomputes the branch, preserves the baseline

> A dated field observation that doubles exception time reopens its dependent
> decision, recomputes the affected branch and preserves the baseline.

**Test:** `test_a_dated_observation_doubles_exception_time_and_reopens_the_decision`

**Proof by reversion:** the baseline digest was taken from the *observed* graph rather
than the baseline:

```
AssertionError: assert False is True
 +  where False = Reopening(…).baseline_preserved
```

and `digest()` was reduced to a constant (`assert 'constant' != 'constant'`). Both
fail. A third reversion — reporting every computation as moved — fails on the control
branch (`assert True is False`, `where True = Reopening(…).reopened`).

**The baseline is proven untouched by comparison of serialised state, not by absence
of a write:** `Reopening.baseline_digest` and `.baseline_after_digest` are
`json.dumps(graph.as_json(), sort_keys=True)` of the **same** immutable graph object
either side of the `recalculate` call. `baseline_preserved` is that equality, and
`test_the_baseline_digest_changes_when_a_figure_moves_so_the_comparison_bites` proves
the comparison has two directions.

### Clause 2 — a protected conclusion changes only after acceptance

> A protected conclusion changes only after acceptance.

**Text:** `test_accepting_moves_the_conclusion_and_declining_does_not`
**Text:** `test_an_accepted_decision_cannot_be_constructed_without_an_acceptor`
**Text:** `test_a_proposal_that_is_not_exactly_one_past_the_head_is_refused`

**Proof by reversion:** `reject()` was made to return the proposal as the head:

```
AssertionError: declining changed the conclusion; a decline that edits the head is
the failure this clause names
assert 'Revised afte…L-19 records.' == 'The intake d…launch holds.'
```

and `accepted_by` was made optional (`Failed: DID NOT RAISE`).

**Reused, not reinvented.** This is M5.5's accept/decline discipline — the proposal is
written, the head does not move, the decline leaves the head untouched and records
itself — applied to a conclusion. On the wire it is literally the same operations:
`propose_revision` + `accept_proposal` / `reject_proposal` through `writer.commit_command`.
`test_accepting_through_the_route_moves_the_head_and_declining_does_not` proves it
against real `object_versions`: a head at revision 2 after an accept, at revision 1
after a decline, both rows present.

**Deliberately not** `research/grounding.py`'s `protection_of` / `protect_local_note`.
That marks a *note* local-only so it is never exported and no automated writer may
replace its text, and it refuses to protect anything that is not a note because
"withholding it would hide the evidence a reader needs to review it". Using it here
would **withhold** a decision instead of marking it **unapproved** — the opposite
failure.

### Clause 3 — known infeasible cases yield zero launch recommendations

> Known infeasible cases yield zero launch recommendations.

**Test:** `test_infeasible_capacity_yields_zero_launch_recommendations`

**Proof by reversion:** `recommend()` was made to fall back to the top-ranked
alternative when nothing clears:

```
AssertionError: an infeasible case yielded 1 launch recommendations; the clause is zero
assert 1 == 0
```

**Answers, stated as a number:**
* `decision.hard-constraint` → **0** recommendations, `recommended: null`
* `decision.unverified-demand` → **0** recommendations, `recommended: null`
* `decision.exception-doubled` → **0** recommendations, `recommended: null`
* the 34-unit/33-unit-cap fixture → **0** recommendations, `recommended: null`,
  conclusion `infeasible_capacity`, achievable net `-5.00`, `15.00` per unit

### Clause 4 — a missing adjudicated sample leaves field benefit unverified

> A missing adjudicated field sample leaves field benefit unverified.

**Test:** `test_a_missing_adjudicated_sample_leaves_field_benefit_unverified`
**Text:** `test_an_unverified_field_benefit_cannot_carry_a_reading`
**Text:** `test_a_supplied_sample_can_verify_so_unverified_is_a_decision`

**Proof by reversion:** the `observed is None` guard on an unverified state was
removed (`Failed: DID NOT RAISE`).

**What it reads:** `state: "unverified"`, `reason: "no_adjudicated_field_sample"`,
`value: null`, `unit: null`, `blocker: true`.

`FieldBenefit` has **no numeric field** unless the state is `verified`, and `verified`
is unrepresentable without an `adjudicated_sample`. There is no formatting path that
prints a saving the evidence does not support. This is the same refusal family as
`ablation.field_performance`'s `blocked_no_sealed_cases` and M5.6's `field_claim()`.

---

## 4. Blockers found — named, not omitted

The gate refuses to sign. Four launch blockers and one benefit blocker stand:

| blocker | cases | what it means |
| --- | --- | --- |
| `control_right_not_removable` | hard_constraint | the aim requires removing a regulated sign-off, which the model will not express |
| `demand_not_established` | unverified_demand | no paying evidence, only a precedent and three acceptances |
| `experiment_not_funded` | unverified_demand | `interest_only`: nobody committed money |
| `shortfall` | exception-doubled | the observed week nets `-18.00` where the declared week netted `+9.00` |
| **`no_adjudicated_field_sample`** | **all five** | **no field sample has been adjudicated by an independent party, so no saving is claimed** |

The last one is the release blocker. It is not a defect in the gate — it is the
honest state of the evidence. It cannot be cleared by editing this repository: it
requires somebody outside the project to adjudicate a sample collected after the
development freeze, which is the same condition `blocked_no_sealed_cases` describes.

**What would unblock it:** a field sample with an `adjudicated_by` naming an
independent party, collected after the development freeze, with a reading. Then
`FieldBenefit` reaches `verified`, `benefit_blockers` empties, and the release verdict
becomes `signed` — provided no launch blocker is standing.

---

## 5. Accept and reject: both outcomes are exercised

A gate that only shows the happy path has not tested the decision. Both outcomes are
recorded against a real notebook, in the browser journey and in the acceptance suite:

| outcome | head revision | proposal state | conclusion a reader sees |
| --- | --- | --- | --- |
| **accept** | `1 → 2` | `accepted` | the proposed revision |
| **reject** | `1 → 1` | `rejected` | byte-identical to the original |

`tests/e2e/business_revision.spec.ts` drives both on one notebook and then reads the
snapshot: two decision nodes, revisions `[1, 2]`, sequence exactly 5 (two creates, two
decisions). `test_accepting_through_the_route_moves_the_head_and_declining_does_not`
asserts the same through HTTP.

---

## 6. Reproduce every number

```bash
# The gate, replaying the five committed cases against their own expectations
env -u PYTHONPATH uv run --project services/api python -m axiom.reasoning.decision_gate
# -> 5 case(s), 0 mismatch(es)

# The whole release as JSON, including both verdicts and every blocker
env -u PYTHONPATH uv run --project services/api \
  python -m axiom.reasoning.decision_gate --release

# The acceptance suite for this ticket (25 tests, incl. every clause and both decisions)
env -u PYTHONPATH uv run --project services/api \
  python -m pytest services/api/tests/acceptance/test_m6_6.py

# The eight proof-by-reversion rows in §3, executed rather than recalled
env -u PYTHONPATH uv run --project services/api python tools/m66_reversions.py

# The browser journey, on both form factors
pnpm exec playwright test tests/e2e/business_revision.spec.ts --project=desktop
pnpm exec playwright test tests/e2e/business_revision.spec.ts --project=phone

# The whole gate, which is what a release actually runs
bash infra/ci/verify.sh
```

The three figures to check by hand, if you check nothing else:

| figure | where | what it is |
| --- | --- | --- |
| `78.00` | `decision.viable` baseline | A-WEEK's own net, both bases, matching the committed operating case |
| `27.00 → 54.00` | `decision.exception-doubled`, `rework_labor` | the day has two exceptions: `2 × 18 min = 0.6 h × 45.00 = 27.00`, doubling to `2 × 36 min = 1.2 h × 45.00 = 54.00` |
| `0` | `decision.hard-constraint` | launch recommendations, with `recommended: null` |

---

## 7. Signature

This document is signed **as a refusal**, which is the honest state.

| | |
| --- | --- |
| Release verdict | **BLOCKED** |
| Launch recommendations approved | **2** (`decision.viable`, `decision.unchanged-control`, both `alt.current`) |
| Launch recommendations for the infeasible/constrained cases | **0** |
| Field benefit | **unverified** — `no_adjudicated_field_sample` |
| Signed by | _a person, if this document is to carry weight_ |
| Date | _the date it is signed_ |

An honest release gate that refuses is worth more than one that passes. There is no
row here for "approved with caveats": either a sample is adjudicated or the benefit
claim does not exist, and this document records the second state rather than
describing the first.
