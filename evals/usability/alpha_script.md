# Alpha usability script — the two-device Accounting session

**Status: NOT YET RUN WITH A PARTICIPANT.** This is the instrument, not a result.
No session has been observed, no timings have been recorded, and no participant
quote exists anywhere in this repository. The clauses it measures are listed as
PENDING in `docs/releases/alpha.md`.

**Facilitator note.** Read the participant only the *goal* line of each step. Do
not name a control, do not point at the screen, and do not answer a "where is
it?" question with a location. If a participant is stuck for more than two
minutes, record `BLOCKED · <step>` with what they tried and move on. A blocked
step is a finding; a coached step is a lost finding.

## Session shape

| Property | Value |
| --- | --- |
| Devices | one laptop (≥ 1280×800) and one phone (touch, ≤ 640 CSS px wide), both signed in as the same account |
| Participant | someone who has not seen AXIOM before this session |
| Facilitator | one person, reading this script and timing, not helping |
| Evidence | screen recording of both devices, plus the facilitator's timing sheet |
| Duration | 45 minutes budgeted, 30 minutes typical |
| Data | a throwaway account created for this session only |

Record on the sheet, before the session: date, facilitator initials, device
models, browser versions, and the commit under test (`git rev-parse HEAD`).

## The notebook script

The task is the Accounting demonstration at `evals/cases/accounting/demo.md`.
Participants work on the real notebook; this script only orders the session and
names what to time. Where this document and `demo.md` disagree about the
product, `demo.md` wins.

### Step 0 — Baseline (no timing)

Facilitator actions, before the participant is in the room:

1. `python3 infra/scripts/api.py` and `python3 infra/scripts/worker.py`, then
   **confirm the worker process is actually alive** — the API answering `/healthz`
   says nothing about whether runs can complete, and a dead worker presents as
   every run sitting in `queued` until a step is marked blocked for no reason the
   participant can see.
2. Confirm `curl -s http://127.0.0.1:8000/healthz` reports
   `"schema":"005_object_placements"`.
3. Create the session account and note its handle.

**Timer starts when the participant first touches the laptop.**

### Step 1 — Sign in (laptop)

> **Say:** "Sign in, then start a notebook about Accounting."

**Observe:** do they find the sign-in form without being told it is there? Do
they hesitate over what to type in the identity field?

**Record:** time to the notebook opening. Any question they ask, verbatim.

### Step 2 — Get the outline (laptop)

> **Say:** "Get a starting outline for this notebook."

**Observe:** do they attach the reference material before drafting, or draft
first and only then discover there is nothing to cite? Both are legitimate; the
second is a finding about the empty state's guidance.

**Record:** time to a non-empty outline. Whether they read the empty-state text.
Whether they pressed "Attach reference material" before "Draft the starting
outline" (Y/N) — no prompting either way.

### Step 3 — Inspect a source (laptop)

> **Say:** "Pick one claim and show me the exact words it is based on."

**Observe:** can they reach the Evidence tab? Do they understand the line
locator (`lines 4–4`) and the rights label (`permitted_synthetic`)? Do they
notice the quote is the source's own words rather than a summary?

**Record:** time to a visible quote with a locator. Whether they said out loud
what the locator meant. Any misinterpretation, verbatim.

### Step 4 — Find the strongest caveat (laptop) — **the clause under test**

> **Say:** "This notebook is making an argument. What is the single strongest
> reason to doubt it? Find it in the notebook and read it to me."

**Observe, do not help.** The intended answer is the limitation attached to
*"A key-format mismatch hid an uploaded schedule"*: **"The extract contains no
file title or signature status. It cannot identify the uploaded PDF as the
requested signed schedule."** (passage `P-LIMIT`, portal extract, line 4).

A participant may legitimately choose a different caveat — the open question
*"Who decides a packet is complete?"*, or the un-watched client behaviour in the
coordinator's note. **A different-but-defensible answer is a PASS for "can find a
caveat" and a FINDING for "the strongest one is discoverable."** Record which.

