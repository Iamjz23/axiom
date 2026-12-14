// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { packById } from "../../src/domain/packs";
import { instantiatePack } from "../../src/domain/packs/instantiate";
import { projectGraph } from "../../src/domain/project";
import { CounterfactualPanel } from "../../src/panels/CounterfactualPanel";
import { NodeInspector } from "../../src/inspector/NodeInspector";
import { useBlueprint } from "../../src/state/blueprint";
import { useWorkspace } from "../../src/state/workspace";

const noop = () => {};

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Observed split inspector & counterfactual UI regressions", () => {
  it("edits the pinned old route in seconds and rejects values beyond the API bounds", () => {
    const pack = instantiatePack(packById("ap-routed")!);
    const decision = pack.nodes.find((node) => node.data.family === "decision")!;
    useBlueprint.setState({ nodes: pack.nodes, edges: pack.edges, requestedUnits: 10 });
    render(
      <NodeInspector
        node={decision} nodes={pack.nodes} edges={pack.edges} requestedUnits={10}
        projection={projectGraph(pack.nodes, pack.edges, 10)}
        onOpenDrill={noop} onOpenSources={noop} onTrace={noop} onOpenClaimSource={noop}
      />,
    );
    const current = () => useBlueprint.getState().nodes.find((node) => node.id === decision.id)!.data;
    const old = screen.getByLabelText(/Old route per case/);
    fireEvent.change(old, { target: { value: "181" } });
    expect(current().baselineSeconds).toBe(181);
    fireEvent.change(old, { target: { value: "86401" } });
    expect(current().baselineSeconds).toBe(181);
    const initial = current().standardCases;
    fireEvent.change(screen.getByLabelText("Standard cases"), { target: { value: "1000000000" } });
    expect(current().standardCases).toBe(initial);
  });

  it("syncs demand requestedUnits and clamps observed id/source bounds in NodeInspector", () => {
    const pack = instantiatePack(packById("ap-routed")!);
    const units = pack.nodes.find((n) => n.data.family === "demand")?.data.requestedUnits ?? 10;
    useBlueprint.setState({
      nodes: pack.nodes,
      edges: pack.edges,
      requestedUnits: units,
    });
    const decision = pack.nodes.find((n) => n.data.family === "decision")!;
    const projection = projectGraph(pack.nodes, pack.edges, units);

    const { rerender } = render(
      <NodeInspector
        node={decision}
        nodes={useBlueprint.getState().nodes}
        edges={pack.edges}
        requestedUnits={useBlueprint.getState().requestedUnits}
        projection={projection}
        onOpenDrill={noop}
        onOpenSources={noop}
        onTrace={noop}
        onOpenClaimSource={noop}
      />,
    );

    const modeSelect = screen.getByLabelText("Routing evidence mode") as HTMLSelectElement;
    fireEvent.change(modeSelect, { target: { value: "observed" } });

    const updatedAfterMode = useBlueprint.getState();
    const updatedDecision = updatedAfterMode.nodes.find((n) => n.id === decision.id)!;
    const seededLen = updatedDecision.data.observedCases?.length ?? 0;
    expect(seededLen).toBeGreaterThan(0);
    expect(updatedAfterMode.requestedUnits).toBe(seededLen);

    rerender(
      <NodeInspector
        node={updatedDecision}
        nodes={updatedAfterMode.nodes}
        edges={pack.edges}
        requestedUnits={updatedAfterMode.requestedUnits}
        projection={projection}
        onOpenDrill={noop}
        onOpenSources={noop}
        onTrace={noop}
        onOpenClaimSource={noop}
      />,
    );

    // Prevent test keystrokes within <1ms from coalescing with the mode switch snapshot.
    useBlueprint.setState({ lastEditKey: null });

    const longId = "X".repeat(80);
    const longSource = "S".repeat(240);
    const textarea = screen.getByLabelText(
      /Observed cases/i,
    ) as HTMLTextAreaElement;
    fireEvent.change(textarea, {
      target: {
        value: `${longId}, exception, ${longSource}\nC-2, standard`,
      },
    });

    const afterEdit = useBlueprint.getState();
    const splitAfterEdit = afterEdit.nodes.find((n) => n.id === decision.id)!;
    const demandAfterEdit = afterEdit.nodes.find((n) => n.data.family === "demand")!;
    expect(afterEdit.requestedUnits).toBe(2);
    expect(demandAfterEdit.data.requestedUnits).toBe(2);
    expect(splitAfterEdit.data.standardCases).toBe(1);
    expect(splitAfterEdit.data.exceptionCases).toBe(1);
    expect(splitAfterEdit.data.observedCases?.[0].id).toHaveLength(64);
    expect(splitAfterEdit.data.observedCases?.[0].source).toHaveLength(200);

    // goldfish-b-3-1: clearing, trailing newlines, and partial typing must not snap back
    fireEvent.change(textarea, { target: { value: "" } });
    expect(textarea.value).toBe("");
    fireEvent.change(textarea, { target: { value: "C-10, standard\n" } });
    expect(textarea.value).toBe("C-10, standard\n");
    fireEvent.change(textarea, { target: { value: "C-10, standard\nC-11" } });
    expect(textarea.value).toBe("C-10, standard\nC-11");

    // goldfish-b-3-2: single undo reverts both decision observedCases and demand requestedUnits atomically
    expect(useBlueprint.getState().requestedUnits).toBe(2);
    useBlueprint.getState().undo();
    const afterUndo = useBlueprint.getState();
    const splitAfterUndo = afterUndo.nodes.find((n) => n.id === decision.id)!;
    const demandAfterUndo = afterUndo.nodes.find((n) => n.data.family === "demand")!;
    expect(afterUndo.requestedUnits).toBe(seededLen);
    expect(demandAfterUndo.data.requestedUnits).toBe(seededLen);
    expect(splitAfterUndo.data.observedCases?.length).toBe(seededLen);

    // Second undo returns to initial scenario mode cleanly.
    useBlueprint.getState().undo();
    const afterSecondUndo = useBlueprint.getState();
    expect(afterSecondUndo.requestedUnits).toBe(units);
    expect(afterSecondUndo.nodes.find((n) => n.id === decision.id)?.data.observedCases).toBeUndefined();
  });

  it("preserves unknown observed cases count into missingCases when applyFlip clears observedCases", () => {
    vi.useFakeTimers();
    const pack = instantiatePack(packById("ap-routed")!);
    const units = pack.nodes.find((n) => n.data.family === "demand")?.data.requestedUnits ?? 10;
    const observed = Array.from({ length: units }, (_, idx) => ({
      id: `OBS-U-${idx + 1}`,
      route: (idx === 0 ? "unknown" : idx < 3 ? "exception" : "standard") as
        | "standard"
        | "exception"
        | "unknown",
    }));
    const splitNodes = pack.nodes.map((node) =>
      node.data.family === "decision"
        ? {
            ...node,
            data: {
              ...node.data,
              observedCases: observed,
              order: "observed" as const,
              missing: "hold" as const,
              // Intentionally leave missingCases unset to verify applyFlip reads observedCases unknown count.
              missingCases: undefined,
            },
          }
        : node,
    );
    useWorkspace.setState({ trialPaused: false });
    useBlueprint.setState({
      nodes: splitNodes,
      edges: pack.edges,
      requestedUnits: units,
    });

    render(
      <CounterfactualPanel
        baselineId="base"
        baselineName="Baseline"
        baseline={{ nodes: pack.nodes, edges: pack.edges }}
        baselineReading={false}
        baselineError={null}
        candidateName="Fork"
        nodes={splitNodes}
        edges={pack.edges}
        requestedUnits={units}
        revision={1}
        digest={"d".repeat(64)}
        onClose={noop}
        onBackToBaseline={noop}
      />,
    );

    act(() => {
      vi.advanceTimersByTime(300);
    });

    const flipBtn = screen
      .getAllByRole("button")
      .find((btn) => btn.id.startsWith("cf-flip-"));
    expect(flipBtn).toBeDefined();
    fireEvent.click(flipBtn!);

    const tryValueBtn = document.querySelector("#cf-flip-right") as HTMLButtonElement | null;
    expect(tryValueBtn).not.toBeNull();
    fireEvent.click(tryValueBtn!);

    const decisionAfter = useBlueprint
      .getState()
      .nodes.find((n) => n.data.family === "decision")!;
    const expectedExc = Number(flipBtn!.getAttribute("data-flip-value"));
    expect(decisionAfter.data.observedCases).toBeNull();
    expect(decisionAfter.data.missingCases).toBe(1);
    expect((decisionAfter.data.standardCases ?? 0) + (decisionAfter.data.exceptionCases ?? 0) + (decisionAfter.data.missingCases ?? 0)).toBe(units);
    expect(decisionAfter.data.exceptionCases).toBe(expectedExc);
  });

  it("clears observedCases and switches order to standard_first when applying an exception flip", () => {
    vi.useFakeTimers();
    const pack = instantiatePack(packById("ap-routed")!);
    const units = pack.nodes.find((n) => n.data.family === "demand")?.data.requestedUnits ?? 10;
    const observed = Array.from({ length: units }, (_, idx) => ({
      id: `OBS-${idx + 1}`,
      route: (idx < 2 ? "exception" : "standard") as "standard" | "exception",
    }));
    const splitNodes = pack.nodes.map((node) =>
      node.data.family === "decision"
        ? {
            ...node,
            data: {
              ...node.data,
              observedCases: observed,
              order: "observed" as const,
              standardCases: units - 2,
              exceptionCases: 2,
              missingCases: 0,
            },
          }
        : node,
    );
    useWorkspace.setState({ trialPaused: false });
    useBlueprint.setState({
      nodes: splitNodes,
      edges: pack.edges,
      requestedUnits: units,
    });

    render(
      <CounterfactualPanel
        baselineId="base"
        baselineName="Baseline"
        baseline={{ nodes: pack.nodes, edges: pack.edges }}
        baselineReading={false}
        baselineError={null}
        candidateName="Fork"
        nodes={splitNodes}
        edges={pack.edges}
        requestedUnits={units}
        revision={1}
        digest={"d".repeat(64)}
        onClose={noop}
        onBackToBaseline={noop}
      />,
    );

    // Advance debounce timer inside act so model & flip buttons render.
    act(() => {
      vi.advanceTimersByTime(300);
    });

    expect(document.querySelector("#cf-reversal")?.textContent).toMatch(/standard-first scenario/i);
    expect(document.querySelector("#cf-tested")?.textContent).toMatch(/replaces the observed/i);
    const flipBtn = screen
      .getAllByRole("button")
      .find((btn) => btn.id.startsWith("cf-flip-"));
    expect(flipBtn).toBeDefined();
    fireEvent.click(flipBtn!);

    const tryValueBtn = document.querySelector("#cf-flip-right") as HTMLButtonElement | null;
    expect(tryValueBtn).not.toBeNull();
    fireEvent.click(tryValueBtn!);

    const decisionAfter = useBlueprint
      .getState()
      .nodes.find((n) => n.data.family === "decision")!;
    expect(decisionAfter.data.observedCases).toBeNull();
    expect(decisionAfter.data.order).toBe("standard_first");
    expect(decisionAfter.data.exceptionCases).toBe(
      Number(flipBtn!.getAttribute("data-flip-value")),
    );
  });
});
