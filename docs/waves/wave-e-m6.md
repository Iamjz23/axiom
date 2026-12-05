# M6.6 starting facts, measured before briefing

M6.6 is the M6 capstone and the only ticket in the wave with **no Python acceptance file**
(`test_m6_6.py` is not in its file list). Its deliverables are a browser journey, an eval-case
file and a release-gate document, which means it must *chain* what M6.1–M6.5 already built rather
than add a sixth subsystem. These facts were checked so the brief starts from evidence.

## What already exists to chain

| capability | where | what M6.6 needs from it |
| --- | --- | --- |
| typed formulas | `simulation/formulas.py` (M6.1) | recompute a figure after a field observation |
| operating model, accrual vs cash | `simulation/operating_model.py` (M6.2) | unit economics after exception time doubles |
| fork + dependency graph | `simulation/scenarios.py`, `dependencies.py` (M6.3) | recompute the affected branch, preserve the baseline |
| alternatives + eligibility | `reasoning/reconstruct.py` (M6.4) | the hard-constraint and infeasible cases |
| experiment lifecycle | `reasoning/experiments.py` (M6.5) | the dated field observation that reopens the decision |
| accept/decline a proposal | `debate/resolve.py` (M5.5) | clause 2: a conclusion changes only after acceptance |
| export / replay | `export/notebook_export.py`, `import` | the "cover export and replay" requirement |

## Clause 2 has an existing precedent, not a gap

"A protected conclusion changes only after acceptance" is the shape M5.5 already implements: a
proposal is written into history, and the object's **head does not move** until a person accepts.
`_revisions()` shows `open` → `accepted` / `rejected` as distinct rows, and the decline path
leaves the claim's version rows byte-identical. So M6.6 should REUSE that discipline rather than
invent a second notion of protection.

Careful: `research/grounding.py`'s `protection_of` / `protect_local_note` is a DIFFERENT thing —
it marks a note local-only so it is never exported and no automated writer may replace its text,
and it deliberately refuses to protect anything that is not a note ("withholding it would hide the
evidence a reader needs to review it"). Do not confuse the two; a local-only note is not a
protected conclusion, and M6.6's clause is about a decision awaiting a person's accept.

## The four hard cases the ticket names

Its BUILD lists them explicitly, and each is a different kind of "no":

1. a **viable** case — the one that passes every gate
2. a **hard constraint** — a regulated sign-off or licence that no pricing can lift
3. **plausible but unverified demand** — the M6.4 precedent/interest distinction; verified demand
   is a different state and the release gate must say so
4. **changed unit economics** — exception time doubling, which is the dated field observation
5. plus an **unchanged control branch** — proving the recompute did not touch what it should not

## "Known infeasible cases yield zero launch recommendations"

M6.2 already distinguishes `infeasible_capacity` from `shortfall` precisely so this can be counted.
The gate must report **0** recommendations for the infeasible cases rather than a low-ranked one.

## "A missing adjudicated field sample leaves field benefit unverified"

This is the same refusal family as `blocked_no_sealed_cases` (M5.1's field-performance refusal) and
M5.6's `field_claim()`. Field benefit with no adjudicated sample must come out **unverified**, not
estimated, and the release gate must name it as a blocker.
