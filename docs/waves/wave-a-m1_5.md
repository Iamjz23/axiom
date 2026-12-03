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
- **A `write_available`/pending list exists** in `workspace_state.ts:38,62` but is
  never persisted and never surfaced.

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
| Two tabs, same device | Each tab's draft is keyed by node; last write wins *in the form only*, never in the server |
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

**Account identity is available for draft keying.** `client.ts:40` exposes
`session.user.user_id`, so drafts are keyed
`axiom:draft:<user_id>:<notebook_id>:<node_id>` and signing out purges that
prefix.
