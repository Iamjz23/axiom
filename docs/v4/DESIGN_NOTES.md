# Design notes — the 2026-12-07 pass

Short record of the module decisions this pass made, in the vocabulary of the codebase-design
skill: a **module** is anything with an interface and an implementation; **depth** is leverage
at the interface; a **seam** is where the interface lives. The point of each note is the
deletion test: if removing the module just moves the same complexity to N callers, it was
earning its keep.

## `bindingPoolId(result)` — one bottleneck rule

**Before:** `domain/project.ts` computed the binding pool inside `capacityKey` (blocked pools
first, then highest utilisation among pools with capacity) while `panels/OpportunityPanel.tsx`
had its own copy that skipped the blocked-first rule. Two adapters, one seam, one of them
wrong.

**After:** `bindingPoolId` is a small interface over the engine's own projection. `capacityKey`,
the driver text and the shortlist call it. The deletion test: remove it and the precedence
rule reappears in three callers, one of which already got it wrong.

## `evaluateCandidate` — one selector, three metrics

**Before:** the selector's `CandidateMetric` union covered contribution and review minutes, so
an internal-service case whose contract is throughput could not be ranked at all; the shortlist
panel defaulted every candidate to money.

**After:** the union carries `throughput`, `metricValue` and `deltaOf` own the orientation, and
the panel defaults from the pack's `mainMetric`. The interface stayed one function with one
input type; the depth grew. The `Case contract` (`PackRef`) also stopped being shallow: it used
to expose eight fields and drop the artifact, exception, rival, reversing observation and
limits that the pack already held.

## `compareEligibility` — the seam every verdict crosses

**Before:** five contract terms were checked; four more were editable and unread, and the table
printed a delta anyway. Two callers (dominance, the shortlist) each had to remember the rule.

**After:** all nine terms live in the one predicate, and `compareSides` suppresses every delta
when it returns false. Remove the module and both callers would re-implement nine comparisons
and the suppression.

## `decision_runs` — a frozen run owns its inputs

**Before:** a run stored `branch_id + rev`; one later save destroyed what it was evaluated on,
so "historical" was a label, not a fact.

**After:** schema 5 copies both canonical snapshots and stores a semantic fingerprint
(positions and revisions excluded, policy and engine version included) plus the contract, case
set and evidence manifest. The interface to a caller is still "freeze this comparison"; the
implementation now keeps the thing the caller was promised. Locality: the fingerprint rule
lives in one function, and its two regressions (a card move does not change it; changed content
does) sit on that seam.

## The latency loop (diagnosing-bugs discipline)

The handbook named a missing measurement, not a known defect. The first step was therefore a
feedback loop, not a fix: a traced run that mounts Compare, separates DOM commit from the first
painted frame, drags the real slider with the pointer, and re-reads the saved value after a
reload. It went green on the first honest run (p95 18.5 ms against a 50 ms limit), which
established that there was no performance bug to chase and that the earlier acceptance row was
a coverage gap. The loop stays in the gate as `tests/e2e/latency.spec.ts`.
