// @vitest-environment jsdom
import { cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ap from "../../../fixtures/studio/ap.axiom.json";
import { fromGraphPayload, type GraphPayload } from "../../src/domain/snapshot";
import type { StudioMeta } from "../../src/domain/studio";
import { AdaptiveHud } from "../../src/panels/AdaptiveHud";
import { DiagnosticLedger, useDiagnosis } from "../../src/panels/DiagnosticLedger";
import { useDerived } from "../../src/state/derived";

const { nodes, edges, requestedUnits } = fromGraphPayload(ap.graph as GraphPayload);
const meta: StudioMeta = {
  lens: "owner_pl", domain_kpis: ap.domain_kpis as StudioMeta["domain_kpis"],
  shadow_work: ap.shadow_work as StudioMeta["shadow_work"], confidence: {}, node_context: ap.node_context,
};
afterEach(cleanup);

describe("X-Ray and Probe integration", () => {
  it("keeps one diagnosis per semantic generation, not per drag, and suppresses the whole reading when masked", () => {
    const { result, rerender } = renderHook(({ enabled, cards }) => {
      const derived = useDerived(cards, edges, requestedUnits);
      return useDiagnosis(enabled, { derived, nodes: cards, edges, meta });
    }, { initialProps: { enabled: true, cards: nodes } });
    const report = result.current;
    expect(report.checks.size).toBe(6);
    expect(report.flags.get("ap-reviewer")?.some((item) => item.kind === "switch")).toBe(true);
    expect(report.wires.get("ap-split-exception")).toContain("Context-switch tax");
    rerender({ enabled: true, cards: nodes.map((node) => ({ ...node, position: { x: 10, y: 40 } })) });
    expect(result.current).toBe(report);
    rerender({ enabled: false, cards: nodes });
    expect(result.current.flags.size + result.current.checks.size + result.current.wires.size).toBe(0);
  });

  it("distinguishes unknown from normal and lets a reviewer follow an issue into a specific question", () => {
    const { result } = renderHook(() => {
      const derived = useDerived(nodes, edges, requestedUnits);
      return useDiagnosis(true, { derived, nodes, edges, meta });
    });
    const p = { report: result.current, view: { nodeId: null, opener: "studio-xray", branchId: "b" },
      nodes, meta, hypothetical: false, onClose: vi.fn(), onSelect: vi.fn(), onProbe: vi.fn(), canProbe: () => true };
    const { rerender } = render(<DiagnosticLedger {...p} />);
    expect(document.querySelector('[data-check="wait"]')?.getAttribute("data-state")).toBe("unknown");
    fireEvent.click(screen.getByText("Context-switch tax"));
    const check = document.querySelector<HTMLElement>('[data-check="switch"]')!;
    fireEvent.click(within(check).getByRole("button", { name: /Reviewer time/ }));
    expect(p.onSelect).toHaveBeenCalledWith("ap-reviewer");
    rerender(<DiagnosticLedger {...p} view={{ ...p.view, nodeId: "ap-reviewer" }} />);
    expect(document.getElementById("discovery-question")?.textContent).toBe("Who can cover an absent approver?");
    fireEvent.click(screen.getByRole("button", { name: "Probe this step" }));
    expect(p.onProbe).toHaveBeenCalledWith("ap-reviewer");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(p.onClose).toHaveBeenCalledOnce();
  });

  it("never offers the unmodified baseline's proof or trace for an injected model", () => {
    const { result } = renderHook(() => useDerived(nodes, edges, requestedUnits));
    const p = { derived: result.current, meta, masked: false, onTrust: vi.fn(), onTrace: vi.fn(), onDetails: vi.fn() };
    render(<AdaptiveHud {...p} probing injected traceReady />);
    const hud = screen.getByRole("region", { name: /hypothetical probe/i });
    expect(hud.textContent).toContain("Fault injected");
    for (const selector of [".hud-pool", ".hud-flow button", ".hud-trace", ".hud-trust"]) {
      const button = hud.querySelector<HTMLButtonElement>(selector)!;
      expect(button.disabled).toBe(true);
      button.click();
    }
    expect(p.onDetails).not.toHaveBeenCalled();
    expect(p.onTrace).not.toHaveBeenCalled();
    expect(p.onTrust).not.toHaveBeenCalled();
  });
});
