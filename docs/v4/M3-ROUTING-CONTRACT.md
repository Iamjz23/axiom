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
standard: the contract requires an explicit `missing` disposition (`hold` or a
declared arm).

**Hold.** One gate id can terminal a case with its reason. Its placement is part
of the semantics: `before_exception` charges no exception review, `after_exception`
charges it before the hold. Moving the check is a semantic edit that a graph diff
must expose.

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

`arrived = completed + held + deferred + rejected`; every case has exactly one
terminal disposition; a held or deferred case may have consumed upstream work;
each arm visit is counted once per case; a completed case earns revenue only once;
the reviewer pool is summed across both arms. Unknown capacity, unknown price and
an empty cohort are distinct results, never zero.
