# Wave A — M1.5: autosave, restore, reconcile two devices

> **BLUF:** The register called M1.5 "built but unproven". It is not built. There
> is no draft persistence, no conflict path, no history surface and no undo in the
> client. This card states the oracles, then the four defects, then the plan.

Baseline commit: `89c1d3c` (tree clean). Acceptance suite before this wave: **77 passed**.

---

## 1. Orphaned claims I removed from the register

The prior register said M1.5 was "exercised by hand". It was not. Evidence:

| Claim | Reality at `89c1d3c` |
| --- | --- |
| draft survives a reload | `apps/web/src/sync/draft_cache.ts` **does not exist** |
| conflict between two devices is resolvable | no conflict surface anywhere in `apps/web/src` |
| undo exists | `undo_command` appears only in `generated.ts` and the server; no UI calls it |
| autosave status is visible | `workspace_bar` shows connection state only, never pending-save state |

This is exactly the drift the EGM drift-report step exists to catch: a status the
doc asserted (DONE / exercised) that the live code contradicts.

## 2. What is real, and must not be rebuilt

- **Server undo is real.** `storage/writer.py:560,562` raises `undo_conflict` for an
  unknown or already-undone command; `domain/errors.py:65` maps it to `409`.
- **Cursor reconnect is real.** `sync/notebook_events.ts:56-101` resumes from
  `model.seq`, refetches the event range, and falls back to a snapshot on a gap.
- **A `pending` list exists** in `workspace_state.ts:38,62`, but it is a **run**
  queue fed only by `command_bar.tsx:195` after `startRun` — it is not a
  document-write queue, and `workspace.tsx:335-337` already renders it as
  `· N pending`. Its prune effect (`workspace_state.ts:180-184`) drops entries whose
  `nodeId` is absent from the selected branch, so the outbox must **not** reuse it.

So M1.5 is a **client** gap, not a protocol gap.

## 3. Oracles (written before implementation; these are the tests)

1. **Draft survives reload.** Type into the note form, reload the page, and the
   text is still there, keyed by account + notebook + node. On save it is cleared.
2. **Offline edit is queued, not lost.** With the network cut, save a rename; the
   UI states it is pending; when the connection returns the command is replayed
   once and the revision advances exactly once.
3. **A conflicting edit is refused, not merged.** Two devices both hold revision
   *n*. Device A saves (→ *n+1*). Device B's save is `409 revision_conflict`,
   device B's text is **preserved in the UI** so the person can reapply it against
   the new revision; nothing silently overwrites.
4. **Undo is a compensating command.** Undo a rename; the object returns to the
   prior text as a **new** revision (not a rewind), history shows both, and a
   second undo of the same command is `409 undo_conflict`.
5. **A stale revision is never emitted.** The client sends the revision it read;
   if the cached model advanced meanwhile, the command carries the *current*
   revision rather than a stale one.

## 4. Defects to fix

- [ ] `D1` No draft persistence → `apps/web/src/sync/draft_cache.ts` (new), wired
      into `node_editor.tsx`; must key by account + notebook + node so one account
      never sees another's text.
- [ ] `D2` No pending/offline state → `sync/outbox.ts` (new) persisting queued
      commands **together with the `command_id` they were generated with**, so a
      replay after reload is idempotent rather than a second write;
      `workspace_bar` must show `Saved · N pending` instead of claiming "Saved"
      while a write is outstanding.
- [ ] `D3` No conflict surface → `notebook/conflict_sheet.tsx` (new) offering
      *keep mine*, *keep theirs*, *edit mine against theirs*; must never merge
      silently and must never discard the person's text.
- [ ] `D4` No history or undo → `notebook/history.tsx` (new) listing revisions for
      the selected object with an undo action emitting `undo_command`.

## 5. Scope containment (YAGNI)

Out of scope, deliberately:

- Multi-user / membership editing (that is M9.4 and needs a product decision).
- Rich-text merge or operational transforms; single-owner notebooks make
  last-write-wins-with-refusal the correct, simplest contract.
- IndexedDB for the whole graph. Drafts and a command queue are small; the model
  already rehydrates from a snapshot. Adding a full local graph mirror would double
  the state authority for no measured gain.

## 6. Edge cases and failure modes to map

