# M3 routing contract — v1 (2026-12-09)

Status: **contract and first solver**. The editor gesture and the full comparison
panel are M3.3/M3.4. Engine version **`routed-week/1`**, kept beside
`serial-week/1`; an old project keeps its serial projection until it is
explicitly upgraded.

## Grammar (one bounded routed week)

One demand, one binary exclusive triage, a standard arm, an exception arm, one
named hold terminal and one outcome boundary. Optionally an intake step before
the triage. An arm is a finite ordered list of process steps drawing on named
pools. A reunion is implicit at the outcome boundary: every admitted case follows
exactly one arm and is counted once.

```text
arrivals → [intake] → triage {standard_out | exception_out}
                        ├─ standard arm  → outcome
                        └─ exception arm → outcome
     missing evidence or refused authority → hold (named reason)
```

**Ports.** `standard_out` and `exception_out` are the only two outgoing ports of
the triage. A case takes exactly one. Anything else is not this grammar.
The sole demand must reach the split directly or through one intake step.
Both arms end at the same sole outcome, optionally after a shared suffix.
Extra volume paths and competing resource wires are diagnostics, not a
choice made by array order. A draft can still be saved for repair.

**Predicate.** One typed predicate on a declared case attribute, for example
`receipt_match = verified`. A case whose attribute is missing is not silently
standard: the contract requires an explicit `missing` disposition (`hold` or the
exception arm). The board declares how many cases lack the attribute
(`missingCases` on the split; `cases.missing` in the spec) and the spec carries the
rule (`missing: { disposition }`). A positive missing count with no disposition is
refused by name.

- `hold`: each such case **consumes its intake**, then stops at the named hold
  terminal under the reason `missing_classification`. It is never reviewed.
- `exception`: each such case takes the exception arm and is traced as
  `classification: missing`.
- **Arrival order.** The classified cases follow the declared order
  (`standard_first`, `exception_first`, `interleaved`); every missing case then
  arrives last, in every order, so an unclassifiable case cannot take intake
  capacity from a classified one. A deferred case never blocks a later case.

**Hold and refusal.** One gate id can stop an exception case with its reason. Its
placement is part of the semantics: `before_exception` charges no exception
review, `after_exception` charges it before the stop. Moving the check is a
semantic edit that a graph diff must expose. What the gate's recorded state does:

| Gate state | Terminal disposition | Meaning |
|---|---|---|
| `pass` | none | the case continues |
| `unknown` or unrecorded | **held** | waiting for evidence |
| `fail` | **rejected** (reason `refused`) | the authority said no |

The handbook diagram sends "missing or refused" to one named hold terminal. The
ledger keeps the two apart as `held` and `rejected` so a missing authority is never
reported as a refusal and a refusal never as a wait. Among several non-passing
release gates a refusal outranks an unknown one. Required release gates apply to
every arm after review, with the same table.

**Observed mode (step 3).** Instead of class counts and a declared order, `cases`
may be a bounded (at most 10 000) ordered list of `{ id, route, source? }` with
`route` one of `standard`, `exception`, `unknown`. The list order is the arrival
order; an `unknown` route follows the declared `missing` disposition exactly as a
missing attribute does and is never standard; ids are unique; `requestedUnits` is the
list length. The ledger and the requested overlay then carry `basis: "observed"`,
the ledger an `observed` count summary, and each trace entry its `basis` and
`source`. A scenario ledger has no `basis` key (absent means an assumed mix). The
board projection preserves the ordered list when supplied. An observed
comparison reports only the supplied mix and its omitted-count coverage.
The trial flip controls run a separate, labelled standard-first scenario
at every mix, retaining the unknown count. Applying a flip to the trial
switches to that assumption explicitly; Undo restores the ordered list.

**Release gates on a board.** Every gate a card records, except the split's hold
gate, is a required release gate for every arm; duplicate ids merge fail over
unknown over pass.

