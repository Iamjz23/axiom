// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ap from "../../../fixtures/studio/ap.axiom.json";
import { fromGraphPayload, type GraphPayload } from "../../src/domain/snapshot";
import type { StudioMeta } from "../../src/domain/studio";
import { AdaptiveHud } from "../../src/panels/AdaptiveHud";
import type { OutwardEnvelope } from "../../src/domain/outwardEnvelope";
import { FACT_IDS } from "../../src/domain/permittedFacts";
import { useDerived } from "../../src/state/derived";

const { nodes, edges, requestedUnits } = fromGraphPayload(ap.graph as GraphPayload);
const meta: StudioMeta = {
  lens: "owner_pl", domain_kpis: ap.domain_kpis as StudioMeta["domain_kpis"],
  shadow_work: [], confidence: {}, node_context: {},
};
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function props() {
  const { result } = renderHook(() => useDerived(nodes, edges, requestedUnits));
  return { derived: result.current, meta, masked: false, onDetails: vi.fn(), onTrust: vi.fn(), onTrace: vi.fn() };
}

function audit() {
  const envelope: OutwardEnvelope = {
    envelope_id: "env", generation_id: "gen", blueprint_id: "bp", branch_id: "br", branch_revision: 3,
    destination: "markdown", policy_revision: "v1", issued_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 2000).toISOString(), sources: [], logs: [], blocked: [],
    reasons: {}, restricted: true, permitted_fact_ids: FACT_IDS.filter((id) => id !== "price" && id !== "served"),
    withheld_fact_ids: ["price", "served"], permitted_claim_ids: [], permitted_fingerprint: "a",
  };
  return { envelope, blueprintId: "bp", branchId: "br", revision: 3, saved: true };
}

