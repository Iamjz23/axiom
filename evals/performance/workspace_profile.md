# M1.6 workspace profile — measured baseline

> **BLUF:** at **45 visible objects** of a 101-object notebook, p95 local selection
> feedback is **46 ms** on the laptop profile and **34 ms** on the phone profile,
> against a 100 ms budget. No miss is recorded.

The numbers below are not estimates. They come from
`tests/e2e/workspace_profile.spec.ts`, which ran in Chromium and wrote
`workspace_profile.laptop.json` and `workspace_profile.phone.json` into this
directory. Re-run with:

```
axiom.cli seed-scale --owner dev-scale --nodes 101   # once, to create the fixture
pnpm exec playwright test tests/e2e/workspace_profile.spec.ts
```

## Fixture

| Property | Value |
| --- | --- |
| Notebook id | `fcd85355-ef12-5921-8cba-f27a6a067dce` |
| Objects seeded | **101** (5 roots → 24 sections → 72 leaves) |
| Seeded through | `axiom.cli seed-scale`, i.e. `commit_command` — the same path the API uses |
| Why not direct inserts | rows inserted by hand would not exercise the writer, projection or outline walk |

The fixture is deterministic: `seed_notebook_id(handle, nodes)` is a `uuid5`, and
the plan builder is pure, so the same command reproduces the same 101 objects.

## Visible-node count

**45 of 101** at the measured moment, both profile sizes.

This is the number the plan asks to be *documented* rather than assumed, because
"seeded" and "visible" are deliberately different here:

- the outline draws only the expanded walk, so a collapsed notebook shows 5 rows;
- the profile expands branches with the same keyboard gestures a reader uses
  (`ArrowRight` to open, `Home` to restart the sweep) until no further branch opens;
- the remaining 56 objects are leaves under sections the sweep could not reach in
  the configured passes — they are reachable, just not expanded for the measurement.

Reporting 101 would overstate what was on screen; reporting 5 would understate it.

## Measurements

| Metric | Laptop 1440×900 | Phone 390×844 | Budget |
| --- | --- | --- | --- |
| Selection feedback p50 | 18.7 ms | 12.9 ms | — |
| Selection feedback p95 | **46.4 ms** | **34.3 ms** | **100 ms** |
| Selection feedback max | 51.4 ms | 36.1 ms | — |
| First open (cold) | 177 ms | 143 ms | — |
| Cached open | 138 ms | 124 ms | — |
| Canvas switch | 186 ms | n/a | — |

Browser: `159.0.8154.6` (Playwright Chromium headless shell).
Recorded 2026-12-03. Machine: this development laptop.

Sample size is 24 selections per profile, dispatched as real DOM clicks and timed
to the second painted frame, so the figure includes React's render plus layout.
That is deliberately stricter than timing the state update alone.

## Honest caveats

- **Headless Chromium on a fast laptop.** A mid-range phone will be slower; the
  budget has roughly 2× headroom on the laptop profile and 3× on the phone profile,
  which is the margin this measurement can actually justify.
- **The canvas switch is desktop-only** because the phone layout has no mode
  toggle — that is product behaviour, not a missing measurement.
- **45 visible is the measured state, not the maximum.** The profile does not
  claim to have had all 101 on screen; see above.
- **p95 is not p99.** With 24 samples the 95th percentile is close to the maximum,
  which is why max is reported alongside it.

## What this would catch

A regression that put selection feedback over 100 ms at this node count now fails
`workspace_profile.spec.ts` (it asserts `p95 < 100`) *and*
`workspace_accessibility.spec.ts` (the same budget, measured on a small notebook).
Two independent measurements of the same promise, at different scales.
