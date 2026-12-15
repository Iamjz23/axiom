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
  it("keeps same-cohort queue seconds independent from occupied time and rejects invalid precision", () => {
    const pack = instantiatePack(packById("ap-routed")!);
    const step = pack.nodes.find((node) => node.data.family === "process")!;
    useBlueprint.setState({ nodes: pack.nodes, edges: pack.edges, requestedUnits: 10 });
    render(
      <NodeInspector
        node={step} nodes={pack.nodes} edges={pack.edges} requestedUnits={10}
        projection={projectGraph(pack.nodes, pack.edges, 10)}
        onOpenDrill={noop} onOpenSources={noop} onTrace={noop} onOpenClaimSource={noop}
      />,
    );
    const current = () => useBlueprint.getState().nodes.find((node) => node.id === step.id)!.data;
    const input = screen.getByLabelText(/Queue wait before step/);
    expect((input as HTMLInputElement).value).toBe("");
    expect(document.querySelector("#field-prov-queueWaitSeconds")).not.toBeNull();
    fireEvent.change(input, { target: { value: "600" } });
    expect(current().queueWaitSeconds).toBe(600);
    expect(current().provenance?.queueWaitSeconds).toBe("assumed");
    for (const value of ["-1", "600.5", "1000000001"]) {
      fireEvent.change(input, { target: { value } });
      expect(current().queueWaitSeconds).toBe(600);
    }
    expect(current().activeSeconds).toBe(step.data.activeSeconds);
  });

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

  it("stages real observations without fabricating cases and syncs demand in one undo", () => {
    const pack = instantiatePack(packById("ap-routed")!);
    const units = pack.nodes.find((n) => n.data.family === "demand")?.data.requestedUnits ?? 10;
    useBlueprint.setState({
      nodes: pack.nodes,
      edges: pack.edges,
      requestedUnits: units, history: [], future: [], lastEditKey: null,
    });
    const decision = pack.nodes.find((n) => n.data.family === "decision")!;
    const projection = projectGraph(pack.nodes, pack.edges, units);

    render(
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

    const current = () => useBlueprint.getState().nodes.find((n) => n.id === decision.id)!.data;
    const textarea = screen.getByLabelText(/Observed cases/i) as HTMLTextAreaElement;
    const confirm = screen.getByRole("button", {name: "Confirm actual observations"}) as HTMLButtonElement;
    expect(current().observedCases).toBeUndefined();
    expect(textarea.value).toBe("");
    expect(confirm.disabled).toBe(true);
    expect(useBlueprint.getState().history).toHaveLength(0);

    // Partial typing, trailing newlines and oversized identifiers stay local.
    // Invalid rows must not be clamped, deduplicated or defaulted to "unknown".
    for (const value of [
      "C-10, standard\nC-11", "C-10, unsupported", " , exception", "A, standard\nA, unknown",
      "X".repeat(65) + ", exception", "Y, standard, " + "S".repeat(201),
      "R, standard\n".repeat(10_001), "",
    ]) {
      fireEvent.change(textarea, { target: { value } });
      expect(textarea.value).toBe(value);
      expect(confirm.disabled).toBe(true);
      expect(current().observedCases).toBeUndefined();
    }
    const text = "X".repeat(64) + ", exception, " + "S".repeat(200) + "\nC-2, standard\n";
    fireEvent.change(textarea, { target: { value: text } });
    fireEvent.blur(textarea);
    expect(textarea.value).toBe(text);
    expect(useBlueprint.getState().requestedUnits).toBe(units);
    expect(current().observedCases).toBeUndefined();
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    expect(current().provenance?.observedCases).toBe("observed");

    const afterEdit = useBlueprint.getState();
    const splitAfterEdit = afterEdit.nodes.find((n) => n.id === decision.id)!;
    const demandAfterEdit = afterEdit.nodes.find((n) => n.data.family === "demand")!;
    expect(afterEdit.requestedUnits).toBe(2);
    expect(demandAfterEdit.data.requestedUnits).toBe(2);
    expect(splitAfterEdit.data.standardCases).toBe(1);
    expect(splitAfterEdit.data.exceptionCases).toBe(1);
    expect(splitAfterEdit.data.observedCases?.[0].id).toHaveLength(64);
    expect(splitAfterEdit.data.observedCases?.[0].source).toHaveLength(200);

    // The mode toggle creates no history; one undo restores both cards.
    act(() => useBlueprint.getState().undo());
    const afterUndo = useBlueprint.getState();
    expect(afterUndo.requestedUnits).toBe(units);
    expect(afterUndo.nodes.find((n) => n.data.family === "demand")!.data.requestedUnits).toBe(units);
    expect(current().observedCases).toBeUndefined();
  });

  it("never carries unconfirmed rows to another case or commits them on cancel", () => {
    const pack = instantiatePack(packById("ap-routed")!);
    const decision = pack.nodes.find((node) => node.data.family === "decision")!;
    useBlueprint.setState({ nodes:pack.nodes, edges:pack.edges, requestedUnits:10, branchId:"temporary" });
    render(
      <NodeInspector
        node={decision} nodes={pack.nodes} edges={pack.edges} requestedUnits={10}
        projection={projectGraph(pack.nodes, pack.edges, 10)}
        onOpenDrill={noop} onOpenSources={noop} onTrace={noop} onOpenClaimSource={noop}
      />,
    );
    const mode = screen.getByLabelText("Routing evidence mode");
    const edit = () => {
      fireEvent.change(mode,{ target:{value:"observed"} });
      fireEvent.change(screen.getByLabelText(/Observed cases/i), {target:{value:"ID, standard"}});
    };
    edit();
    fireEvent.change(mode,{ target:{value:"scenario"} });
    expect(screen.queryByLabelText(/Observed cases/i)).toBeNull();
    edit();
    act(() => useBlueprint.setState({branchId:null}));
    expect(screen.queryByLabelText(/Observed cases/i)).toBeNull();
    expect(useBlueprint.getState().nodes).toBe(pack.nodes);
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
    expect(flipBtn!.textContent).toContain("Count crosses");
    expect(screen.getByText(/Standard-first scenario, not the observed queue/)).toBeDefined();
    fireEvent.click(flipBtn!);
    expect(document.getElementById("cf-flip-sentence")?.textContent).toContain("prevents a verdict");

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
    expect(flipBtn!.textContent).toContain("Count crosses");
    expect(screen.getByText(/Standard-first scenario, not the observed queue/)).toBeDefined();
    fireEvent.click(flipBtn!);
    expect(document.getElementById("cf-flip-sentence")?.textContent).toContain("prevents a verdict");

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
