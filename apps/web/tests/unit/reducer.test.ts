import { describe, expect, it } from "vitest";
import type { Event as NotebookEvent, Node, Snapshot } from "../../src/api/generated";
import {
  ancestors,
  applyEvent,
  applyEvents,
  childrenOf,
  modelFromSnapshot,
  neighbours,
  openProposals,
  outlineRows,
  type BranchModel,
  type NotebookModel,
} from "../../src/sync/model";

/** The single branch of the fixture model; asserts presence so no test reads
 * through a possibly-undefined index. */
function branchOf(model: NotebookModel): BranchModel {
  const branch = model.branches["br-main"];
  if (!branch) throw new Error("fixture branch missing");
  return branch;
}

function node(id: string, title: string, extra: Partial<Node> = {}): Node {
  return {
    node_id: id,
    revision: 1,
    node_type: "concept",
    title,
    body: "",
    epistemic_status: "unknown",
    citations: [],
    actor_kind: "owner",
    actor_id: "00000000-0000-4000-8000-000000000001",
    recorded_at: "2026-12-01T00:00:00Z",
    ...extra,
  };
}

function snapshot(): Snapshot {
  return {
    schema_version: 1,
    notebook_id: "nb-1",
    title: "Accounting",
    seq: 1,
    branches: [
      {
        branch: { branch_id: "br-main", name: "main", parent_branch_id: null, base_seq: null },
        nodes: [],
        edges: [],
        proposals: [],
        layouts: [],
      },
    ],
    runs: [],
  };
}

function event(seq: number, changes: NotebookEvent["changes"]): NotebookEvent {
  return {
    schema_version: 1,
    notebook_id: "nb-1",
    branch_id: "br-main",
    seq,
    event_kind: "command_committed",
    command_id: null,
    run_id: null,
    actor_kind: "owner",
    actor_id: "00000000-0000-4000-8000-000000000001",
    recorded_at: "2026-12-01T00:00:00Z",
    changes,
  };
}

describe("event reducer", () => {
  it("applies the next sequence exactly once", () => {
    const base = modelFromSnapshot(snapshot());
    const result = applyEvent(base, event(2, [
      { kind: "node_upsert", value: node("n1", "Client intake") },
    ]));
    expect(result.status).toBe("applied");
    expect(result.model.seq).toBe(2);
    expect(branchOf(result.model).nodes["n1"]?.title).toBe("Client intake");
    const again = applyEvent(result.model, event(2, [
      { kind: "node_upsert", value: node("n1", "Client intake") },
    ]));
    expect(again.status).toBe("duplicate");
    expect(again.model.seq).toBe(2);
  });

  it("stops applying after a gap until a snapshot repairs continuity", () => {
    const base = modelFromSnapshot(snapshot());
    const gap = applyEvent(base, event(4, [
      { kind: "node_upsert", value: node("n1", "late") },
    ]));
    expect(gap.status).toBe("gap");
    expect(gap.model.stale).toBe(true);
    expect(Object.keys(branchOf(gap.model).nodes)).toHaveLength(0);
    const afterGap = applyEvents(gap.model, [
      event(5, [{ kind: "node_upsert", value: node("n2", "also late") }]),
    ]);
    expect(afterGap.applied).toBe(0);
    expect(afterGap.stop).toBe("gap");
  });

  it("requests a snapshot refresh for structural events", () => {
    const base = modelFromSnapshot(snapshot());
    const result = applyEvent(base, event(2, [
      { kind: "refresh_snapshot", reason: "branch_forked" },
    ]));
    expect(result.status).toBe("refresh");
    expect(result.model.stale).toBe(true);
    expect(result.model.staleReason).toContain("branch_forked");
  });

  it("removes tombstoned objects and keeps no viewport in semantic nodes", () => {
    const base = modelFromSnapshot(snapshot());
    const withNode = applyEvent(base, event(2, [
      { kind: "node_upsert", value: node("n1", "Fee approval") },
    ])).model;
    const removed = applyEvent(withNode, event(3, [
      { kind: "remove_object", object_type: "node", object_id: "n1", revision: 2 },
    ]));
    expect(removed.status).toBe("applied");
    expect(branchOf(removed.model).nodes["n1"]).toBeUndefined();
    expect(JSON.stringify(branchOf(removed.model).nodes)).not.toContain("\"x\"");
  });

  it("keeps layout rows separate from semantic revisions", () => {
    const base = modelFromSnapshot(snapshot());
    const model = applyEvent(base, event(2, [
      { kind: "node_upsert", value: node("n1", "Intake") },
    ])).model;
    const withLayout = applyEvent(model, event(3, [
      {
        kind: "layout_upsert",
        value: {
          view_id: "view-1", device_id: "dev-1", node_id: "n1", revision: 1,
          x: 120, y: 40, pinned: true,
        },
      },
    ])).model;
    expect(branchOf(withLayout).nodes["n1"]?.revision).toBe(1);
    expect(Object.values(branchOf(withLayout).layouts)[0]).toMatchObject({
      x: 120, y: 40, pinned: true,
    });
  });

  it("keeps duplicate and reordered events from corrupting state", () => {
    const base = modelFromSnapshot(snapshot());
    const model = applyEvent(base, event(2, [
      { kind: "node_upsert", value: node("n1", "First") },
    ])).model;
    const replay = applyEvents(model, [
      event(2, [{ kind: "node_upsert", value: node("n1", "First") }]),
      event(3, [{ kind: "node_upsert", value: node("n2", "Second") }]),
      event(2, [{ kind: "node_upsert", value: node("n9", "Impossible") }]),
    ]);
    expect(replay.model.seq).toBe(3);
    expect(Object.keys(branchOf(replay.model).nodes).sort()).toEqual(["n1", "n2"]);
  });
});

