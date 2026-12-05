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

Counted from the actual run logs, not from memory. **After** the fixture change, running the
full browser suite with a live worker:

| run | result |
| --- | --- |
| 1 | 54 passed |
| 2 | **1 failed** (failing spec not captured) |
| 3 | 54 passed |
| 4 | 54 passed |
| 5 | 54 passed |
| 6 | 54 passed |
| 7 | invalid — 8 failed, worker count `NONE` |

So: **five clean runs, one failed run, one invalid run.** The flake recurred once *after* the
fix. That is a real improvement over the earlier roughly-every-other-run rate, and it is not
elimination.

The seventh run is not evidence of anything: a bare `pnpm exec playwright test` does not
start a worker, while `infra/ci/verify.sh` does. Its 8 failures all waited on
`[role="treeitem"]` — the dead-worker cascade signature. Recorded because the temptation is
to count it as a data point in one direction or the other; it is neither.

Equally important: **the gate itself has not produced a clean 54 since the fixture fix.** The
five gate logs on disk all show `1 failed` or `7 failed` (one was mid-edit, and one ran
before the fix). So the fix has not yet been confirmed *through the gate*, only through the
bare runner.

**Conclusion: improved, not proven gone.** Treat any single-spec failure as this flake until
proven otherwise; capture the failing spec NAME and its `waiting for` line before theorising,
because the name moved every time it happened.

## Update — the drag failure was a PRODUCT bug, and it is fixed

After this document was written, the `canvas_projection` failure was traced to a real defect
in `persistPosition` (`apps/web/src/canvas/notebook_canvas.tsx`): it derived
`expected_revision` from a prop that could still be stale right after a pin, so the drag was
refused as a revision conflict and the gesture was silently discarded. Full account in
`docs/waves/drag-silently-discarded.md`; fix in `486624a`.

Result on the fixed tree: **three consecutive gates printed 54 passed / CI OK**, including
the spec that had failed twice.

That changes the picture for ONE of the four symptoms. It does not explain the ones whose
signatures were different — `#topic-input` never appearing (session not visible to the app,
addressed in `fixtures.ts`) and `[data-node-id]` missing after a reload. So the honest state
is: **two distinct causes found and fixed, three consecutive clean gates, and no claim that
every future single-spec failure is impossible.** If one appears again, read the failing
assertion literally before touching the test — that is the mistake this session made twice.

## Update 2 — the drag is NOT fixed, and the measurement says so

A later ticket measured the drag spec instead of assuming it, and the result contradicted the
"fixed" claim above. Counting standalone runs of `canvas_projection.spec.ts:86`:

| tree | passes / runs | rate |
| --- | --- | --- |
| after the `expected_revision` retry (`486624a`) | 8 / 12 | 67% |
| plus `onNodeDragStop` as a second persistence trigger | 20 / 24 across two batches | 83% |

So the retry fix addressed a REAL but not the only cause, and the improvement from the second
trigger is real but modest. **A 17–25% standalone failure rate is not a flake to be tolerated;
it is an unexplained defect.** What is established about it:

- The failure is always the same: the stored coordinate stays `"0,0"` and the 20 s poll times
  out. No write happens at all — this is not a refused write.
- The drafted branch is deterministic: five probe runs all produced 9 nodes with exactly 1
  root and identical ids, so the canvas always has a node to draw and to drag. A "no root"
  explanation was tested and is dead.
- `workers: 1` and `fullyParallel: false`, so it is not test-runner contention.
- Adding `onNodeDragStop` — a second, independent trigger from React Flow's own gesture
  handling — recovers roughly half the remaining failures, which locates the residue in the
  gesture never being registered as a drag start by either path.

What is NOT established: why the synthetic press occasionally fails to start a drag when the
bounding box was just read and hovered. The next step is instrumenting React Flow's drag-start
node-class (`dragging`) during the gesture rather than adding another retry, because two
patches have now been applied without a mechanism that explains the residue.

Recorded rather than smoothed over: this spec is genuinely flaky on this machine and will
occasionally fail a gate. It has passed the gate on every full run since the second fix, but
25% standalone suggests that is luck rather than proof.

## Update 3 — the residue is explained: a duplicated worker, measured

The paragraph above is superseded. The cause has been isolated by controlled measurement, and it
is not the gesture.

**Nothing changed in the product between these two batches. The only difference was how many
`axiom.cli worker` processes were running.**

| workers | passes / runs | rate |
| --- | --- | --- |
| exactly one | **10 / 10** | 100% |
| two (one started deliberately, nothing else changed) | **7 / 10** | 70% |

Adding one worker produced a 30% failure rate on demand; removing it returned the spec to 10/10.
That reproduces the 8/12 and 9/12 measured earlier on trees where the process count was never
checked.

**Why:** a worker claims queued runs. With two, the second can claim the run the spec is waiting
on and process it elsewhere, so the write the spec polls for arrives on a schedule the spec is not
watching. It then times out on a coordinate that was never written — indistinguishable, from the
test's side, from a drag that failed to register.

This also explains why both earlier fixes helped without curing it: the `expected_revision` retry
(`486624a`) fixed a genuine refusal, and `onNodeDragStop` (`75fde9c`) added a real second persist
path. Neither can help when the run itself is being consumed by another process.

**The leak that creates it:** `Stop-Process` on the launcher does not reap the interpreter child.
Killing one launcher left four worker processes (two logical workers) running:

```
killing pid=24672   (launcher)
killing pid=22568   (its interpreter — survived)
```

A subagent that starts a worker and exits leaves it behind, and the next run is measurably
flakier. One subagent in this session measured its own change as causing a regression because its
orphaned workers were still consuming runs.

**What to do:** count processes, not logical workers —
`Get-CimInstance Win32_Process -Filter "Name='python.exe'"` filtered on `axiom.cli worker`; two
launchers is one worker, four is two. Kill by command line, not by launcher. `infra/ci/verify.sh`
already owns this precondition for its own run; the gap is manual and subagent runs. And when a
single spec fails, **check the worker count before touching the test** — three investigations this
session went into gestures and fixtures while the real variable was a duplicate consumer.

The right description is not "flaky test" but **"sensitive to a second worker consuming its run"**,
and with one worker it passes 10/10.
