# Wave D — M3.1 review findings and remediation

> **BLUF:** M3.1 shipped committed at `d03ff05` and its BUILD is delivered, but an
> adversarial review found **one P0 that makes its VERIFY clause false** on the
> commonest edit path, plus three P1s with a shared root cause. None of this was
> visible to the ten acceptance tests the ticket shipped with, because three of them
> cannot fail on the defect they name.

This file is the honest record. It is written while remediation is in flight, so
nothing below is marked fixed until a test proves it.

## What the ticket promised

M3.1's VERIFY clause, verbatim: *"Drop, duplicate and reorder captured events; after
catch-up the normalized client graph equals a fresh snapshot. A subscriber joins during
a commit without losing that commit."*

The review measured that first sentence and got **`NORMALIZED EQUAL: False`**.

## Findings

| # | Sev | Finding | Status |
| --- | --- | --- | --- |
| 1 | **P0** | A sibling reorder is never emitted. `writer.py:411-422` renumbers displaced siblings with a bare `UPDATE object_heads SET outline_order` — no `updated_seq` bump, no `_emit`, no `ctx.changes` entry. Only the moved node is emitted. | remediation in flight |
| 2 | P1 | A delete-then-restore cannot be represented: the tombstone predicate encodes a single transition, so a cut at the delete sequence returns an object that was deleted then. | remediation in flight |
| 3 | P1 | `build_snapshot(at_seq=N)` leaks today's placement, because `parent_id`/`outline_order` live only on `object_heads` and are joined unfiltered. | remediation in flight |
| 4 | P1 | Forking inherits post-fork placement and loses real placement, as a consequence of 1 and 3. | remediation in flight |
| 5 | P2 | A terminal run progress frame is never sent, and nothing renders progress on the client. | queued |
| 6 | P2 | `Database.snapshot()` is repeatable-read but not `READ ONLY`, and commits on exit. | queued |
| 7 | P2 | **Scope creep:** the commit changed 22 files against an allowance of 4. | recorded |
| 8 | P2 | Three of ten acceptance tests cannot fail on their named defect. | remediation in flight |
| 9–12 | P3 | Cursor parsing accepts non-ASCII digits; `created_seq IS NULL` admits un-emitted runs; dead `service(limit)` in the sync class; undo-of-an-undo commits an empty delta and leaves the object deleted. | queued |

## Why 1 is the one that matters

The renumber loop is on the ordinary drag-reorder path. `childrenOf` and the outline
both sort by `outline_order`, so after a reorder the notebook renders in the wrong
order until a full snapshot replaces it — which is precisely the "silent overwrite"
that M3's parent gate forbids:

> Two devices recover their pending work without duplicates, loss, or silent
> overwrites.

## Why the tests did not catch it

Three of the ten asserted around the defect rather than at it:

- `test_m3_1.py:129` — every `move_outline` it performs inserts at the **tail**, so
  `position == len(siblings)` and the renumber loop never executes. Deleting the loop
  outright leaves all ten tests green.
- `test_m3_1.py:192` and `:542` — publish only `create_node`, so no placement history
  exists in any concurrent comparison. Neither can see findings 3 or 4.
- `test_m3_1.py:609` — asserts presence only and never restores, so finding 2 is
  invisible.

The ticket's own summary claimed "each new assertion was proved to aim at its defect by
neutering the fix". That claim held for the `_emit` re-root fix and **did not hold for
the rest**. Recorded here so the next reader does not trust the summary over the code.

## On scope creep (finding 7)

The allowance named four files; the commit touched 22. Some of the excess is
legitimate — the re-root fix genuinely required `writer.py`, the tombstone fix
genuinely required `projection.py` — but a ticket that declares its files and then
edits eighteen more has not been reviewed against its own boundary. The honest framing:
**the boundary was wrong, not merely exceeded**, and it should have been renegotiated
before the work rather than explained after.

## What would make M3.1 provable

1. Every state change that a client must replay emits an event, and renumbering is a
   state change.
2. Presence and placement are read at the cut, not at the head.
3. Each of the four has a test that fails when its fix is reverted, with the failure
   message recorded.
