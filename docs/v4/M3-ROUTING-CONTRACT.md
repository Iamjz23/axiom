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

"What would reverse the decision" is found by running the solver at every
exception count 0..N (N = classified cases) at the current capacity and reading each
run's verdict: ahead (more completions, or the same completions in fewer minutes),
tie, behind, or unknown. It is enumeration, not a closed form. At most 400 mixes
are evaluated; a capped run reports the covered interval and how many counts were
left out. With ample capacity the enumeration reproduces the mix table above (ahead
at 0–3, a tie at 4, first behind at 5).
