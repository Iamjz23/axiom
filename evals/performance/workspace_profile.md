# M1.6 workspace profile — measured baseline

> **BLUF:** at **45 visible objects** of a 101-object notebook, p95 local selection
> feedback is **31.8 ms** on the laptop profile and **9.0 ms** on the phone profile,
> against a 100 ms budget. No miss is recorded.

The numbers below are transcribed from `workspace_profile.laptop.json` and
`workspace_profile.phone.json` in this directory — the files the spec wrote. An earlier
revision of this document quoted figures that its own artifact contradicted (a reviewer
caught it), so the rule is now explicit: **the JSON is the record, this table is a
transcription of it.** Re-run with:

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

Transcribed from the JSON artifacts, `recorded_at 2026-12-03T06:21Z`.

| Metric | Laptop 1440×900 | Phone 390×844 | Budget |
| --- | --- | --- | --- |
| Selection feedback p50 | 10.2 ms | 7.3 ms | — |
| Selection feedback p95 | **31.8 ms** | **9.0 ms** | **100 ms** |
| Selection feedback max | 33.1 ms | 9.6 ms | — |
| Full page load (cold) | 114 ms | 104 ms | — |
| Full page load (second) | 119 ms | 105 ms | — |
| Canvas switch | 168 ms | n/a | — |

Browser: Chromium headless shell `159.0.8154.6`, on this development laptop.

Sample size is 24 selections per profile, dispatched as real DOM clicks and timed
to the second painted frame, so the figure includes React's render plus layout.
That is deliberately stricter than timing the state update alone.

## There is no "cached open" win, and the earlier claim was wrong

A previous revision reported "cached open 138 ms" as an improvement over a 177 ms
first open. Those figures were stale, and the distinction was fictitious: both
measurements are full `page.goto` reloads, and on the committed run the second load is
**slower** than the first (114 → 119 ms laptop, 104 → 105 ms phone). The table says
"full page load (cold)" and "(second)" and claims nothing about caching.

A genuine warm-open path needs a measurable mechanism — snapshot already in memory, no
refetch — not a second identical reload labelled "cached".

## Honest caveats

- **Headless Chromium on a fast laptop.** A mid-range phone will be slower; the
  budget has roughly 3× headroom on the laptop profile and 11× on the phone profile,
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
