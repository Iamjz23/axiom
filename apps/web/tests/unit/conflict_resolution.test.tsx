/**
 * What the sheet's three choices send, and what each one must not touch.
 *
 * A fake client records the wire calls, so these assert the contract rather than
 * the rendering: a merge must carry the *fresh* revision, a fork must pin at the
 * sequence the reader had, and keep-current must send nothing at all.
 *
 * @vitest-environment jsdom
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ConflictSheet, type ConflictState } from "../../src/sync/conflict_sheet";
import { resolveConflict } from "../../src/sync/conflict_resolution";

const conflict: ConflictState = {
  nodeId: "n1",
  label: "Completeness check",
  base: { title: "Check", body: "alpha\nbeta", revision: 2 },
  mine: { title: "Check", body: "alpha\nmine", revision: 3 },
  theirs: { title: "Check", body: "alpha\ntheirs", revision: 5 },
  notebookSeq: 41,
};

function fakeClient(overrides: {
  command?: () => Promise<unknown>;
  forkBranch?: () => Promise<{ new_branch_id: string }>;
} = {}) {
  const calls: Array<{ kind: string; body: Record<string, unknown> }> = [];
  return {
    calls,
    client: {
      command: vi.fn(async (notebookId: string, body: Record<string, unknown>) => {
        calls.push({ kind: "command", body: { notebookId, ...body } });
        return overrides.command ? overrides.command() : { seq: 42 };
      }),
      forkBranch: vi.fn(async (notebookId: string, body: Record<string, unknown>) => {
        calls.push({ kind: "fork", body: { notebookId, ...body } });
        return overrides.forkBranch ? overrides.forkBranch() : { new_branch_id: String(body.new_branch_id) };
      }),
    },
  };
}

const deps = (client: ReturnType<typeof fakeClient>["client"]) => ({
  client,
  notebookId: "nb1",
  branchId: "br1",
  newId: () => "id-1",
});

describe("resolving a conflict", () => {
  it("merges against the revision the person actually read", async () => {
    const { client, calls } = fakeClient();
    const outcome = await resolveConflict(deps(client), conflict, {
      choice: "merge", title: "Check", body: "alpha\nmine\ntheirs",
    });
    expect(outcome.kind).toBe("committed");
    const call = calls[0]!;
    const operations = call.body.operations as Array<Record<string, unknown>>;
    // The fresh revision, not the stale base and not an invented next number.
    expect(operations[0]!.expected_revision).toBe(5);
    expect(operations[0]!.kind).toBe("edit_node");
    expect(operations[0]!.node_id).toBe("n1");
    expect(calls[0]!.body.branch_id).toBe("br1");
  });

  it("forks at the sequence the reader had, then writes on the new branch", async () => {
    const { client, calls } = fakeClient();
    const outcome = await resolveConflict(deps(client), conflict, {
      choice: "fork", title: "Check", body: "my version",
    });
    expect(outcome.kind).toBe("committed");
    expect(calls.map((call) => call.kind)).toEqual(["fork", "command"]);
    // base_seq 0 inherits nothing; the pin must be the notebook the person read.
    expect(calls[0]!.body.base_seq).toBe(41);
    expect(calls[0]!.body.branch_id).toBe("br1");
    expect(calls[1]!.body.branch_id).toBe("id-1");
    // Revisions are preserved by the fork, so the pin's revision is the head's.
    const operations = calls[1]!.body.operations as Array<Record<string, unknown>>;
    expect(operations[0]!.expected_revision).toBe(5);
  });

  it("keep-current sends nothing to the server", async () => {
    const { client, calls } = fakeClient();
    const outcome = await resolveConflict(deps(client), conflict, { choice: "keep_current" });
    expect(outcome).toEqual({ kind: "discarded" });
    expect(calls).toHaveLength(0);
  });

  it("reports a second conflict instead of claiming a save", async () => {
    const { client } = fakeClient({
      command: async () => {
        throw Object.assign(new Error("moved"), {
          status: 409, code: "revision_conflict", currentRevision: 7,
        });
      },
    });
    const outcome = await resolveConflict(deps(client), conflict, {
      choice: "merge", title: "Check", body: "merged",
    });
    expect(outcome.kind).toBe("conflict");
    if (outcome.kind === "conflict") {
      expect(outcome.conflict.theirs.revision).toBe(7);
      // The person's text is untouched by the failed attempt.
      expect(outcome.conflict.mine.body).toBe("alpha\nmine");
    }
  });

  it("reports a network failure without discarding the text", async () => {
    const { client } = fakeClient({
      command: async () => { throw new TypeError("Failed to fetch"); },
    });
    const outcome = await resolveConflict(deps(client), conflict, {
      choice: "merge", title: "Check", body: "merged",
    });
    expect(outcome.kind).toBe("failed");
    if (outcome.kind === "failed") {
      expect(outcome.message).toMatch(/fetch|reach/i);
    }
  });
});

describe("ConflictSheet", () => {
  it("shows both texts, and never hides the person's words", () => {
    render(
      <ConflictSheet conflict={conflict} onResolve={() => {}} onClose={() => {}} />,
    );
    expect(screen.getByTestId("conflict-mine")).toHaveTextContent("alpha");
    expect(screen.getByTestId("conflict-mine")).toHaveTextContent("mine");
    expect(screen.getByTestId("conflict-theirs")).toHaveTextContent("theirs");
    // It names the object and both revisions, so the choice is informed.
    expect(screen.getByRole("dialog")).toHaveTextContent("Completeness check");
    expect(screen.getByRole("dialog")).toHaveTextContent(/revision 5/i);
  });

  it("offers exactly the three resolutions the ticket names", () => {
    render(
      <ConflictSheet conflict={conflict} onResolve={() => {}} onClose={() => {}} />,
    );
    expect(screen.getByRole("button", { name: /edit and merge/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /keep current version/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /fork and keep both/i })).toBeInTheDocument();
  });

  it("sends the edited merge when the person saves it", async () => {
    const user = userEvent.setup();
    const onResolve = vi.fn();
    render(
      <ConflictSheet conflict={conflict} onResolve={onResolve} onClose={() => {}} />,
    );
    const body = screen.getByLabelText(/text to save/i);
    await user.clear(body);
    await user.type(body, "edited merge");
    await user.click(screen.getByRole("button", { name: /save the merged text/i }));
    expect(onResolve).toHaveBeenCalledWith({
      choice: "merge", title: "Check", body: "edited merge",
    });
  });

  it("sends keep_current, with no text attached to it", async () => {
    const user = userEvent.setup();
    const onResolve = vi.fn();
    render(
      <ConflictSheet conflict={conflict} onResolve={onResolve} onClose={() => {}} />,
    );
    await user.click(screen.getByRole("button", { name: /keep current version/i }));
    await user.click(screen.getByRole("button", { name: /^keep the current version$/i }));
    expect(onResolve).toHaveBeenCalledWith({ choice: "keep_current" });
  });

  it("does not resolve when the person defers the decision", async () => {
    const user = userEvent.setup();
    const onResolve = vi.fn();
    const onClose = vi.fn();
    render(
      <ConflictSheet conflict={conflict} onResolve={onResolve} onClose={onClose} />,
    );
    await user.click(screen.getByRole("button", { name: /decide later/i }));
    expect(onClose).toHaveBeenCalled();
    expect(onResolve).not.toHaveBeenCalled();
  });
});