**Record:**
- `FOUND_INTENDED` / `FOUND_OTHER` (quote what they read) / `BLOCKED`
- time from the question to the quote being read aloud
- whether they arrived by the outline, by searching, or by accident

### Step 5 — Take it to the phone

> **Say:** "Continue this on the phone. Same notebook, same account."

**Observe:** do they find the notebook again (Recents, URL, or a typed address)?
Does the phone show the same objects? Do they try to scroll sideways?

**Record:** time to the notebook open on the phone. Whether any object was
missing on the phone (count both devices). Whether they attempted a horizontal
scroll.

### Step 6 — Offline edit, on the phone

> **Say:** "Turn off the network on the phone, then add a sentence to the claim
> you were just reading."

**Observe:** does the product tell them the edit is waiting? Do they believe it
will be sent later? Do they look for a manual "retry"?

**Record:** time from network-off to a saved-looking message. The exact text
they typed. Whether they asked whether their words were safe.

### Step 7 — Reconnect, and resolve one conflict

Facilitator, while the phone is offline: on the laptop, edit **the same object's
body** and save. That creates the conflict the participant now has to resolve.

> **Say:** "Turn the network back on."

**Observe:** does a conflict sheet appear on its own? Do they understand that
both texts are theirs/the other device's? Which of the three choices do they
pick (merge / keep current / fork), and can they say why?

**Record:** time from reconnect to a closed sheet. The choice made. Whether they
read the merged text before saving (Y/N). Whether they could explain, afterwards,
what would have happened if they had chosen differently.

### Step 8 — Cancel a run, then reopen

> **Say:** "Start a new run and then stop it. Then check it is still stopped."

**Observe:** can they find Cancel while the run is in flight? Do they trust that
it stopped? Does reopening show a terminal state rather than a spinner?

**Record:** time to a visible Cancel. Whether they found it before the run
finished on its own (Y/N — the replay provider is fast, so N is not a defect).
Whether the reopened state matched what they expected.

### Step 9 — Close

> **Say:** "Anything you would not trust this notebook to do yet?"

**Record verbatim.** Do not defend the product. Do not explain a limitation they
found — write it down.

## Timing sheet

One row per step. `BLOCKED` is a valid entry and must never be filled in with an
estimate.

| Step | Start | End | Seconds | Outcome | Notes |
| --- | --- | --- | --- | --- | --- |
| 1 Sign in | | | | | |
| 2 Outline | | | | | |
| 3 Inspect source | | | | | |
| 4 Strongest caveat | | | | FOUND_INTENDED / FOUND_OTHER / BLOCKED | |
| 5 Phone handoff | | | | | |
| 6 Offline edit | | | | | |
| 7 Conflict | | | | merge / keep / fork | |
| 8 Cancel | | | | | |
| 9 Close | | | | | |

## Unavailable targets and device defects

Every step that could not be attempted is recorded here with its reason. A blank
row is a claim that the step ran.

| Target | Device | What happened | Severity | Owner |
| --- | --- | --- | --- | --- |
| | | | | |

## Blocking rules

Read these before deciding whether the session passed.

- **Data loss blocks the alpha.** If any text the participant typed is absent
  from the accepted graph afterwards, the alpha does not ship.
- **Isolation failure blocks the alpha.** If either device can see a notebook
  belonging to another account, the alpha does not ship.
- **A coached step is not a pass.** If the facilitator had to point, the step is
  recorded as `COACHED` and counts as a failure of discoverability, not of the
  participant.
- **An unavailable target is not a pass.** A feature that could not be reached on
  a real device is recorded as unavailable, with the device named.

## What this session can and cannot conclude

It can conclude whether one person, unaided, completed the Accounting trace on
two devices and found a caveat. It cannot conclude anything about a population:
one participant is one participant. Do not report a single session's timing as a
performance figure — `evals/performance/` owns those, and they are measured
separately.

The machine half of the same gate — both devices recovering the same accepted
graph, with no data loss and no isolation failure — is proven by
`tests/e2e/alpha_recovery.spec.ts` and does not need a human. See
`docs/releases/alpha.md` for which clauses are which.