From replay runner /6, the reserved `delivery_window` gate is global, never
the split's exception-only hold. As in serial, a stated promise longer than
the buyer deadline fails; within the deadline passes. One missing term (or
an explicit gate with neither term) is unknown. With neither term nor gate
there is no window requirement. The strictest explicit or derived state wins.
This is a release condition, not proof of elapsed time. Work consumed remains
charged. If an older mismatching receipt exactly matches the prior recorded-
gates-only projection, a recheck reports unsupported; unrelated mismatches
are not exempted and the archived answer is never a new verification.

## Explicitly unsupported in v1

Unrestricted parallel fan-out, split shipments, batch assembly, many-to-many
matching, unbounded loops, per-arm batching, and case traces whose order is
unknown and changes the verdict. Each yields a named diagnostic from the
compiler; the editor may still save an explanatory sketch.

## The hand-computable fixture

Ten eligible cases in one week. All ten receive **1 minute of intake** in a clerk
pool with 20 available minutes. The baseline (serial) requires **3 reviewer
minutes per case**. The candidate requires **1 reviewer minute per standard case
and 6 per exception**. Reviewer pool 60 minutes; all other charges zero; all
gates pass; selling price unknown. Pools are not shared across arms by accident:
both arms draw on the **same** reviewer pool.

| Exceptions e | Standard | Candidate reviewer min | Baseline reviewer min | Released at 10 completions |
|---:|---:|---:|---:|---:|
| 0 | 10 | 10 | 30 | +20 |
| 2 | 8 | 20 | 30 | +10 |
| 3 | 7 | 25 | 30 | +5 |
| 4 | 6 | 30 | 30 | 0 |
| 5 | 5 | 35 | 30 | −5 |
| 10 | 0 | 60 | 30 | −30 |

Candidate minutes = `(10 − e) + 6e = 10 + 5e`. Equality at four exceptions; five is
the first tested integer where the candidate loses on reviewer time. The decision
is published as **conditional on mix, available reviewer time and the same ten
completions**.

### Capacity scenario

Reviewer capacity 19 minutes, eight standard cases first, then both exceptions.
- Baseline: 6 complete in 18 reviewer minutes; 4 deferred.
- Candidate: 8 standard consume 8 minutes; one exception consumes 6 (14 total);
  the last exception needs 6 more and cannot acquire it → 9 complete, 1 deferred.
- With intake completed for all ten and capacity deferral allowed, intake is 10
  clerk minutes on each side. A requested-load overlay still shows candidate
  demand of 20 reviewer minutes.

### Missing-authority scenario

Sufficient capacity (60), but both exceptions lack authorization.
- Check **before** exception review: 8 standard release, 2 hold; clerk 10,
  reviewer 8.
- Check **after** exception review: 8 standard release, 2 hold; clerk 10,
  reviewer 20.
- Both produce **zero recognized revenue** when the contract says the work is
  unfunded. An unknown price on a paid service leaves revenue unknown.

## Ledger and conservation (required from the solver)

`arrived = completed + held + rejected + deferred + capacityUnknown`; every case has
exactly one terminal disposition; a held, rejected, deferred or unresolved case may
have consumed upstream work (a held case always keeps its intake cost); each arm
visit is counted once per case; a completed case earns revenue only once; the
reviewer pool is summed across both arms.

**Unknown capacity is its own outcome.** A pool whose `availableSeconds` is null
cannot say whether a step fits. A case that reaches such a step ends as
`capacity_unknown` (trace field `capacityUnknownAt`, ledger
`capacityUnknown` and `capacityUnknownByPool`), is never counted as `deferred`,
and acquires nothing from that pool. While `capacityUnknown > 0`,
`completedKnown` is false, `completed` is the certain lower bound and
`completedBounds = { min: completed, max: completed + capacityUnknown }`.
Revenue and variable cost, which multiply the completed count, are unknown too
(except a recorded price or variable cost of exactly 0), so contribution is
unknown. A recorded capacity of 0 is a known zero: every case defers and
`completedKnown` stays true. An empty cohort is flagged `emptyCohort` apart from
"zero completions".

