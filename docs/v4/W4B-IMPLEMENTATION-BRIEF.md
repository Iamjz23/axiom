# W4b implementation brief — launch, intent and return (UX-01)

Derived from the v4 handbook ch.6 UX-01, the approved `UX-REDESIGN-PLAN.md` W4b section,
D-60 in `2026-12-09_DRIFT_REPORT.md`, and the committed W4b.1 API (schema 33).

## What already exists

- `POST /api/blueprints` accepts an optional `intent` and inserts it in the same transaction.
- `GET /api/blueprints/{id}/intent` -> `{intent|null, rev|null}`; a legacy board is null.
- `PUT /api/blueprints/{id}/intent` with `base_rev` (CAS, 409 `intent_conflict` with
  `details.current`), and `PUT /api/blueprints/{id}/intent/seen` (`{branch_id, rev, run_id?}`).
- Intent fields: `path: role|workflow|offer`, `decision` (<=500), `decision_owner` (<=120),
  `evidence: string[]` (<=8, each <=500), `day_end_artifact` (<=300),
  `start_mode: sample|private|blank`, `pack_id?`, `source_id?`, plus `seen_*`.
- `GET /api/blueprints/{id}/decision-runs` and `GET /api/branches/{id}/decision-runs` (read the
  actual route) list frozen runs; a run carries `rev` pair, `verification_status`, output.
- The store keeps `pack` (PackRef|null) and `branches`; `hydrate` opens the remembered branch.

## Required behaviour

1. **Three paths, one wording.** The library's labels become "Understand a role",
   "Fix a workflow", "Test an offer". The ids stay `#route-role`, `#route-operation`,
   `#route-business`; `#route-prompt`/hint may change. `domain/entryRoutes.ts` carries the new
   labels and a one-line promise for each path; no behaviour of `packsForRoute` changes.
2. **Intent form** (`panels/IntentForm.tsx`), rendered in the library when a route is chosen:
   - `#intent-decision` (text, required, <=500)
   - `#intent-owner` (required, <=120)
   - `#intent-evidence` (textarea, one item per line, <=8, each <=500)
   - `#intent-artifact` (required, <=300)
   - `#intent-mode-sample` | `#intent-mode-private` | `#intent-mode-blank` (radio; sample and
     private source side by side, each with a one-line consequence)
   - `#intent-save`, `#intent-saved` (status), `#intent-error`
   The path is the selected route (send `path` accordingly). The form validates locally and
   never silently drops a value; the server remains the authority.
3. **Start with intent.** A complete form is attached to the creation call for a pack, a pasted
   source and a seed: `createProject` takes an optional intent, `api.createBlueprint` forwards
   it, and the returned intent is stored in `useBlueprint` (`intent`, `intentRev`). If the
   form is incomplete, starting remains possible (a learner can explore) but the board opens with
   `#intent-summary` reading "No intent yet — state the decision" and `#open-intent`.
4. **Intent on an open board.** Top-bar `#open-intent` opens an `intent` panel with the same
   form plus `#intent-path` and `#intent-rev` (the revision read). Save sends `base_rev`;
   a 409 `intent_conflict` shows the current revision and a reload button (`#intent-reload`)
   and never overwrites. The case brief area shows `#intent-summary`:
   path, decision, owner, artifact, evidence count, start mode.
5. **Return screen** (`panels/ReturnScreen.tsx`, workspace panel type `returnScreen`):
   - `#return-banner` appears on hydrate when an intent has a `seen_at` marker and either the
     current branch revision differs from `seen_rev`, the branch id differs, or the latest frozen
     run id differs. It says what changed and has `#open-return-screen`.
   - The panel shows: the case (decision/path/owner/artifact); `#return-last-freeze` (latest
     frozen run's metric, revisions, verification status, or "No frozen run yet"); 
     `#return-changed` (branch/rev/run deltas since `seen_*`, or "Nothing has changed since your
     last visit"); `#return-next` (one next unanswered question: the first projection diagnostic
     that names a card, else "Which record will you check first?" when evidence is empty, else
     "Do the numbers survive an edit on a fork?"); `#return-mark-seen`.
   - `#return-mark-seen` sends `PUT /seen` with the current branch, rev and latest run id, then
     removes the banner. Opening the panel does not silently mark it seen.
   - A legacy board with no intent shows no banner and no invented return state.
6. **Context survives.** Reopening the app (cold hydrate) restores the intent; a branch fork keeps
   it (the API row is per blueprint); switching branches updates the return delta but never the
   intent content.
7. **Model disabled.** Every step works with the fixture provider and no key. No AI call is made
   by the intent, return or form paths.

## Tests

- `web/tests/unit/intent.test.ts`: evidence parsing (blank lines, >8, >500), required fields,
  path labels, `returnDelta()` (rev/run/unchanged), next-question choice.
- `tests/e2e/intent.spec.ts`:
  a) blank database (delete all blueprints through `page.request` first): each of the three
     routes shows the form with the right wording, saving an intent and starting a sample stores
     it; reload shows `#intent-summary`;
  b) legacy board created through the API without intent: no summary invention, `#open-intent`
     present, saving creates it;
  c) fork keeps the intent; the return banner appears after a revision change and disappears
     after `#return-mark-seen`, and stays gone after reload;
  d) incomplete form: the sample still opens, and the summary says no intent yet.
- Update `tests/e2e/library.spec.ts`/`entry-routes.spec.ts` only for the renamed labels; keep
  every existing selector.

## Constraints

- Do not touch `api/*` (the API is committed); do not change the frozen selector contract.
- Keep `#intent-*`, `#return-*`, `#open-intent`, `#open-return-screen` ids exactly as listed.
- New panels go through the active-panel descriptor; opening a second replaces the first.
- Typecheck, web unit, build and the new e2e must pass; no unrelated edits.
