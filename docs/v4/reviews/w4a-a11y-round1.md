# W4a accessibility & interaction review — round 1

**Verdict: NOT READY for UX-02/UX-07 exit.** One P1 (survivor focus lands on an unnamed React Flow group, not the card) and eight P2s: selector escaping, a Predict leak to AT, silent repeat announcements, duplicated metric values, an unimplemented outline model, silent wire selection, id-named edges, and card selection AT never hears.

Scope: base `2f13762`; `git diff 2f13762 -- web/src web/tests` and every untracked file read. No edits, no servers, no test runs.

---

**F-01 · P1 · `web/src/screens/Blueprint.tsx:372-375`** — The rescue never focuses the card: `[role="article"]` is an attribute selector, and `<article>` (`web/src/canvas/Card.tsx:119`) has only an implicit role, so the fallback focuses the React Flow wrapper (`role="group"`, `aria-roledescription="node"`, no accessible name). AT hears "node" while the live region says "focus moved to Challenge the bottleneck"; the e2e `closest(".react-flow__node")` check (`tests/e2e/w4a-shell.spec.ts:85-86`) passes for either element and therefore proves nothing.
*Fix:* select `article.card` (or a `data-card` hook), assert the focused element's accessible name, and announce before focusing.

**F-02 · P2 · `web/src/screens/Blueprint.tsx:370-371`** — Ids are stripped, not escaped: `replace(/["\\]/g,"")` can match another node, match nothing, or — for a newline id from an imported graph — build an invalid selector and throw inside the effect; the query is unscoped and can pick an edge `<g data-id>`.
*Fix:* `.react-flow__node[data-id="${CSS.escape(nodeId)}"]`; on a miss, drop the "focus moved" claim.

**F-03 · P2 · `web/src/screens/Blueprint.tsx:350-358`** — Predict leaks to AT: while `masked` (:426) hides the answer, the volume slider still calls `announceResult` (:1023-1029) and the live region says "10 requested, 8 feasible, Fits". The new withholding leg checks only visible nodes.
*Fix:* build the text from `masked` and assert `#result-announcement` in that leg.

**F-04 · P2 · `web/src/screens/Blueprint.tsx:365-368`** — Repeat removals are silent: setting `announcement` to the same string is a React no-op, so delete → undo → redo produces no second message.
*Fix:* clear the region, then set it in a follow-up effect or rAF.

**F-05 · P2 · `web/src/panels/ResultStrip.tsx:27-34,167-174`; `web/src/panels/RoutedStatus.tsx:47-53`** — The same count is printed twice with a singular unit: `MetricValue` renders "8 exception" (locked by `web/tests/unit/resultStrip.test.ts:86`; unit from `web/src/domain/packs/data/apException.ts:35`) right before `#feasible-units` "8 released"; occupied time repeats "42 minutes". Neither value is labelled.
*Fix:* suppress the metric value when it duplicates the released count, pluralise, and label each value.

**F-06 · P3 · `web/src/screens/Blueprint.tsx:1473,1488`; `web/src/panels/ResultStrip.tsx:16-18`** — No seed or pack sets `demand.data.period` (only evidence cards carry one), so every shipped case reads "Period: not recorded" while its card says "one week"; nothing asserts `#strip-period`, and the comment at `web/src/domain/resultStrip.ts:52-58` claims compare/outward "already read" it, but both get null and the envelope falls back.
*Fix:* record the period and assert the rendered meta.

**F-07 · P2 · `web/src/screens/Blueprint.tsx:1236-1245`; `web/src/inspector/EdgeInspector.tsx:25-31`** — Inspect is `aria-pressed` with no `aria-controls`/`aria-expanded`, never toggles off (a second press is a no-op; only "Done" releases), and selecting a wire swaps the far-side inspector with no focus move or announcement; the inspector has no `aria-labelledby`.
*Fix:* expanded state, label or announce the panel, or focus its heading.

**F-08 · P2 · `web/src/canvas/Board.tsx:30-53`** — Wires are announced by ids: `styledEdges` never sets `ariaLabel`, so React Flow names a focusable edge "Edge from apr-split to apr-standard"; the rail's human label is unused and selection is not exposed.
*Fix:* `ariaLabel: edgeLabel(edge, nodes)` and `aria-current`.

**F-09 · P3 · `web/src/state/blueprint.ts:1792-1810`; `web/src/screens/Blueprint.tsx:1246-1254`** — Removing a wire that is not selected destroys the focused button and nothing else: `deleteEdge` rescues only when `selectedEdgeId === id`, so focus falls to `<body>`.
*Fix:* move focus to the next wire control and announce the removal.

**F-10 · P2 · `web/src/screens/Blueprint.tsx:1200-1217`; `web/src/domain/outline.ts:5-10,43-64`** — Outline rows deliver a third of the model: `description`, `incoming`, `outgoing`, `unit` and `neighbours` are computed and never rendered, though the module promises "see each step's incoming and outgoing wires … jump to a neighbour". No go-to action exists.
*Fix:* description via `aria-describedby`, wire and unit text, and per-neighbour "Go to" buttons.

**F-11 · P3 · `web/src/screens/Blueprint.tsx:421-425,1220-1222`** — A filter that hides the selected card also drops its `aria-current` and silently moves the tab stop; "No steps match." is a plain `<p>` with no status role and no count.
*Fix:* a polite "3 of 8; selected card hidden" status.

**F-12 · P3 · `web/src/styles/app.css:730-733` vs `web/src/styles/tokens.css:97-104`; `web/src/styles/edge.css:7-8`** — Focus and selection are identical: the card draws the same 3px ring for both, a focused edge is the selected wire's 3px stroke, and there is no `forced-colors` rule in the tree.
*Fix:* a distinct focus style, a `forced-colors` rule using `Highlight`, and a second selection cue.

**F-13 · P3 · `web/src/styles/app.css:1015-1019`** — At ≤960 px `.canvas-column { order: -1 }` lifts the canvas above the rail while the rail stays first in DOM/tab order, so focus at 900 px jumps below the visible canvas; the 900 px journey never checks order.
*Fix:* reorder the DOM at the breakpoint.

**F-14 · P2 · `web/src/canvas/Card.tsx:119-130`** — Enter/Space selects a card but nothing is announced, and `aria-pressed` on an `<article>` (role `article`) is unsupported, so the selected object never reaches AT; focus also draws the selected ring (F-12).
*Fix:* `option`/`button` semantics with `aria-selected` (or a live message) and a distinct ring.
