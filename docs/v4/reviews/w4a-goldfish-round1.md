# W4a Goldfish review — round 1

**Verdict: REJECT.** The slice is largely built and the new unit and e2e legs mostly assert what the checklist claims, but the Predict-masked routed strip still leaks the requested status through the badge's status class — the very class of defect this round claims to have closed. Two independent focus/announcement owners also compete when a selected wire is removed, the refresh path UX-02 names still replaces the board silently, and the W4a.6 rescue is wired to React-Flow removal events the current canvas cannot produce. All of it is fixable in one pass; none needs redesign.

Reviewed tree: `2f13762` plus the working tree as of 2026-12-10 00:39. Files were being edited during the review; line numbers are from that snapshot.

## Findings

### F-01 · P1 · Predict-masked strip still leaks the requested status
Refs: [RoutedStatus.tsx:39](web/src/panels/RoutedStatus.tsx#L39-L41), [app.css:944](web/src/styles/app.css#L944-L946), [ResultStrip.tsx:165](web/src/panels/ResultStrip.tsx#L165-L167), [w4a-shell.spec.ts:24](tests/e2e/w4a-shell.spec.ts#L24-L32)

When `masked`, the text is replaced but the class is not: `className={"badge badge--" + summary.requestedStatus}` still applies `badge--blocked`/`--pass`/`--unknown`, and those rules colour the badge border and text. For the AP routed pack the requested status is *blocked*, and the Predict question is the binary "At 10 exceptions, can this saved route serve them?" ([predict.ts:51](web/src/domain/predict.ts#L51)) whose key is *short* — so a red badge while "masked" answers the question. The mask word is also "hidden" rather than the "•••" used by every other value, and the new e2e leg never asserts `#requested-state`. The same pattern exists in the serial strip.
**Fix:** when `masked`, render the badge with a neutral class only (no `badge--<status>`) and "•••" text; assert `#requested-state` and its class in the masked leg.

### F-02 · P2 · Two focus/announcement owners for a removed selected wire
Refs: [Blueprint.tsx:1270](web/src/screens/Blueprint.tsx#L1270-L1281), [blueprint.ts:1792](web/src/state/blueprint.ts#L1792-L1810)

The list's Remove handler announces "Wire removed." and, on a 0 ms timer, focuses the next wire's Inspect button. If that wire is selected, `deleteEdge` also runs the survivor rescue, which sets a different announcement and a `focusRequest` for the survivor card. Both are scheduled in the same tick (the rescue via the 30 ms `announce` timer in [Blueprint.tsx:228](web/src/screens/Blueprint.tsx#L228-L231)); which focus lands last, and which message the live region ends with, is timing-dependent. The new leg at [w4a-shell.spec.ts:54](tests/e2e/w4a-shell.spec.ts#L54-L67) only removes an *unselected* wire, so the contested path is untested.
**Fix:** give one owner to focus and text (e.g. let `deleteEdge` own both for a selected wire, and have the list handler defer to it), then add a leg that removes the selected wire and asserts a single, stable message and focus target.

### F-03 · P2 · A refresh that drops the selection says nothing
Refs: [blueprint.ts:1028](web/src/state/blueprint.ts#L1028-L1052)

`reloadSaved` replaces the whole graph and sets `selectedId: null` with no `rescueSelection`, no survivor focus and no message. UX-02 requires exactly this case: "When an object disappears during refresh, return focus to the nearest surviving object and explain what changed." The same gap exists in the retry-after-conflict path that calls it.
**Fix:** run the same rescue against the pre-reload graph when the previous selection is absent from the reloaded one, and let the existing live region carry the message.

### F-04 · P2 · The outline discloses less than UX-07 requires
Refs: [Blueprint.tsx:1218](web/src/screens/Blueprint.tsx#L1218-L1235), [outline.ts:37](web/src/domain/outline.ts#L37-L62)

Each row renders only the ordinal, the label and the first issue. `OutlineRow` already carries `unit`, `incoming`, `outgoing`, `neighbours` and a full `description`, but none of it is rendered, and there are no "go to upstream", "go to downstream", "go to attached source" or "return to step" actions. UX-07 asks for a row that names unit and in/out routes and provides those jumps, so the outline is not useful on its own yet.
**Fix:** render the unit and the volume in/out summaries plus four jump controls per row (or a disclosure inside the row), keeping the single roving tab stop.

### F-05 · P2 · The React-Flow removal handling is unreachable
Refs: [Board.tsx:100](web/src/canvas/Board.tsx#L100), [blueprint.ts:1266](web/src/state/blueprint.ts#L1266-L1275), [blueprint.ts:1290](web/src/state/blueprint.ts#L1290-L1292)

`deleteKeyCode={null}` disables the only built-in producer of React-Flow `remove` changes, and no other caller dispatches one (grep: only Board passes `onNodesChange`/`onEdgesChange`). The rescue/clear branches added for "node/edge remove changes" in T5 therefore cannot execute, cannot be tested, and falsely suggest that path is guarded.
**Fix:** delete the unreachable branches and cover only the store actions, or add an explicit canvas delete path and a test that exercises it.

### F-06 · P3 · Dead fallback invents the family the module says it will not invent
Refs: [edgeDetail.ts:38](web/src/domain/edgeDetail.ts#L38-L41), [edgeDetail.ts:63](web/src/domain/edgeDetail.ts#L63-L65)

`endOf` defaults a missing node to `family: "process"` and the id to the title, but `describeEdge` returns null before calling it whenever either end is missing, so the fallback is unreachable — and it contradicts the comment three lines above it that says the module must not invent a title or family.
**Fix:** pass a non-optional `BoardNode` into `endOf`, or drop the `??` fallbacks.

### F-07 · P3 · Hand-oracle comment contradicts the assertion it introduces
Refs: [edgeDetail.test.ts:60](web/tests/unit/edgeDetail.test.ts#L60-L63)

The comment reasons that "exactly [ev] would be wrong here" and then asserts `["ev"]` on the next line. As written, a reader cannot tell whether the oracle was changed and the comment left behind, which defeats the point of a hand-computed expectation.
**Fix:** state the rule once ("ends are d and s; ev attaches to d, so [ev]") and assert it.

### F-08 · P3 · The undo/redo wire-clear claim has no assertion
Refs: [w4a-shell.spec.ts:82](tests/e2e/w4a-shell.spec.ts#L82-L85)

T1/T5 claim "edge selection still cleared on undo/redo/applyGraph". The wire leg checks the `#delete-<edge>` row before and after undo/redo, but never checks the inspector or the selection, and `applyGraph` is not covered at all. A store bug that left `selectedEdgeId` set would pass this test.
**Fix:** assert `getByTestId("edge-inspector")` has count 0 after undo and after redo, and add a store-level test for `applyGraph`.
