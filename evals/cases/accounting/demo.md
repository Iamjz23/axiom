# Accounting demonstration — the release script

The trace this project is built to deliver, written so anyone can repeat it and
check the result against the fixture rather than against an impression.

Type **Accounting**. Inspect a client-intake claim. Discover a competing
explanation. Fork a workflow. Change one input. Return later and see both versions.

## Preconditions

| Requirement | Check |
| --- | --- |
| PostgreSQL 17.6 on port 55432 | `infra/scripts/pg.sh status` |
| API on 127.0.0.1:8000 | `curl -s http://127.0.0.1:8000/healthz` |
| Accounting packet seeded | `uv run --project services/api python -m axiom.cli seed-accounting --owner dev-dave` |
| Built client served from the API | `pnpm build` (the API serves `apps/web/dist`) |

The seed prints the notebook and branch ids. Record them here so a run is
comparable to the next one:

| Run | notebook_id | branch_id | owner |
| --- | --- | --- | --- |
| fixture | printed by `seed-accounting` | printed by `seed-accounting` | `dev-dave` |

The seed is idempotent — it derives its ids from the handle — so re-running it
returns the same notebook rather than creating a second one.

## The script

Every step names what must be **visible** and what must be **true in the
database**, because this project has already shipped a screen that looked right
while the stored data disagreed.

### 1. Start from one word (laptop)

1. Open `/`, type `Accounting`, press **Begin**.
2. A notebook opens at `/n/<uuid>`.
3. **Visible:** the title is `Accounting`; the outline is present; the status line
   shows a sequence number.
4. **True:** `GET /v1/notebooks/<id>/snapshot` returns one branch with the seeded
   objects.

### 2. Watch the blueprint arrive progressively

1. If the notebook is empty, press **Draft the starting outline**.
2. **Visible:** objects appear without a page reload; the status line advances.
3. **True:** the branch contains a `concept` titled `Accounting`, a `process`
   titled `Client intake`, and a `question`, matching
   `evals/cases/accounting/expected.json → blueprint.required_titles`.
4. **Expected, and not a defect:** the run may stop with an unresolved question.
   `allowed_unresolved: true`.

### 3. Expand a node and inspect a passage

1. Expand `Client intake` in the outline.
2. Select a claim that carries a citation.
3. Open its **Evidence** tab.
4. **Visible:** the exact quoted text, a line locator (`lines N–N`), and a rights
   label (`permitted_synthetic`).
5. **True:** the quoted characters match the stored `passages` row exactly —
   `char_start`/`char_end` reproduce the quote from the source body. A citation
   that points at the wrong words must fail here, not later.

### 4. Challenge the claim

1. Press **Challenge** on the selected claim.
2. **Visible:** a proposal appears with a competing stance; nothing is written
   until you accept.
3. **True:** the claim's `epistemic_status` remains `hypothesis`; rivals are still
   `HYPOTHESIS`; no object was overwritten.
4. Accept the proposal.
5. **Visible:** the object's revision increments.
6. **True:** human-authored body text survives the accept — the model's words do
   not replace yours. Relationships are preserved.

### 5. Fork the workflow and change one input

1. Press **Fork** on the branch.
2. **Visible:** a second branch exists; the first is unchanged.
3. **True:** the fork's objects start from the parent's state at the fork
   sequence; the parent's sequence and objects are untouched.
4. Change one input in the forked branch (edit one node's body).
5. **True:** the same object id now has different content in the two branches, and
   the parent's content is unchanged.

### 6. Cancel a run, then reopen

1. Start a run, then press **Cancel**.
2. **Visible:** the run reports a terminal state with a typed stop reason; it does
   not silently continue.
3. Reload the page.
4. **Visible:** both branches are still listed; the cancelled run is still
   cancelled; the accepted revision is still accepted.

### 7. Resume on a phone

1. Open the same notebook at 390×844.
2. **Visible:** the outline reader, no horizontal scrolling, a sheet when an object
   is tapped.
3. Select the same object as on the laptop.
4. **True:** the object id, parent, outline order, evidence links and revision
   match the laptop's snapshot exactly. A phone is a second view of one authority,
   not a second copy.

## What must be reported separately

The gate is explicit that these must never be conflated:

| Result | Meaning | How it is produced |
| --- | --- | --- |
| **Replay CI** | deterministic, fixture-backed, runs on every change | `AXIOM_PROVIDER_MODE=replay`, the default |
| **Hosted smoke** | a real provider answered | requires a credential; see `evals/smoke/hosted_accounting.py` |
| **Blocked** | no credential present | reported as blocked, never as passed |

A replay result must never be presented as evidence that a live model works. If
the hosted smoke cannot run, the honest report is **blocked**, and the replay
result stands on its own as a statement about the deterministic path only.

## Failure paths that must be exercised

These are part of the script, not optional extras — the plan names them:

- **Provider outage:** force the replay provider to fail and confirm the run
  reports a failed terminal state, and that the UI does not substitute a replay
  result for the failed live run.
- **Missing evidence:** ask a claim to cite a passage that does not exist and
  confirm the citation is refused rather than silently dropped.

## Timings to record

Captured by `evals/performance/blueprint_profile.md`. First **status paint** and
first **meaningful model content** are recorded separately, because a screen that
paints fast and then shows nothing useful is not a fast screen.
