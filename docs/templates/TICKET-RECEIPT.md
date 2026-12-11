# Ticket receipt (worker self-inspection)

Use this on every decision-changing ticket. It is the handbook's ch.8
"Worker self-inspection routine" and its suggested ticket receipt, made fillable.
The point is not a ceremony: a receipt that cannot answer these questions is a
receipt that cannot be reviewed, and a green test that does not name what it
observed is not evidence.

Copy the block below into the ticket, a commit message, or a release-note appendix.
A ticket that cannot fill a line says **unknown** and names who owns finding out.
Leaving a line blank is the one thing that is not allowed.

## The receipt

~~~text
Ticket and intended user decision
Baseline commit and versions of schema, engine, projection, pack and policy
Precondition and ordinary UI action
Fixture ID, declared grain and source scope
Independent expected result, including the adverse case
Observed result before the change and after it
Test IDs, build/gate receipt and clean-control result
Retry, stale-state and recovery result
Remaining uncertainty, owner of the next check and release disposition
~~~

### What each line must contain

| Line | Fill it with | Not acceptable |
|---|---|---|
| Ticket and intended decision | the ticket id and the decision a person makes differently after this change | "improve the importer" |
| Baseline and versions | commit, schema, engine, projection, pack, policy version | "latest" |
| Precondition and entry | the state before the action and the ordinary path in (screen, route, button); the observable output on a built app | a private helper call as the only entry |
| Fixture | the fixture's id, its declared grain, and the source scope (private / shareable / synthetic) | a screenshot of an unknown file |
| Expected | a number, state or sentence computed *before* running the feature, plus the adverse case | "it works" |
| Observed | what the product did before the change and after it, with the exact figures | "looks right" |
| Test ids and control | test ids (file::name), the gate or mutation receipt, and the clean-control result | "caught" with no test name |
| Retry and recovery | stale revision, retry, concurrent edit, cancellation, unavailable provider, withheld data, restart — one concrete case for each applicable state | "handled" |
| Remaining uncertainty | what is still unknown, who checks it next, and whether the ticket ships, is parked, or is held | silence |

## The seven checks

| Check | Question the worker must answer | Evidence to attach |
|---|---|---|
| Trace the caller | Can a person reach the new code from the ordinary start screen? What happens after save and reload? | entry action, stable ids, observable output on a built app |
| Trace the fact | Which source version, row/span, unit, period and scope justify this figure? Which inputs remain assumed? | the backward path from the displayed claim to its dependencies, and one revoked-link case |
| Calculate independently | What exact small example would expose a wrong total or a missing guard? | a value computed before running the feature, with one loss, one success and one unknown |
| Break the assertion | Does the test detect the intended regression and recover under a no-op control? | the failed assertion with a named controlled variation on a disposable copy, plus a clean run |
| Challenge the proposal | What process or buyer response would erase the gain? Who receives the extra work? | a counterexample with its source or an explicit scenario label, its effect on the verdict, and the revised next question |
| Check the handoff | What happens on stale revision, retry, concurrent edit, cancellation, unavailable provider, withheld data and restart? | one concrete case per applicable state and a recovery receipt |
| Check the claim | Could an outsider mistake a hypothesis, a simulated margin, a self-report or a signed offer for cash or verified learning? | the actual exported wording with its claim class, allowed audience and current proof |

## Worked example (synthetic)

The AP release fixture is a real instance of this template; the numbers below are
the ones the receipt would carry for "hold the unapproved exception before the
exception arm" (fixtures/release/ap-series, test ids in
web/tests/unit/releaseApSeries.test.ts).

| Line | Entry |
|---|---|
| Ticket and intended decision | W7c-AP-hold · does a missing approval hold the case out of the exception arm? |
| Baseline and versions | commit `d1730c5` + working tree; schema 34; engine routed-week/1; projection schema-2; pack ap-routed/1; policy axiom-run-policy/4 |
| Precondition and entry | ten synthetic exceptions in 2026-W49, one with no approval record; Import panel → split counts → Run routed week |
| Fixture | fixtures/release/ap-series/cases.json; grain: one invoice exception; scope: synthetic; licence: repo |
| Expected | 7 standard + 2 exception + 1 held; the held case stops at missing_classification with the reason "AP-2406 has no recorded approval"; 4,320 reviewer seconds, which ties the 72-minute old route at this cohort |
| Observed | before: a missing approval was classified as standard, so ten cases released at 4,680 reviewer seconds. After: one held, nine released, 4,320 seconds |
| Test ids and control | releaseApSeries.test.ts: "holds exactly the missing-approval case and releases the rest", "ties the old route exactly at this cohort…"; clean-control: the same run at 6/3/1 reverses (4,860 > 4,320) |
| Retry and recovery | a re-run is deterministic; a changed class count changes the tie, which the fixture versions; no provider is called |
| Remaining uncertainty | the case register is synthetic; no buyer paid for this cohort; owner: M8.1 field-use ticket; disposition: ship as a worked example, keep the field claim open |

## Refusal rules

- A bare "caught", "green" or "verified" is not a result. Name the test, the
  assertion and the value.
- A claim without a fixture id and a source scope cannot be traced, so it cannot
  ship.
- An observed number that was not compared with an expected number is not a check.
- A counterexample is required for a proposal; the adverse case comes before the
  happy path.
- If the answer is unknown, write unknown, name the owner, and leave the claim
  open. Do not convert an unmeasured guess into a pass.