**Unknown cost is never zero.** A pool whose `rateCentsPerHour` is absent or null has
an unknown labour cost: if it did any work, `labourKnown` and `costKnown` are false
and contribution is withheld. Only an explicit `0` is a known zero. The projection
passes null for a pool whose steps record no rate (or disagree on it) and says so.

## Money

Seconds, cents and rates are integers and money is summed exactly (BigInt): revenue
`price × completed`, variable cost `rate × completed`, labour as a ratio
`Σ seconds × centsPerHour / 3600` kept exact until a single rounding of the whole
contribution to the nearest cent, ties away from zero (the serial engine's rule).
Money fields in the ledger are decimal strings so a cent above 2^53 survives.

## Old route versus the routed week

The old route is evaluated by **the same solver**: one serial arm at the split's
`baselineSeconds` per case on the pool both arms draw on, with the same intake, pool
capacities and arrival order, and without the split, the exception hold or a
missing-classification rule. The comparison reports completions and occupied
minutes of that pool for both. Minutes are compared only at the **same number of
completions** ("minutes released" = old − routed); when the completions differ it
says so and reports the throughput difference instead of claiming minutes saved.
When either side has unresolved cases the comparison is unknown.
If an unresolved case can use a downstream pool, later claims on that pool
are also uncertain. Only guaranteed work contributes to the lower bound.
This can widen the interval; it does not guess a completion or a saving.
`requested.status` describes capacity before gates; `feasible.status`
reports release feasibility (a refusal or deferral blocks, a hold or
unresolved capacity leaves it unknown). Missing price is a money unknown,
not a release constraint.

"What would reverse the decision" is found by running the solver at every
exception count 0..N (N = classified cases) at the current capacity and reading each
run's verdict: ahead (more completions, or the same completions in fewer minutes),
tie, behind, or unknown. It is enumeration, not a closed form. At most 400 mixes
are evaluated; a capped run reports the covered interval and how many counts were
left out. With ample capacity the enumeration reproduces the mix table above (ahead
at 0–3, a tie at 4, first behind at 5).

Scenario sweeps call the same step/gate evaluator. A run of identical
arrivals (or alternating pairs) can repeat only while all successful charges
fit and no new uncertain downstream claim appears. The current ledger and
trace still execute case by case. Runner `axiom-replay/5` retains the /4
output keys but corrects capacity, feasibility, observed coverage and
sub-minute precision. Changed /4 results are not exempted as shape-only
differences; recheck reports a mismatch without rewriting the saved output.

**The run's verdict (R2-3)** uses the serial `dominance()` vocabulary
(`left | right | tie | tradeoff | undetermined`; the candidate is `right`). It is
decided by `routedDominance` over the measures this comparison states: released
cases always; every pool's occupied minutes (the compared pool and the others
alike, lower is better) only when both sides complete the same number of cases,
because minutes at different completions are never compared; and the weekly
contribution whenever either side states one (higher is better, compared as exact
cents). The candidate wins only when nothing is worse; better on one measure and
worse on another is `tradeoff` and names both; an unrecorded capacity, or a
contribution known on one side only, is `undetermined`. Deferred cases are not a
separate feasibility test: they are already the difference in released cases. The
worked capacity scenario (6 complete in 18 reviewer minutes against 9 in 14, the
completions differing) is `right`: more cases, and no stated contribution or
other pool contradicts it.

Eligibility asks each side for its own volume and its own route (R2-11): a
baseline with no demand card has a requested volume of 0 and cannot borrow the
candidate's, and a serial baseline is comparable only when its own route projects.

## Freeze and replay (W2a; drift D-01, D-08, D-09)

