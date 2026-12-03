/**
 * What each conflict choice actually sends.
 *
 * Kept out of the component so the three paths can be unit-tested against a fake
 * client, and so the sheet cannot grow a fourth, untested way to write.
 *
 * The precondition rule, which is the whole point of the ticket:
 *  - `merge` re-sends the person's body with `expected_revision` set to the
 *    revision they actually read in the sheet. If the object moves again between
 *    opening the sheet and pressing save, that save is refused too — and the
 *    person is shown the new conflict instead of overwriting it.
 *  - `fork` first pins the notebook at the sequence the person was reading, then
 *    writes their text on the NEW branch, whose revisions match the parent's at
 *    the pin. The parent is never written to.
 *  - `keep_current` sends nothing. It is a decision to discard, so it is the one
 *    path that removes the queued entry and clears the draft.
 */
import type { ApiError } from "../api/client";
import type { ConflictDecision, ConflictState } from "./conflict_sheet";

/** The wire calls the resolver needs; the app passes its real client. */
export type ResolutionClient = {
  command: (
    notebookId: string,
    body: {
      schema_version: 1;
      command_id: string;
      branch_id: string;
      operations: unknown[];
    },
  ) => Promise<unknown>;
  forkBranch: (
    notebookId: string,
    body: {
      branch_id: string;
      new_branch_id: string;
      name: string;
      base_seq: number;
      command_id: string;
    },
  ) => Promise<{ new_branch_id: string }>;
};

export type ResolutionDeps = {
  client: ResolutionClient;
  notebookId: string;
  branchId: string;
  newId: () => string;
};

export type ResolutionOutcome =
  | { kind: "committed"; branchId: string; commandId: string }
  | { kind: "discarded" }
  | { kind: "conflict"; conflict: ConflictState }
  | { kind: "failed"; message: string };

function conflictFrom(error: unknown, conflict: ConflictState): ConflictState | null {
  const api = error as ApiError | undefined;
  if (api?.code !== "revision_conflict") return null;
  const current = api.currentRevision;
  if (typeof current !== "number") return null;
  // The object moved again during this resolution. Its text is not in the
  // error, so the caller must refresh before offering another merge; the
  // revision is carried so the sheet cannot claim to be resolving the old one.
  return {
    ...conflict,
    base: { ...conflict.base, revision: conflict.theirs.revision },
    theirs: { ...conflict.theirs, revision: current },
  };
}

function message(error: unknown): string {
  const api = error as ApiError | undefined;
  if (api?.message) return api.message;
  return error instanceof Error
    ? error.message
    : "The save did not reach the server. Your text is kept.";
}

export async function resolveConflict(
  deps: ResolutionDeps,
  conflict: ConflictState,
  decision: ConflictDecision,
): Promise<ResolutionOutcome> {
  const { client, notebookId, branchId } = deps;

  if (decision.choice === "keep_current") {
    return { kind: "discarded" };
  }

  if (decision.choice === "merge") {
    const commandId = deps.newId();
    try {
      await client.command(notebookId, {
        schema_version: 1,
        command_id: commandId,
        branch_id: branchId,
        operations: [{
          kind: "edit_node",
          node_id: conflict.nodeId,
          // The revision the person just read in the sheet, not the one they
          // started from and not today's head.
          expected_revision: conflict.theirs.revision,
          patch: { title: decision.title.trim(), body: decision.body },
        }],
      });
      return { kind: "committed", branchId, commandId };
    } catch (error) {
      const again = conflictFrom(error, conflict);
      if (again) return { kind: "conflict", conflict: again };
      return { kind: "failed", message: message(error) };
    }
  }

  // Fork: pin at the sequence the reader had, then write on the new branch.
  const newBranchId = deps.newId();
  const name = `My version of “${conflict.label}”`.slice(0, 160);
  try {
    await client.forkBranch(notebookId, {
      branch_id: branchId,
      new_branch_id: newBranchId,
      name,
      // base_seq 0 inherits nothing; the pin must be the sequence that holds the
      // text the person was reading.
      base_seq: conflict.notebookSeq,
      command_id: deps.newId(),
    });
  } catch (error) {
    return { kind: "failed", message: message(error) };
  }

  const commandId = deps.newId();
  try {
    await client.command(notebookId, {
      schema_version: 1,
      command_id: commandId,
      branch_id: newBranchId,
      operations: [{
        kind: "edit_node",
        node_id: conflict.nodeId,
        // The fork copies the parent at `notebookSeq`, so its node sits at the
        // revision the parent had there — the current one, not the person's
        // stale base. Using the base revision here would be refused by the
        // fork's own precondition check.
        expected_revision: conflict.theirs.revision,
        patch: { title: decision.title.trim(), body: decision.body },
      }],
    });
    return { kind: "committed", branchId: newBranchId, commandId };
  } catch (error) {
    const again = conflictFrom(error, conflict);
    if (again) return { kind: "conflict", conflict: again };
    return { kind: "failed", message: message(error) };
  }
}
