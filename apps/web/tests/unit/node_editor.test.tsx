/**
 * D0 — an incoming revision must not destroy in-progress typing.
 *
 * The bug this pins: the editor resets its fields whenever the node's title or
 * body changes (`node_editor.tsx:44-49`). A change from another device arrives
 * over the event stream, the node prop updates, and the effect wipes the
 * person's half-typed text AND closes the form. The person loses work with no
 * conflict shown, which is the exact failure the autosave wave exists to remove.
 *
 * @vitest-environment jsdom
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { NodeEditor } from "../../src/notebook/node_editor";
import { createDraftStore } from "../../src/sync/draft_cache";
import type { BranchModel } from "../../src/sync/model";
import type { Node } from "../../src/api/generated";

function makeNode(overrides: Partial<Node> = {}): Node {
  return {
    node_id: overrides.node_id ?? "n1",
    revision: overrides.revision ?? 2,
    node_type: "note",
    title: overrides.title ?? "Check completeness",
    body: overrides.body ?? "By the reviewer.",
    epistemic_status: "unknown",
    citations: [],
    actor_kind: "owner",
    actor_id: "u1",
    recorded_at: "2026-12-02T00:00:00Z",
  } as Node;
}

function branchWith(node: Node): BranchModel {
  return {
    branch_id: "b1",
    name: "main",
    parent_branch_id: null,
    fork_seq: 0,
    nodes: { [node.node_id]: node },
    edges: {},
    proposals: {},
    run_states: {},
  } as unknown as BranchModel;
}

const noop = async () => {};
const noopEdit = async () => true;
// A clean store per render: draft persistence must never leak between cases.
const freshStore = () => createDraftStore(null);

describe("NodeEditor draft safety", () => {
  it("keeps typed text when the same object arrives with a new revision", async () => {
    const user = userEvent.setup();
    const original = makeNode({ body: "By the reviewer." });
    const { rerender } = render(
      <NodeEditor
        branch={branchWith(original)}
        node={original}
        onAdd={noop}
        onEdit={noopEdit}
        onConnect={noop}
        notebookId="nb1"
        userId="u1"
        branchId="br1"
        draftStore={freshStore()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Edit object" }));
    const body = screen.getByLabelText("Body") as HTMLTextAreaElement;
    await user.clear(body);
    await user.type(body, "My unsaved wording");

    // Another device commits an edit to the same object.
    const remoteEdit = makeNode({ revision: 3, body: "Their newer wording." });
    rerender(
      <NodeEditor
        branch={branchWith(remoteEdit)}
        node={remoteEdit}
        onAdd={noop}
        onEdit={noopEdit}
        onConnect={noop}
        notebookId="nb1"
        userId="u1"
        branchId="br1"
        draftStore={freshStore()}
      />,
    );

    // The person's text must survive, and the form must stay open.
    expect((screen.getByLabelText("Body") as HTMLTextAreaElement).value).toBe(
      "My unsaved wording",
    );
    // They are told the object moved, rather than silently losing either side.
    expect(screen.getByRole("status")).toHaveTextContent(/changed elsewhere/i);
  });

  it("resyncs when a *different* object is selected", async () => {
    const user = userEvent.setup();
    const first = makeNode({ node_id: "n1", body: "First body" });
    const { rerender } = render(
      <NodeEditor
        branch={branchWith(first)}
        node={first}
        onAdd={noop}
        onEdit={noopEdit}
        onConnect={noop}
        notebookId="nb1"
        userId="u1"
        branchId="br1"
        draftStore={freshStore()}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Edit object" }));
    await user.type(screen.getByLabelText("Body"), " unsaved");

    // Selecting another object must show that object's text, not the previous one.
    const second = makeNode({ node_id: "n2", title: "Other", body: "Second body" });
    rerender(
      <NodeEditor
        branch={branchWith(second)}
        node={second}
        onAdd={noop}
        onEdit={noopEdit}
        onConnect={noop}
        notebookId="nb1"
        userId="u1"
        branchId="br1"
        draftStore={freshStore()}
      />,
    );
    // A different object starts clean and closed.
    expect(screen.queryByLabelText("Body")).toBeNull();
  });
});