describe("Studio telemetry", () => {
  it("reuses the exact AP result on a cosmetic drag, and refreshes it on a capacity edit", () => {
    const { result, rerender } = renderHook((cards) => useDerived(cards, edges, requestedUnits), { initialProps: nodes });
    const original = result.current.routedRun?.result;
    expect(original?.ledger).toMatchObject({ completed: 9, held: 0, deferred: 1 });
    rerender(nodes.map((node) => ({ ...node, position: { x: 10, y: 15 } })));
    expect(result.current.routedRun?.result).toBe(original);
    rerender(nodes.map((node) => node.id === "ap-reviewer"
      ? { ...node, data: { ...node.data, availableSeconds: 1200 } } : node));
    expect(result.current.routedRun?.result.ledger.completed).toBe(10);
  });

  it("shows current AP data and gives every action its own target without claiming unearned trust", () => {
    const p = props();
    render(<AdaptiveHud {...p} traceReady />);
    const hud = screen.getByRole("region", { name: /telemetry/i });
    expect(hud.id).toBe("studio-hud");
    expect(hud.querySelector(".hud-flow strong")?.textContent).toBe("9 of 10 served");
    expect(hud.querySelector(".hud-flow .hud-caption")?.textContent).toBe("0 held · 1 deferred");
    expect(hud.textContent).toContain("Reviewer time");
    expect(hud.textContent).toContain("105.26%");
    expect(hud.querySelector<HTMLElement>(".hud-meter > span")?.style.width).toBe("100%");
    expect(hud.textContent).toContain("1,200 s");
    expect(hud.textContent).not.toMatch(/battle-tested|0 redactions|0 blockers/i);
    fireEvent.click(screen.getByRole("button", { name: /trace 1 order/i }));
    fireEvent.click(screen.getByRole("button", { name: /bottleneck/i }));
    fireEvent.click(screen.getByRole("button", { name: /unproven/i }));
    expect(p.onTrace).toHaveBeenCalledOnce();
    expect(p.onDetails).toHaveBeenCalledOnce();
    expect(p.onTrust).toHaveBeenCalledOnce();
  });

  it("keeps the trace unavailable with a reason until a real case player is connected", () => {
    const p = props();
    render(<AdaptiveHud {...p} />);
    const trace = screen.getByRole("button", { name: /trace 1 order/i }) as HTMLButtonElement;
    expect(trace.disabled).toBe(true);
    expect(document.getElementById(trace.getAttribute("aria-describedby")!)?.textContent).toMatch(/not available/i);
    trace.click();
    expect(p.onTrace).not.toHaveBeenCalled();
    expect(p.onDetails).not.toHaveBeenCalled();
  });

  it("exposes the KPI explanation by hover and focus, with Escape to dismiss", () => {
    render(<AdaptiveHud {...props()} />);
    const demand = screen.getByRole("button", { name: /Reviewer demand/i });
    fireEvent.mouseEnter(demand);
    expect(screen.getByRole("tooltip").textContent).toContain(meta.domain_kpis[1].why_it_matters);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.mouseLeave(demand);
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.focus(demand);
    expect(screen.getByRole("tooltip").id).toBe(demand.getAttribute("aria-describedby"));
    fireEvent.keyDown(demand, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("removes all answers, metadata, interactions and trust counts during a prediction", () => {
    const p = props();
    const { container, rerender } = render(<AdaptiveHud {...p} audit={audit()} />);
    fireEvent.focus(screen.getByRole("button", { name: /Reviewer demand/i }));
    rerender(<AdaptiveHud {...p} audit={audit()} masked />);
    expect(container.textContent).toMatch(/predict/i);
    expect(container.innerHTML).not.toMatch(/Reviewer|105\.26|deferred|charged|redaction|blocked|unproven/i);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("does not inherit export or trust from the parent snapshot during What-If", () => {
    const p = props();
    const { container } = render(<AdaptiveHud {...p} audit={audit()} whatIf />);
    const trust = screen.getByRole("button", { name: /unproven/i }) as HTMLButtonElement;
    expect(trust.disabled).toBe(true);
    expect(container.textContent).not.toMatch(/redactions|blockers|check sharing/i);
    expect(container.textContent).toMatch(/save variant/i);
    trust.click();
    expect(p.onTrust).not.toHaveBeenCalled();
  });

  it("expires redactions without waiting for a parent render and rejects stale or mismatched previews", () => {
    vi.useFakeTimers();
    const p = props();
    const current = audit();
    const { container, rerender } = render(<AdaptiveHud {...p} audit={current} />);
    expect(container.textContent).toContain("2 redactions");
    act(() => { vi.advanceTimersByTime(2001); });
    expect(container.textContent).toContain("Check sharing");
    for (const change of [{ saved: false }, { revision: 4 }, { branchId: "different" }, { blueprintId: "other" }]) {
      rerender(<AdaptiveHud {...p} audit={{ ...audit(), ...change }} />);
      expect(container.textContent).toContain("Check sharing");
    }
  });

  it("distinguishes a verified clear preview from an invalid or wrong-destination one", () => {
    const p = props();
    const current = audit();
    const clear: OutwardEnvelope = {
      ...current.envelope, restricted: false, permitted_fact_ids: [...FACT_IDS], withheld_fact_ids: [],
    };
    const { container, rerender } = render(<AdaptiveHud {...p} audit={{ ...current, envelope: clear }} />);
    expect(container.textContent).toContain("0 redactions");
    const blocked = { ...current.envelope, blocked: ["private-a", "private-b", "private-a"] };
    rerender(<AdaptiveHud {...p} audit={{ ...current, envelope: blocked }} />);
    expect(container.textContent).toContain("2 blockers");
    expect(container.innerHTML).not.toContain("private-a");
    for (const envelope of [{ ...clear, destination: "print" as const }, { ...clear, expires_at: "invalid" }]) {
      rerender(<AdaptiveHud {...p} audit={{ ...current, envelope }} />);
      expect(container.textContent).toContain("Check sharing");
    }
  });
});
