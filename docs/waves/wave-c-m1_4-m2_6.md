# Wave C — M1.4 canvas projection, and M2.6 close-out

> **BLUF:** M1 and M2 are closed. The work found six defects that no passing test had
> caught, including a contrast failure that my own accessibility gate had declared
> clean. Every one is fixed and the gate that missed it can now fail.

Baseline: `946274b` → **HEAD `b76bf46`**. Gate on the committed tree:
`infra/ci/verify.sh` prints **CI OK**, 39 browser journeys, 82 python acceptance
checks, 33 unit tests, typecheck and build clean.

## 1. M1.4 — the canvas had no persistence layer

The ticket names `apps/web/src/canvas/view_state.ts`. It did not exist. Worse, the
canvas passed `fitView` unconditionally to React Flow, so every branch reload re-panned
the camera — the direct opposite of the gate's "a new branch does not pan the current
viewport".

| Change | Why |
| --- | --- |
| New `view_state.ts` | camera and visual groups, device-scoped and never sent to the server: the contract has no viewport operation, and a camera is not a claim about the notebook |
| `fitView={initialCamera === null}` | re-fits only when this device has never framed the view; a saved camera is applied once |
| Layout merge fills only unplaced nodes | a stored coordinate survives, so opening a branch cannot displace what the user arranged |
| Connection editing via `connect_nodes` / `remove_edge` | containment is still refused by the API, so a drag cannot invent a second way to say "is inside" |
| Visual grouping, never `parent_id` | groups are device-local decoration; writing containment would let the tree and canvas disagree |

Proved by `canvas_projection.spec.ts` — 4 passed: outline and canvas selection agree;
pin survives reload with id, parent, outline order and coordinates intact; a new branch
changes neither the camera nor the pinned position; grouping leaves `parent_id` alone.

## 2. M1.6 — the accessibility gate had a hole

The gate's own words: fail on an inaccessible graph-only action, lost focus, or normal
text below 4.5:1.

| # | Defect | How it was found |
| --- | --- | --- |
| `A5` | `--warn` (`#8a6414`) measured **4.4756:1** on `--paper-deep` | adversarial reviewer, not my test |
| `A6` | My contrast test scanned only `p/span/h1-h3/button/label` on the landing page, so `.tag.hypothesis` — the only place `--warn` is text — was never measured | consequence of `A5` |
| `A7` | `parseRgb` understood only `rgb()`/`rgba()`; CSS custom properties keep their authored hex, so the palette audit read `null` and skipped silently | found while proving the fix could fail |

`--warn` is now `#7d5a10` (**5.24:1** on the same background, same hue family). The
contrast test now scans every element that directly contains a text node across three
states (landing, workspace with an object selected, phone layout), audits every declared
text token against every surface token, and treats an unreadable token as a failure.

**Proved by reverting the colour**: with `#8a6414` restored the strengthened test fails
on `--warn`; with `#7d5a10` it passes. That is the difference between a gate and a
decoration.

## 3. The focus defect, and why five fixes failed

Closing the inspector lost the caret. The focus log showed:

```
DIV.outline-row selected → BUTTON.quiet|Close → DIV.outline-row → BUTTON.quiet|Close
```

The restore worked and something reclaimed focus. Five attempts (rAF in the handler, a
workspace effect, removing the unmount cleanup, moving ownership to the Outline, retrying
across 20 frames) all failed or went flaky, because the cause was not React timing:

`select(null)` left `?node=<dismissed>` in the URL, and a restore effect re-selected any
node named there **whenever selection was null** — so closing the inspector re-opened it.
Both halves are fixed: the URL is cleared on dismissal, and the restore runs once per
notebook/branch instead of on every null selection. 6/6 across consecutive runs.

## 4. M2.6 — the demo exposed two missing controls

Writing the journey found that the interface could not fork or cancel at all. The API
supported both; the M2.5 acceptance suite proved the server behaviour; no control existed.

- **Fork**: added an inline labelled field (not `window.prompt`, which cannot be driven
  in an automated run and is not screen-reader friendly). Found on the way: `forkBranch`
  omitted the `{mutation: true}` argument, so the server answered 403 "Missing mutation
  token" and the action was silently dead.
- **Cancel**: `cancelRun()` existed with no caller. Now a button that appears only while
  a run is in flight.
- **Third defect**: the initial branch came from `Object.keys(branches)[0]`. Opening a
  notebook that had been forked could show the reader the copy instead of the original.
  It now picks the parent. This surfaced as two specs passing alone and failing in the
  full suite.

## 5. The suite was not isolated, and that was the real flake

Three separate times a spec passed alone and failed in a full run. The cause was not
any single assertion: **every spec shared one account handle**, so every notebook, fork
and "recent" entry an earlier spec created was still there for the next one. The test
database had accumulated **1,230 notebooks and 198 users**; specs were landing on
forked branches or queueing behind other tests' locks.

`alice` is now unique per test (file slug + pid + counter). `bob` stays fixed because
the isolation test needs a genuinely other account with a stable id. This is the fix
that mattered: retrying individual assertions would have hidden the accumulation while
it kept growing.

One genuine race remained and was fixed properly: the canvas group test clicked Group
immediately after selecting a node, before React enabled the button. It now waits for
the button to be enabled — the actual precondition.

## 6. A gate gap that no test covered

The M1 gate reads "created, arranged, saved and **inspected** on desktop and phone".
Nothing asserted inspection. `evidence_inspection.spec.ts` now does: it attaches the
Accounting packet, drafts, resolves a citation through the evidence endpoint (a citation
holds only a passage id by design, so a quote cannot drift from its source), and checks
the exact quoted text, a `lines N–N` locator and a rights label are on screen — then
repeats it on a 390×844 phone.

## 7. The hosted gate is BLOCKED, and says so

`evals/smoke/hosted_accounting.py` exits **2** with:

```json
{"status":"blocked","reason":"AXIOM_HOSTED_API_KEY is not set; no provider call was made",
 "proves":"nothing about live model behaviour","replay_separate":true}
```

The M2 gate requires replay and live-provider results to be reported separately. A
blocked smoke is not a soft pass, and the register records it as blocked in both
`specs/state.json` and the ticket register.

## 8. Measurements

| Metric | Value | Source |
| --- | --- | --- |
| p95 selection feedback, 45 visible of 101 objects | **46.4 ms** laptop / 34.3 ms phone (budget 100 ms) | `evals/performance/workspace_profile.md` |
| First status paint | **115 ms** median | `evals/performance/blueprint_profile.md` |
| First meaningful model content | **918 ms** median | same |

Reported separately because a fast shell over a slow run is not a fast feature. Costs
are zero on replay and the profile says so rather than inventing a number.

## 9. What is deliberately not done

- **D3** (dedicated conflict sheet): D0/D1/D2 remove the data loss at its source.
- **`mayReposition`**: written speculatively, never called, deleted rather than shipped
  as a second description of a rule the merge already implements.
- **Hosted smoke**: blocked, not skipped.

## 10. Honest notes

- The `run_cancel` spec first asserted the run *must* end `cancelled`. That fails
  intermittently because the replay run finishes in about a second and a browser click
  cannot reliably beat it. It now asserts the invariants that hold either way and records
  which state occurred; the deterministic proof of fenced cancellation stays in
  `test_m2_5.py`.
- The adversarial reviewer independently found the contrast defect and the missing fork
  control, which is exactly what it was dispatched to do.