describe("selectors", () => {
  function tree(): NotebookModel {
    let model = modelFromSnapshot(snapshot());
    model = applyEvent(model, event(2, [
      { kind: "node_upsert", value: node("root", "Accounting", { outline_order: 0 }) },
      { kind: "node_upsert", value: node("intake", "Client intake", { parent_id: "root", outline_order: 0 }) },
      { kind: "node_upsert", value: node("review", "Fee approval", { parent_id: "root", outline_order: 10 }) },
      { kind: "node_upsert", value: node("check", "Completeness check", { parent_id: "intake", outline_order: 0 }) },
    ])).model;
    return applyEvent(model, event(3, [
      {
        kind: "proposal_upsert",
        value: {
          proposal_id: "p1", revision: 1, node_id: "intake", target_revision: 1,
          patch: { title: "Client intake (revised)" }, rationale: "Portal key mismatch",
          status: "open", actor_kind: "worker",
          actor_id: "00000000-0000-4000-8000-000000000002",
          recorded_at: "2026-12-01T00:00:00Z",
        },
      },
    ])).model;
  }

  it("flattens the outline in canonical order with depth", () => {
    const branch = branchOf(tree());
    expect(outlineRows(branch).map((r) => `${r.depth}:${r.node.title}`)).toEqual([
      "0:Accounting",
      "1:Client intake",
      "2:Completeness check",
      "1:Fee approval",
    ]);
    expect(childrenOf(branch, "root").map((n) => n.node_id)).toEqual(["intake", "review"]);
  });

  it("exposes cross-links and open proposals for the selected node", () => {
    const model = tree();
    let withEdge = applyEvent(model, event(4, [{
      kind: "edge_upsert",
      value: {
        edge_id: "e1", revision: 1, from_node_id: "check", to_node_id: "review",
        relation: "depends_on", epistemic_status: "inference", citations: [],
        actor_kind: "owner", actor_id: "00000000-0000-4000-8000-000000000001",
        recorded_at: "2026-12-01T00:00:00Z",
      },
    }])).model;
    const branch = branchOf(withEdge);
    expect(neighbours(branch, "check").map((n) => n.node_id)).toEqual(["review"]);
    expect(openProposals(branch, "intake").map((p) => p.proposal_id)).toEqual(["p1"]);
    expect(ancestors(branch, "check").map((n) => n.node_id)).toEqual(["root", "intake"]);
  });
});