A board with a split freezes under **`routed-week/1`**; every other board keeps
`serial-week/1`. `ComparePanel` picks the engine from the board
(`engineForBoard`) and `web/src/replay/entry.ts` dispatches on the
`engine_version` the run names. Both call the same evaluator
(`domain/routedRun.ts: evaluateRoutedRun`), so a routed run is *verified* only
when the local runner, in a second process over the stored canonical snapshots,
produces the digest the client submitted. A request with no engine is serial, so
every earlier run replays unchanged.

**What the routed output records.** Besides `rows`, `verdict`, `currency` and
`requested_units`: `ledgers` (the aggregate ledger and requested/feasible state of
the routed week, of the old route run through the same solver, and of the baseline
when it is itself routed; the per-case trace is not stored), `eligibility`
(comparable, reasons, which kind of board each side is), `diagnostics` (the
compiler's notes per side) and `comparison` (pool, basis, completions, minutes, the
enumerated reversal and its coverage). The verified digest
(`replay.ROUTED_SEMANTIC_KEYS`) covers all of them, so a changed ledger value, a
changed eligibility decision or a changed diagnostic is a `mismatch`. The serial
keys are unchanged and serial digests are bit-identical to before.

**The server resolves the terms.** The currency, perspective, buyer deadline,
cohort, unit of work, period, quality floor and requested volume (the `contract`),
and the case set, are read from the stored candidate board, not trusted from the
caller. The case set is `[requested]` for a serial run and
`[standard, exception, missing]` for a routed one. The preview returns the resolved
`contract`, `case_set` and `contract_resolution`; a caller's own notes in the
contract are kept. A board that states no requested volume has nothing to resolve:
the caller's values are stored and the run records
`verification.contract_resolution = "caller_supplied"` (`"server"` otherwise).

**Policy identity at commit.** `policy_identity()` is `{policy_version,
engine_version, runner}`. The preview returns it; the freeze accepts
`expected_policy_version` and, inside the write transaction that stores the row,
compares the identity and the fingerprint it recomputes under the policy in force
with the ones the freeze started under. `axiom-run-policy/2` and `/3` runs stay
re-derivable (`recompute_run_fingerprint`); a new policy is a new id.

**Policy `/4` (R2-1).** A serial run's verified digest also covers `output.sweep`,
which the replay entry now computes from the two snapshots with the same
`comparisonSweep` the panel shows. A `/2` or `/3` run never digested a sweep; it
re-derives under its own shorter key set and its sweep is shown as "recorded, not
replayed". `legacy_unchecked` (a freeze without the displayed fingerprint) is
refused with 422 `legacy_unchecked_disabled` unless the operator sets
`AXIOM_ALLOW_LEGACY_UNCHECKED=1`; a run that used it records
`verification.stale_check = "unchecked"` and every label says "stale check
skipped".

| Status | Code | When |
|---|---|---|
| 422 | `engine_board_mismatch` | `routed-week/1` on a candidate with no split, or `serial-week/1` with a split on either side (`details.field = engine_version`) |
| 422 | `legacy_unchecked_disabled` | `legacy_unchecked` sent while the server does not allow it (`AXIOM_ALLOW_LEGACY_UNCHECKED` unset); send `expected_input_fingerprint` from the preview |
| 422 | `contract_mismatch` | a caller's contract term disagrees with the saved board (`details.field = contract.<term>`, `details.resolved`) |
| 422 | `case_set_mismatch` | the caller's case set disagrees with the board (`details.resolved`) |
| 409 | `policy_mismatch` | `expected_policy_version` is not the server's policy, or the policy/engine/runner/fingerprint moved between the start of the freeze and its commit; nothing is written |
| 422 | `replay_unsupported_format` | the runner rejects the request (exit 2), e.g. an engine it does not replay |
| 503 | `replay_unavailable` | a temporary runner failure; nothing is written and the same request key can be retried |
