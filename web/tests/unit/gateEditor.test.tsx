// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GateEditor, sourceIdOf, sourceReference } from "../../src/inspector/GateEditor";
import { useBlueprint } from "../../src/state/blueprint";
import type { BoardNode } from "../../src/domain/types";

/**
 * The gates editor lists every gate on a card, adds and removes them, and records
 * a sourced pass on the two buyer gates the stress suite reads. Each edit is one
 * undo step; a buyer pass without a source is refused, not recorded.
 */
const SOURCE = {
  id: "src_1",
  title: "Signed purchase order",
  source_key: "po",
  author: null,
  source_type: "note",
  captured_at: "2026-12-10",
  as_of: null,
  url: null,
  sha256: "a".repeat(64),
  share_scope: "private",
  version: 1,
};

function demandNode(gates: BoardNode["data"]["gates"] = []): BoardNode {
  return {
    id: "demand",
    type: "card",
    position: { x: 0, y: 0 },
    data: { family: "demand", title: "Demand", gates } as BoardNode["data"],
  } as BoardNode;
}

function Harness() {
  const node = useBlueprint((state) => state.nodes.find((candidate) => candidate.id === "demand"))!;
  return <GateEditor node={node} />;
}

function gatesOnCard() {
  return useBlueprint.getState().nodes.find((node) => node.id === "demand")?.data.gates ?? [];
}

beforeEach(() => {
  useBlueprint.setState({
    nodes: [demandNode([{ id: "authorized_release", state: "unknown" }])],
    edges: [],
    sources: [SOURCE],
    blueprintId: null,
    history: [],
    future: [],
    lastEditKey: null,
    lastEditAt: 0,
  } as never);
});
afterEach(cleanup);

describe("GateEditor", () => {
  it("lists every gate on the card, each with a labelled state and source", () => {
    useBlueprint.setState({
      nodes: [
        demandNode([
          { id: "authorized_release", state: "unknown" },
          { id: "buyer_accepts_fee", state: "pass", sourceId: SOURCE.id },
          // A board written before `sourceId` existed: the legacy text is still recognised.
          { id: "switching_cost_evidenced", state: "pass", measured: sourceReference(SOURCE) },
        ]),
      ],
    } as never);
    render(<Harness />);
    expect(screen.getByLabelText("Source for switching_cost_evidenced")).toHaveProperty("value", "src_1");
    expect(screen.getByLabelText("State of authorized_release")).toHaveProperty("value", "unknown");
    expect(screen.getByLabelText("State of buyer_accepts_fee")).toHaveProperty("value", "pass");
    expect(screen.getByLabelText("Source for buyer_accepts_fee")).toHaveProperty("value", "src_1");
    expect(sourceIdOf(sourceReference(SOURCE))).toBe("src_1");
  });

  it("refuses a buyer pass without a source, and records it once a source is chosen", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Use buyer_accepts_fee" }));
    await user.selectOptions(screen.getByLabelText("Gate state"), "pass");
    await user.click(screen.getByRole("button", { name: "Add gate" }));
    expect((await screen.findByRole("alert")).textContent).toContain("needs a source");
    expect(gatesOnCard().map((gate) => gate.id)).toEqual(["authorized_release"]);

    await user.selectOptions(screen.getByLabelText("Source for the new gate"), "src_1");
    await user.click(screen.getByRole("button", { name: "Add gate" }));
    const added = gatesOnCard().find((gate) => gate.id === "buyer_accepts_fee")!;
    expect(added.state).toBe("pass");
    expect(added.sourceId).toBe("src_1");
    // The link is the structured field now, not words inside `measured`.
    expect(added.measured).toBeUndefined();
    expect(added.condition).toContain("agreed to pay");
    // The two named buyer gates are offered until they are on the card.
    expect(screen.queryByRole("button", { name: "Use buyer_accepts_fee" })).toBeNull();
    expect(screen.getByRole("button", { name: "Use switching_cost_evidenced" })).toBeTruthy();
  });

  it("will not take a second gate with the same id, or an id it cannot store", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(screen.getByLabelText("Gate id"), "authorized_release");
    await user.click(screen.getByRole("button", { name: "Add gate" }));
    expect((await screen.findByRole("alert")).textContent).toContain("already has a gate");
    await user.clear(screen.getByLabelText("Gate id"));
    await user.type(screen.getByLabelText("Gate id"), "Not An Id");
    await user.click(screen.getByRole("button", { name: "Add gate" }));
    expect(screen.getByRole("alert").textContent).toContain("lowercase");
    expect(gatesOnCard()).toHaveLength(1);
  });

  it("changes a state, removes a gate, and undoes each as one command", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.selectOptions(screen.getByLabelText("State of authorized_release"), "fail");
    expect(gatesOnCard()[0].state).toBe("fail");
    await user.click(screen.getByRole("button", { name: "Remove gate authorized_release" }));
    expect(gatesOnCard()).toHaveLength(0);
    expect(useBlueprint.getState().history).toHaveLength(2);

    useBlueprint.getState().undo();
    expect(gatesOnCard().map((gate) => [gate.id, gate.state])).toEqual([["authorized_release", "fail"]]);
    useBlueprint.getState().undo();
    expect(gatesOnCard()[0].state).toBe("unknown");
    expect(await screen.findByLabelText("State of authorized_release")).toHaveProperty(
      "value",
      "unknown",
    );
  });

  it("takes a buyer pass back to unknown when its source is removed", async () => {
    const user = userEvent.setup();
    useBlueprint.setState({
      nodes: [demandNode([{ id: "buyer_accepts_fee", state: "pass", measured: sourceReference(SOURCE) }])],
    } as never);
    render(<Harness />);
    await user.selectOptions(screen.getByLabelText("Source for buyer_accepts_fee"), "");
    expect(gatesOnCard()[0].state).toBe("unknown");
    expect(gatesOnCard()[0].measured).toBeUndefined();
  });

  it("replaces a legacy source text with the structured sourceId when the source is changed", async () => {
    const user = userEvent.setup();
    const other = { ...SOURCE, id: "src_2", title: "Second note" };
    useBlueprint.setState({
      nodes: [demandNode([{ id: "buyer_accepts_fee", state: "pass", measured: sourceReference(SOURCE) }])],
      sources: [SOURCE, other],
    } as never);
    render(<Harness />);
    await user.selectOptions(screen.getByLabelText("Source for buyer_accepts_fee"), "src_2");
    expect(gatesOnCard()[0].sourceId).toBe("src_2");
    expect(gatesOnCard()[0].measured).toBeUndefined();
  });
});
