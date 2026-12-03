# AXIOM alpha — release report

**Ticket:** M3.5 · Release the two-device alpha
**Tree under test:** `173faa7` (`feat: M3.4 lossless notebook export and import`) plus the
uncommitted M3.5 changes, which are exactly:
`tests/e2e/alpha_recovery.spec.ts` (new), `evals/usability/alpha_script.md` (new), this file
(new), `docs/tickets/README.md` (one register row), and a poll-based read fix in
`tests/e2e/outbox.spec.ts` (§1.5). No product code was changed.
**Date of the machine run below:** 2026-12-03.
**Environment:** PostgreSQL 17.6 on `127.0.0.1:55432`; API on `127.0.0.1:8000`
reporting `"schema":"005_object_placements"`; provider mode `replay`.

## Gate state

| Half of the VERIFY clause | Kind of evidence | State |
| --- | --- | --- |
| Both devices recover the same accepted graph | machine | **PROVEN** |
| No unresolved data loss | machine | **PROVEN** |
| No isolation failure | machine | **PROVEN** |
| Every unavailable target and device-specific defect recorded | machine (where automated) + human | **PARTIAL** — the automated half is recorded below; real-device defects are pending |
| A participant can find the strongest caveat | **human** | **PENDING A HUMAN SESSION** |
| Time task completion; observe without coaching | **human** | **PENDING A HUMAN SESSION** |

**The alpha gate is NOT satisfied.** The machine half is proven on the committed tree; the
human half has not been performed. No participant has been observed, no completion time has
been measured, and no quote exists. Do not read anything below as a usability result.

---

## Part 1 — Machine-verified, on this tree

Every number in this section came from a command that ran on this host against the real
database and a real browser. The commands are given so the result can be reproduced rather
than believed.

### 1.1 The two-device recovery journey

```
pnpm exec playwright test tests/e2e/alpha_recovery.spec.ts --reporter=line
→ 1 passed  (desktop project; the spec creates its own phone context)
```

The spec runs in the **desktop** project only, and that is deliberate: it does not need the
`phone` project's form factor, because it constructs the phone side itself. `playwright.config.ts`
matches the `phone` project on filename (`/mobile|phone|journey|focus/`), so `alpha_recovery`
is not selected there; running it under both projects would repeat the same two-context work for
no extra evidence.

One Playwright test drives **two independent browser contexts**:

- a laptop context (Desktop Chrome, 1440×900) — the default `page` fixture;
- a phone context created with `browser.newContext({ ...devices["Pixel 7"] })`, which has its
  own cookie jar, its own `localStorage` and its own touch input.

The second context is the point. `accounting_journey.spec.ts` compares two *viewports* in one
context, so the two sides share one session, one offline queue and one in-memory model; it can
show that one device looks the same at two widths, never that two devices converge. Here the
offline queue, the draft cache and the conflict sheet are per-origin storage, so separate
storage is required to make the claim mean anything.

The journey, in order:

| # | Step | What is asserted |
| --- | --- | --- |
| 1 | Sign in **through the form** on the laptop, type `Accounting`, press Begin | the sign-in screen the participant uses is exercised, not bypassed with an API call |
| 2 | Attach the Accounting packet, draft the outline | > 2 objects; the claim *"A key-format mismatch hid an uploaded schedule"* exists with ≥ 2 citations |
| 3 | Phone signs in separately, opens the same notebook | its rendered object count equals the laptop's seeded count — a second view, not a second copy |
| 4 | Source inspection on both devices | the exact quote *"It cannot identify the uploaded PDF as the requested signed schedule"*, its locator `lines 4`, and `permitted_synthetic` are visible on each; the phone sheet has no horizontal overflow |
| 5 | Laptop commits an edit; the phone is **not** reloaded | the phone's open sheet shows the new body and converges on the laptop's revision number — the only path that can do this is the durable event/replay path |
| 6 | Phone goes offline and saves an edit | the editor says it is waiting/queued; the entry with the person's exact text is present in `localStorage` under `axiom:outbox` |
| 7 | Laptop commits a competing edit to the same object | stored revision advances |
| 8 | Phone reconnects | the conflict sheet appears on its own, showing **both** texts (`conflict-mine` / `conflict-theirs`); the merge field already contains both sides; saving closes the sheet |
| 9 | No data loss | the accepted body contains **both** the phone's and the laptop's sentences; the revision advanced by exactly **one**; nothing containing the phone's text remains queued |
| 10 | Graph agreement | `acceptedGraph(laptopSnapshot) === acceptedGraph(phoneSnapshot)` — branches, every node id, title, body, type, parent, `outline_order`, revision, epistemic status, citation set, and every edge, sorted at every level |
| 11 | Rendered agreement | both devices, after rebuilding from the server, render the same set of object titles in the outline, and that set has the same length as the graph |
| 12 | Isolation | a third context signed in as a different account gets **404** on this notebook's snapshot |
| 13 | Cancellation | a run started and cancelled reaches a terminal state; a cancelled run carries a `stop_reason`; the phone reads the **same** `run_id` in the **same** terminal `state` |

