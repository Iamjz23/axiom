# A drag could be silently discarded (fixed)

Status: **fixed**. Recorded because it was misread as a test flake for most of a session,
and because the shape of the mistake is worth recognising again.

## What the user saw

Pin an object on the canvas, drag it — and occasionally the object snaps back to where it
was. No error they would notice, no data lost elsewhere; the gesture simply did not take.
Retrying the drag worked, so it looked like intermittency in the browser or in the test
harness rather than in the product.

## The bug

`persistPosition` in `apps/web/src/canvas/notebook_canvas.tsx` built its optimistic
concurrency token from a **prop**:

```ts
const existing = Object.values(branch.layouts).find(/* this node, view, device */);
// ...
expected_revision: existing?.revision ?? 0,
```

`branch.layouts` arrives from the store. Pinning writes a layout row (revision 1), but that
row reaches this component asynchronously. A drag that lands in the gap between the pin's
write and the store update reads `existing == undefined`, sends `expected_revision: 0`
against a server row at revision 1, and is refused as a revision conflict. The catch block
called `setError(...)` and stopped — so the refusal was reported as a banner while the
coordinate stayed put.

The narrower the gap, the rarer it is: hence roughly one failure in six, and only in a run
that had just pinned.

## The fix

The operation sets an **absolute** coordinate, not a delta, so retrying it against the
server's current revision is safe — applying it twice lands the node in the same place.
`persistPosition` now:

1. writes with the revision it can see;
2. on a `revision_conflict` only, reads a fresh snapshot, finds the row's current revision
   and writes once more;
3. surfaces any other failure exactly as before.

A non-conflict error is never retried, so a real refusal (rights, deletion, validation) is
still reported rather than papered over.

## What this cost, and the lesson

This presented as "one random spec fails per gate run, a different one each time" for four
runs, and two earlier attempts fixed the *test* instead — a poll instead of a sleep, then a
hover before the press. Both were reasonable and neither addressed the cause, because the
cause was in the product.

The lesson is not "always suspect the product". It is that **the failing assertion named the
symptom precisely** — `dragging the object did not change its stored coordinate` — and an
assertion that specific is evidence about the product, not about the harness. A test that
says "the drag did not persist" should be believed before it is made more patient.

## Honest limit

The fix is correct on its own terms: a stale revision can no longer discard a gesture. What
is **not** proven is that this was the cause of every gate failure attributed to the flake —
the failure artifacts had been overwritten before the diagnosis, so the conflict banner could
not be confirmed retroactively. Other intermittent failures in the same period had different
signatures (`#topic-input` never appearing, `[data-node-id]` missing after a reload) and were
addressed separately in `tests/e2e/fixtures.ts`.
