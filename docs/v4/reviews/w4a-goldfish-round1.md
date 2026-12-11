# W4a Goldfish review — round 1

**Verdict: NOT READY.** The masked strip now withholds the status text *and* its colour class, the selected-wire removal has one announcement owner, the rescue selector is scoped and CSS.escape'd, and the outline has one tab stop in code. But the wire-selection invariant still breaks on every programmatic node add, a refresh drops a selected wire with no rescue, and three tests assert around their rules rather than through them. No duplicate-announcement or event-handler loop was found on this tree. Reviewed at HEAD `96b93bf` / working tree 00:44 (files changed during the review); read-only, no tests run.

## Findings

### F-01 · P1 · stale wire selection survives every programmatic node selection
`web/src/state/blueprint.ts:1469,1565,1693,1764` (`addEvidence`, `addProcess`, `insertSplit`, `addQuestionCard`), `:1837` (`connect`), `:22`

These actions set `selectedId` directly and never clear the workspace wire. The comment at :22 says "any change of board or edit drops it", but with a wire selected, adding a card selects the new card while `selectedEdgeId` remains: the wire row keeps `data-selected`, its Inspect button keeps `aria-current`, the canvas edge stays thick, and the inspector silently switches to the node. `connect` leaves a prior selected wire in place too.
**Fix:** make every node selection go through one helper that also clears `selectedEdgeId` (or subscribe to `selectedId` becoming non-null and clear the wire), and test select-wire → add-process → no selected row / inspector is the node.

### F-02 · P2 · refresh drops a selected wire silently
`web/src/state/blueprint.ts:1055-1070`

`reloadSaved` calls `clearSelectedEdge()` and then passes `prevSelectedEdgeId: null`. `rescueSelection` returns at :45 when the pre-refresh selection was a wire, so the survivor message and focus are never produced; the edge branch of `survivorMessage` is unreachable from this caller, despite the comment promising the same rescue as a delete.
**Fix:** read `useWorkspace.getState().selectedEdgeId` before clearing and pass it; include removed edge ids in the message input. Add a reload-a-selected-wire leg.

### F-03 · P2 · survivor focus removes the card's tab stop
`web/src/screens/Blueprint.tsx:391-394`; `web/src/canvas/Card.tsx:124`

The rescue writes `tabindex="-1"` onto a card that already renders `tabIndex={0}`. React sees the prop unchanged and never restores it, so the survivor is no longer reachable by Tab after one rescue.
**Fix:** drop the `setAttribute` (a tabIndex 0 element can be focused) or restore it in cleanup; assert the survivor's `tabIndex` after focus.

### F-04 · P2 · occupied-time lead number is still duplicated
`web/src/panels/ResultStrip.tsx:26-38,162-163`; `web/src/domain/resultStrip.ts:127-133`

`MetricValue` claims occupied time "has no other line of its own", but `#requested-load` already prints `${usedMinutes} of ${availableMinutes} min`; for an occupied-time main metric the same used-minutes number is then printed again by `MetricValue`. The round-1 a11y F-05 duplicate is only fixed for throughput and contribution.
**Fix:** suppress `MetricValue` for occupied_time (the headline and requested line already carry it) or remove the used-minutes half of `#requested-load` when occupied leads; add a DOM assertion.

### F-05 · P2 · the undo/redo wire-selection test is vacuous
`tests/e2e/w4a-shell.spec.ts:85-91`

The leg removes the selected wire first; removal already clears `selectedEdgeId`. The "inspector must stay closed" assertions after undo and redo are therefore trivially true and cannot catch `undo`/`redo` forgetting `clearSelectedEdge`. `applyGraph` is not covered at all.
**Fix:** with a wire selected, perform an unrelated undoable edit (connect a wire or add a step), assert the wire is still selected, then undo/redo and assert the inspector closes; add `applyGraph`.

### F-06 · P2 · the outline roving tab stop is untested
`tests/e2e/w4a-shell.spec.ts:109-120`

The leg checks `aria-current` after a click but never the "one roving tab stop": no count of `[data-outline-id][tabindex="0"]`, no ArrowDown/ArrowUp. An implementation that leaves every row tabbable, or drops the key handler, still passes.
**Fix:** assert exactly one tab stop, ArrowDown/ArrowUp move focus and the 0, and the tab stop recovers when filtering hides the active row.

### F-07 · P3 · aria-current is used as a selection state
`web/src/canvas/Card.tsx:122`; `web/src/screens/Blueprint.tsx:1259`

`aria-current={selected}` on an `<article>` announces "current", not "selected", and does not give AT a selection state. This is not the aria-selected/option fix round-1 a11y F-14 asked for; the same attribute is also overloaded on Inspect buttons.
**Fix:** use `role="option"` + `aria-selected` in a listbox/grid (or announce selection in the live region) and keep `aria-current` only for the outline's current step.

### F-08 · P3 · the "deduped" evidence test cannot exercise deduplication
`web/tests/unit/edgeDetail.test.ts:48,60-63`

Only one evidence card (`ev`) is reachable from `e-vol`'s ends, so removing the `found.some` dedupe leaves the assertion green. The comment also reasons that `["ev"]` "would be wrong here" and then asserts `["ev"]`.
**Fix:** attach `ev` to both ends (or a second evidence card) and assert one entry; rewrite the oracle comment to state the rule once.