### 1.2 The agreement assertion can fail — proof by reversion

An assertion that passes in both the broken and the fixed state is not evidence. Two
reversions were run against the built client and reverted afterwards.

**(a) A broken live-replay path.** In `apps/web/src/sync/model.ts`, `applyEvent` was changed so
`node_upsert` no longer writes to the model — a live event arrives and is discarded, so a second
device can only catch up through a full snapshot. Rebuilt, re-ran, and the spec failed at step 5
(the phone's own render disagreement — the loop of record), not at step 10: a discarded live
event fails the earliest and cheapest claim first, which is what a good assertion order should
do.

```
Error: the phone is rendering a different revision
  expect(received).toBe(expected) // Object.is equality
  Expected: 3
  Received: 2
```

**(b) A device-scoped divergence in the render.** In `apps/web/src/notebook/outline.tsx`, a
narrow viewport was made to append ` (phone copy)` to every outline title — every row still
present, still tappable, header count still honest, so only a rendered-vs-rendered comparison
between two devices can see it. Rebuilt, re-ran, and the spec failed at step 11:

```
Error: expect(received).toEqual(expected) // deep equality
  - Expected  - 9      + Received  + 9
  -   "A key-format mismatch hid an uploaded schedule",
  ...
  +   "A key-format mismatch hid an uploaded schedule (phone copy)",
  ...
```

Both reversions were restored, `pnpm build` re-run, and the spec returned to `1 passed`. The
restored files show no diff against the tree.

### 1.3 The rest of the suite

```
bash infra/ci/verify.sh
→ contract ok: 10 examples, types at generated.ts
  python unit + acceptance (real PostgreSQL): 138 passed
  web typecheck: clean
  web unit: 9 files, 84 tests passed
  browser journeys: 53 passed
  CI OK
```

```
env -u PYTHONPATH uv run --project services/api python -m pytest services/api/tests/acceptance
→ 138 passed in 176.48s   (on the final tree, run separately)
```

The browser suite was run **five** times end to end: three consecutive clean runs at
**53 passed**, the `verify.sh` run above (53 passed, `CI OK`), and one earlier `verify.sh` run
that failed for the process reason recorded in §1.6. After the worker was restored, the gate
and the standalone spec both came back clean.

`pnpm build` is clean.

### 1.4 The stack must include a live worker, and this ticket lost one

The first `verify.sh` attempt on this tree failed all four `accounting_journey.spec.ts` tests at
exactly **44.2s** each — the 45s per-test timeout, not a 4xx or an assertion. The API answered
`/healthz` normally throughout. The worker process was simply **gone**: it had exited some time
after being started, and every drafted run therefore sat in `queued` until the spec timed out.

This is the trap this repository already documents, and it bit again. Restarting the worker
(`python3 infra/scripts/worker.py`), the same four tests passed in 1.2s each and `verify.sh`
printed `CI OK`. The worker was then confirmed **still alive** after both a full acceptance run
(138 passed) and a full browser run (53 passed), so the earlier death has not recurred and its
cause is not reproducible on demand; it is recorded rather than explained.

The lesson for anyone re-running this gate: **check the worker is alive, not just the API.**
`curl /healthz` being green says nothing about whether runs can complete.

### 1.5 A defect found and fixed while producing this evidence

`tests/e2e/outbox.spec.ts:67` — *"a queued write survives a reload and does not double-apply"* —
failed intermittently **in isolation**, on the untouched tree. Cause: it read `localStorage`
once, but the enqueue happens after an awaited failed `fetch`, so the read could land before the
write settled (`Expected substring: "Queued before reload"`, `Received string: ""`). The sibling
specs (`offline_conflict.spec.ts:199`) already poll for exactly this reason. The read is now a
`expect.poll`; six consecutive runs of that file passed afterwards. This is a test defect, not a
product defect, and it is recorded here because it was found during this ticket and not before.

### 1.6 The stack was stale at the start of this ticket

The API process on `:8000` and the worker were both started at 08:38, before `173faa7` landed at
09:53 and before `notebook_import.py` changed at 09:18. Both were restarted from the current tree
(`python3 infra/scripts/api.py`, `python3 infra/scripts/worker.py`) before any test above was run.
Recorded because this repo has a documented history of a "gate blocker" that was only a stale
worker.

---

## Part 2 — Pending a human session

Nothing in this part has been done. It is a plan with an instrument attached, not a result.

### 2.1 Clauses still open

| Clause | Why it cannot be automated |
| --- | --- |
| "A participant can find the strongest caveat" | discoverability is a property of a person meeting an interface; the machine can prove the caveat is *reachable*, never that it is *findable* |
| "Time task completion" | there is no task completion without a person performing the task |
| "observe without coaching" | requires an observer and a participant in the same room |
| Real-device defects | emulation is not a phone: touch targets, virtual keyboards, iOS/Android browser quirks and real network transitions are not reproduced by Playwright |

### 2.2 What is prepared

`evals/usability/alpha_script.md` — a nine-step facilitator script built on the Accounting
demonstration at `evals/cases/accounting/demo.md`, with:

- the exact sentence to say at each step, and an explicit rule not to name controls;
- a `FOUND_INTENDED` / `FOUND_OTHER` / `BLOCKED` coding for the caveat clause, because a
  different-but-defensible caveat is a pass for "found a caveat" and a finding for "the
  strongest one is discoverable" — conflating those two would be the dishonest option;
- a timing sheet where `BLOCKED` is a valid entry and must never be replaced with an estimate;
- an unavailable-targets table, so a device defect has somewhere to go other than a memory;
- the blocking rules restated: data loss blocks the alpha, isolation failure blocks the alpha,
  a coached step counts as a discoverability failure, an unavailable target is not a pass.

### 2.3 What a session must produce before M3.5 can close

1. Completed timing sheet with real seconds, or `BLOCKED` with a reason.
2. The caveat clause coded, with the participant's own words quoted if they chose differently.
3. The unavailable-targets table filled in for both devices.
4. A facilitator signature and a date on this document.

The intended answer the script codes against — the notebook's strongest single caveat — is the
limitation attached to *"A key-format mismatch hid an uploaded schedule"*: **"The extract
contains no file title or signature status. It cannot identify the uploaded PDF as the requested
signed schedule."** (`P-LIMIT`, portal extract, line 4.) The machine run proves this passage is
visible on both devices with its locator and rights label; whether a person finds it unaided is
the open question.

---

## Part 3 — Unavailable targets and device-specific defects

Automated half, from the machine run:

| Target | Device | State | Note |
| --- | --- | --- | --- |
| Hosted provider smoke | — | **BLOCKED** | no `AXIOM_HOSTED_API_KEY`; `evals/smoke/hosted_accounting.py` exits 2 without attempting a call. Every result in this report is a statement about the deterministic replay path **only** and says nothing about live model behaviour. Unchanged from M2.6. |
| Real iOS Safari | iPhone | **UNAVAILABLE** | the phone context is Chromium with Pixel 7 metrics and touch emulation, not a real iOS browser |
| Real Android Chrome | Android device | **UNAVAILABLE** | same: emulated form factor, not a device |
| Virtual keyboard behaviour | both phones | **UNAVAILABLE** | emulation does not raise an on-screen keyboard, so layout under keyboard pressure is unproven |
| Real network transition (Wi-Fi → LTE) | both | **UNAVAILABLE** | `context.setOffline` cuts the socket deterministically; a real handover has latency and partial failure that this cannot reproduce |

Device-specific defects: **none recorded**, because no real device has been used. This is an
absence of evidence, not evidence of absence.

---

## What would falsify the machine claim

Stated so a later reader can attack it rather than trust it:

- the two contexts are Chromium builds from the same Playwright version, so a WebKit- or
  Gecko-specific storage or `EventSource` bug would not appear here;
- both contexts run against one API process and one database, so a multi-region or
  multi-replica deployment is out of scope;
- the conflict exercised is the `merge` path; `keep_current` and `fork` are covered by
  `offline_conflict.spec.ts` and the M3.2 acceptance suite, not by this journey;
- the cancellation step races a fast replay provider, so it asserts the reachable terminal set
  plus the cross-device agreement, and the deterministic fencing proof lives in
  `test_m2_5.py`.

None of these weakens "both devices recovered the same accepted graph" for the configuration
tested. All of them bound it.
