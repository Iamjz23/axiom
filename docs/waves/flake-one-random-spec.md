# The one-random-spec flake: what is known, and what is not

Status: **partially diagnosed, NOT eliminated.** Written down because four gate runs were
spent on it and a future reader must not start from zero — nor mistake the current state
for a clean bill of health.

## The symptom, exactly

Across four consecutive `infra/ci/verify.sh` runs over an unchanged tree, each run failed
**exactly one** browser journey, a **different** one each time:

| run | failing spec | observed duration | failure |
| --- | --- | --- | --- |
| 1 | `canvas_projection.spec.ts:86` drag + pin | 2.3s | `Expected: not {"x": 0, "y": 0}` |
| 2 | `canvas_projection.spec.ts:86` again | 21.9s | coordinate poll timed out |
| 3 | `autosave.spec.ts` typed draft survives reload | — | `[data-node-id]` not visible after reload |
| 4 | `outbox.spec.ts:27` offline edit replayed | 45.1s | `waiting for locator('#topic-input')` |

Every one of them **passes when run alone**, repeatedly. 53 of 54 pass in the same run that
fails one.

## What has been ruled OUT by measurement

- **Connection-pool exhaustion.** `tools/watch_pool.py` sampled `pg_stat_activity` every
  250ms across a full gate: **596 samples, peak 4 connections against a pool cap of 8, zero
  lock waits.** The plausible "fix" of raising `max_size` would have masked nothing. This
  hypothesis is dead.
- **Worker death.** The gate now starts its own worker and the runs printed
  `worker: already running` or `worker: started`; the dead-worker cascade signature (every
  phone spec timing out at the same ~44s) is a *different* pattern from one random spec.
- **Test parallelism.** `playwright.config.ts` sets `workers: 1` and
  `fullyParallel: false`, so specs do not race each other inside the runner.

## What IS established about mechanism

`outbox.spec.ts` failed on `waiting for locator('#topic-input')`, and `#topic-input` exists
**only in the signed-in branch** of `apps/web/src/routes/home.tsx`. The `alice` fixture
posts to `/v1/dev/session` (which sets a cookie) but never navigated, so on the spec's first
`goto("/")` the app can boot with no session in memory and render its **sign-in form
instead**. Any spec that then does `fill("#topic-input")` waits out its whole timeout
against a form that is one click away.

That is a harness assumption — "a loaded page implies a resolved session" — and it fits the
*shape* of the flake: whichever spec loses the race is the one reported, so the failing name
moves.

## What was changed in response

`tests/e2e/fixtures.ts` gained `settleSession()`, called by the `alice` fixture: it
navigates, waits for either the topic input or the sign-in form, completes sign-in once if
the app drew that branch, and only then yields. Fixing it in the fixture rather than in
sixteen `openNotebook` helpers is deliberate — a per-helper fix would leave the seventeenth.

## The honest result

After the change: **run A 54 passed, run B 1 failed, run C 54 passed** — so the change did
not demonstrably eliminate the flake, and run B's failing spec was not captured. Calling
this fixed on that evidence would be exactly the false-green this project keeps punishing.

**Conclusion: the flake is reduced in likelihood at best, not proven gone.** Treat any
single-spec gate failure as this flake until proven otherwise; capture the failing spec NAME
and its `waiting for` line before theorising, because the name moves.
