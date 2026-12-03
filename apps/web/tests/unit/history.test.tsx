/**
 * History/undo scope: a button is offered only for changes the writer can invert.
 *
 * @vitest-environment jsdom
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { History, type HistoryEntry } from "../../src/notebook/history";

function entry(overrides: Partial<HistoryEntry> = {}): HistoryEntry {
  return {
    object_id: "n1",
    branch_id: "br1",
    revision: 1,
    object_kind: "node",
    title: "Check completeness",
    epistemic_status: "unknown",
    actor_kind: "owner",
    actor_id: "u1",
    origin: "human",
    reason: "edit_node",
    seq: 5,
    command_id: "cmd-1",
    recorded_at: "2026-12-02T00:00:00Z",
    ...overrides,
  };
}

const state = {
  client: { command: vi.fn(async () => ({ receipt: {} })) },
} as never;

function renderHistory(items: HistoryEntry[], onMutated = async () => {}) {
  return render(
    <History
      state={state}
      notebookId="nb1"
      branchId="br1"
      nodeId="n1"
      onMutated={onMutated}
      load={async () => items}
    />,
  );
}

describe("history undo scope", () => {
  it("offers undo for an ordinary edit", async () => {
    renderHistory([entry({ reason: "edit_node" })]);
    expect(await screen.findByRole("button", { name: /undo this change/i })).toBeTruthy();
  });

  it("refuses to offer undo for a placement change, and says why", async () => {
    renderHistory([entry({ reason: "move_outline" })]);
    // A button here would report success and change nothing.
    expect(screen.queryByRole("button", { name: /undo this change/i })).toBeNull();
    expect(await screen.findByText(/restores content, not position/i)).toBeTruthy();
  });

  it("does not offer undo when the revision has no command bound", async () => {
    renderHistory([entry({ command_id: null })]);
    expect(screen.queryByRole("button", { name: /undo this change/i })).toBeNull();
    expect(await screen.findByText(/no command to undo/i)).toBeTruthy();
  });

  it("sends the bound command id, not the revision number", async () => {
    const command = vi.fn(async () => ({ receipt: {} }));
    const onMutated = vi.fn(async () => {});
    render(
      <History
        state={{ client: { command } } as never}
        notebookId="nb1"
        branchId="br1"
        nodeId="n1"
        onMutated={onMutated}
        load={async () => [entry({ command_id: "cmd-abc", revision: 7 })]}
      />,
    );
    await userEvent.click(await screen.findByRole("button", { name: /undo this change/i }));
    await vi.waitFor(() => expect(command).toHaveBeenCalled());
    const body = (command.mock.calls as unknown[][])[0]![1] as {
      operations: Array<Record<string, string>>;
    };
    expect(body.operations[0]).toEqual({
      kind: "undo_command",
      target_command_id: "cmd-abc",
    });
    await vi.waitFor(() => expect(onMutated).toHaveBeenCalled());
  });

  it("explains a refused undo as a later edit, with the fork remedy", async () => {
    const command = vi.fn(async () => {
      throw Object.assign(new Error("a later edit makes this inversion unsafe"), { status: 409 });
    });
    render(
      <History
        state={{ client: { command } } as never}
        notebookId="nb1"
        branchId="br1"
        nodeId="n1"
        onMutated={async () => {}}
        load={async () => [entry()]}
      />,
    );
    await userEvent.click(await screen.findByRole("button", { name: /undo this change/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/fork/i);
  });
});