| Case | Required behaviour |
| --- | --- |
| Storage denied / quota exceeded | Visible message, typing still works, save still attempts |
| Sign out | Private cached drafts for that account are removed |
| Two tabs, same device | Drafts are stored **per account + notebook + node**, so two tabs share one entry: a reload in either tab can resurrect the other tab's text. This is accepted, not hidden; cross-tab sync (`BroadcastChannel`/`storage` events) is out of scope |
| Undo after a later edit by the same person | Refused with `undo_conflict`, both revisions still readable |
| Offline queue + token expiry | Queue is retained, replay prompts reauthentication, nothing is dropped |
| Reload with a pending command | The command is replayed with the **same idempotency key**, so it cannot double-apply |
| Offline command whose target moved past its expected revision | Refused as `revision_conflict` on replay; the queued text is kept and offered for reapplication, never dropped |
| Offline command whose target was deleted | Refused; the queue item is removed with a visible "the object no longer exists" note |

## 7. Gates (folded to the wave, per egm-on-hermes)

| Gate | Decision |
| --- | --- |
| Oracle probe | Run the six existing probes first; they are the baseline |
| Spec review | **Yes** — this wave touches ≥2 production files and async state |
| RED-first | Each defect gets a failing test recorded before the fix |
| Diff review | **Yes** — one reviewer over the whole wave, asked to check each new test would fail on `89c1d3c` |
| Whole-tree gate | **Yes** — `infra/ci/verify.sh` last, on the shipped tree |

### 🔍 Assumption Lifecycle Legend

- `[⚠️ UNVERIFIED]`: siloed external contract needing indisputable evidence.
- `[⏳ ACK]`: acknowledged assumption, empirically tested later.

- `[⏳ ACK]` — IndexedDB availability in the production browser. All modern targets
  have it; `fake-indexeddb` covers the tests. Fallback to `localStorage` is
  implemented so a denied/quota-limited browser degrades rather than losing text.

## 8. Facts resolved against the live code (pre-review)

These were open questions in the first draft. Each is now settled by reading the
code, not by assumption:

**Undo restores content as a new revision.** `writer.py:594-608` writes the prior
version's data with reason `undo_restore` at `head_revision + 1`, and refuses with
`undo_conflict` when any affected object moved past the command
(`writer.py:578-582`, message: *"a later edit or dependency makes this inversion
unsafe; keep both and fork instead"*). Oracle 4 is therefore testing real
behaviour, and the UI must present an undo as a forward revision, never as a
rewind.

**`command_id` is caller-supplied.** `client.ts:165-176` takes `command_id` in the
body rather than generating one, and `workspace.tsx` generates it per call site
with `crypto.randomUUID()`. So an in-memory retry can reuse the key — but the
current call sites generate a fresh id per invocation, which means a *replay after
reload* would double-apply. `D2` must therefore store the generated `command_id`
with the queued operation and replay that exact id. This is a real correction to
the plan, found before implementation.

## 9. Spec review disposition (design_critic, fresh context)

Review returned 10 findings against `0823e97`. Every one is **accepted**; the
verdict column is what the reviewer's evidence supports, not a courtesy.

| # | Sev | Finding (abbreviated) | Verdict |
| --- | --- | --- | --- |
| 1 | P0 | Oracle 5 contradicts Oracle 3: "carries the *current* revision" is silent auto-rebase, and it already passes at `89c1d3c` | **Accepted — oracle deleted.** Keep one contract: send the revision read, let the server refuse |
| 2 | P0 | An incoming SSE edit triggers `node_editor.tsx:44-49`, wiping half-typed text **and** closing the form — so Oracle 3 is violated by code `D1–D4` never names | **Accepted — new defect `D0`**, fixed first |
| 3 | P1 | `UndoCommand.target_command_id` is unobtainable: `/history` emits no `command_id`, `node_row` has none, only events carry it and the client discards them | **Accepted — `D4` re-scoped**, see §10 |
| 4 | P1 | Undo is narrower than §8 claims: skips `layout` entirely, and `move_outline` undo restores data but not placement, so a successful undo can silently no-op | **Accepted — `D4` offers undo only for create/edit/connect**, and says why |
| 5 | P1 | Oracle 1 unreachable after reload: the form only renders under `editing`, which resets to false | **Accepted — auto-restore on select + clear only on acknowledged commit** |
| 6 | P1 | Two-tab row contradicts D1's key: one key means the tabs share one store entry, so "in the form only" is false | **Accepted — stated plainly as shared per-object draft**, cross-tab sync out of scope |
| 7 | P1 | "The six existing probes" has no referent; the gate table points at nothing | **Accepted — replaced with the real commands and test files** |
| 8 | P2 | §2's `write_available`/pending claim is wrong three ways: the symbol doesn't exist, `pending` is a *run* queue fed by the command bar, and it is already rendered as `· N pending` | **Accepted — §2 corrected**; D2's goal stands, its evidence did not |
| 9 | P2 | `user_id`/`notebookId` are not available at the *write site* — `NodeEditor`'s props carry neither | **Accepted — thread them in, or persist one level up** |
| 10 | P2 | `fake-indexeddb` is imported nowhere and vitest is pinned to `environment: "node"`, so the ACK rests on a harness that does not exist; no oracle names a suite | **Accepted — each oracle now names its runner and file** |

Two of these (1 and 2) would have shipped as a plausible-looking green wave: one
because the oracle could never fail, one because the code destroys the very text the
oracle asserts survives. That is the value of reviewing the spec before the diff.

## 10. Revised plan after review

`D0` (new, first): reset the editor form only when **not dirty**, or when
`node_id` changes. An incoming revision must never overwrite in-progress typing or
close the form. An edit arriving while dirty shows an inline "this object changed
elsewhere" note instead of discarding either side.

`D4` (re-scoped): `history.tsx` lists revisions from `/history` and offers undo only
for commands the writer can actually invert — create, edit and connect. Placement
(`move_outline`) and layout are listed but **not** offered, with the reason shown:
their inversion restores content without restoring position, so the button would
report success and change nothing. To bind a revision to a command, the history
response is extended with `command_id` — an external contract change, tagged
`[⚠️ UNVERIFIED]` until a test proves the field round-trips.

### Oracle → runner, one row each

| Oracle | Runner and file |
| --- | --- |
| 1 draft survives reload | Playwright `tests/browser/autosave.spec.ts` (real browser storage) |
| 2 offline queue replays once | Playwright `tests/browser/autosave.spec.ts` with `context.setOffline(true)` |
| 3 conflicting edit refused, text kept | Playwright `tests/browser/autosave.spec.ts`, two contexts |
| 4 undo is a compensating command | Python `tests/acceptance/test_m1_5_sync.py` for the writer contract, plus Playwright for the button |
| 5 (deleted) | — |
| D0 dirty-form guard | vitest `apps/web/tests/unit/node_editor.test.tsx` with `environment: "jsdom"` in a file docblock |

### 🔍 Assumption tags this plan now needs

- `[⚠️ UNVERIFIED]` — `/history` can be extended with `command_id` without changing
  the event or snapshot contract. **RESOLVED** — the column already existed on
  `object_versions`; the projection never selected it. Proven by
  `test_m1_5_sync.py::test_history_exposes_the_command_that_made_each_revision`.
- `[⏳ ACK]` — vitest can run a jsdom test file while the project default stays
  `node`. **RESOLVED** — a `@vitest-environment jsdom` docblock works; five suites
  now use it.

## 11. Wave result

| Item | State | Evidence |
| --- | --- | --- |
| `D0` incoming revision destroys typing | **fixed** | `43e6a82`; mutation-tested (fails with the guard off) |
| `D1` drafts survive reload | **fixed** | `1cfc7f0`; 10 unit + 3 browser cases |
| `D2` offline writes queue and replay once | **fixed** | `7bb6934`; 8 unit + 2 browser cases |
| `D4` history and scoped undo | **fixed** | `c666bd1`; 5 unit + 5 acceptance checks |
| `D3` conflict sheet as a dedicated surface | **not built** | Deliberately deferred, see below |

**Why D3 was not built.** Its purpose was to stop a person losing text when two
devices collide. `D0` removes the loss at the source (the form no longer overwrites
in-progress typing), `D1` keeps the text past a reload, and `D2` distinguishes a
refusal from an outage and keeps the refused text. What remains missing is a
*dedicated* compare-and-reapply surface; today the person reopens the object, sees
their own text restored, and saves again. That is a UX gap, not a data-loss gap,
and building a third surface for it would duplicate the recovery path that already
passes its tests. Recorded here as unfinished rather than quietly dropped.

Seen in a real browser: a worker-created revision reported "no command to undo"
while its row carried a `command_id` in Postgres. Cause: the API process predated
the route change. After a restart and a direct probe, history emits the id and undo
restores the earlier body at revision 3.
