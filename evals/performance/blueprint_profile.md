# M2.6 blueprint timing profile

> **BLUF:** the workspace shell paints at **115 ms** (median), and the first
> meaningful model content arrives at **918 ms**. The **803 ms gap** between them is
> the number a user actually feels, and it is reported separately because a fast
> shell over a slow run would otherwise look like a fast feature.

Measured by `tests/e2e/blueprint_profile.spec.ts`, three consecutive attempts on the
replay provider. Raw samples: `blueprint_profile.json`.

## Measurements

| Metric | Median | Samples |
| --- | --- | --- |
| First status paint (press Begin → workspace shell visible) | **115 ms** | 151, 89, 115 |
| First meaningful model content (press Draft → first object in outline) | **918 ms** | 900, 918, 953 |
| Run complete (all 9 objects present and stable) | **970 ms** | 970, 969, 988 |
| Status-to-content gap | **803 ms** | 749, 829, 838 |
| Objects produced | 9 | 9, 9, 9 |

Laptop profile, 1440×900, Chromium 159.0.8154.6. Recorded 2026-12-03.

## Why these are separate numbers

The plan asks for first meaningful model content "separately from first status
paint". Conflating them would let a regression hide:

- if the shell slowed to 900 ms but content stayed at 918 ms, a single
  "time-to-anything" metric would barely move while the product felt much worse;
- if the run slowed to 3 s with the shell unchanged, a single metric would show
  only the *later* of the two and hide that the interface was still responsive.

The spec asserts content cannot arrive *before* the shell
(`first_meaningful_content_ms >= first_status_paint_ms`). If that ever inverted,
the two events would be the same measurement and the split would be theatre.

## Costs

The replay provider is deterministic and charges nothing, so **cost is zero here
and this profile says nothing about hosted cost**. A hosted figure requires
`evals/smoke/hosted_accounting.py` to reach `status: passed`; today it reports
`blocked` because no credential is configured. That smoke records
`charged_microusd` from real usage when it does run.

Stating a cost number for the replay path would be fabricating one.

## What is not claimed

- **Not a network profile.** Everything is local; a hosted provider adds its own
  latency, which this cannot predict.
- **Not the phone profile.** The phone does not offer the Draft action in the same
  place, so the equivalent measurement there is a separate exercise.
- **9 objects is this fixture's blueprint**, not a large notebook — the 101-object
  scale profile lives in `workspace_profile.md` and answers a different question.

## Honest reading

The gap is dominated by the worker poll interval and the replay provider's
step pacing, not by rendering: 9 objects appear together rather than streaming,
which is why `first_meaningful_content` and `run_complete` are only ~50 ms apart.
If progressive streaming were wanted, that is a design change (M2's blueprint
arrives as a batch), not a performance fix.
