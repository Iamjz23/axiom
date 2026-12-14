// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ap from "../../../fixtures/studio/ap.axiom.json";
import { fromGraphPayload, type GraphPayload } from "../../src/domain/snapshot";
import { projectProbe, runProbe, pinRecipe, type ProbeFault } from "../../src/domain/probe";
import { AdaptiveHud } from "../../src/panels/AdaptiveHud";
import { useLiability } from "../../src/panels/Liability";

const source = fromGraphPayload(ap.graph as GraphPayload);
const board = projectProbe(source.nodes.map((n) => n.id === "ap-reviewer"
  ? { ...n, data: { ...n.data, availableSeconds: 3600 } } : n), source.edges, 10);
const opts = { board, branchId: "child", revision: 4, saved: true, masked: false, suspended: false };
const input = {
  version: 1, engine_version: "routed-week/1", node_id: "ap-exception", kind: "prefill", active_seconds: 360,
  fallback_owner: "PRIVATE PERSON", auto_pass_bps: null, review_seconds: null, escape_bps: null,
  gross_savings_cents: null, escaped_error_cents: null, review_rate_cents_per_hour: null, automation_fee_cents: null,
};
const lineage = { branch_id: "child", base_rev: 4, parent_id: "parent", parent_rev: 2, synthesis: input, stale: false };
const faults: ProbeFault[] = [{ node_id: "ap-reviewer", kind: "half_capacity" }, { node_id: "ap-demand", kind: "load_40" }];
const list = { branch_id: "child", base_rev: 4, stale_count: 0, pins: faults.map((fault, index) => ({
  id: "p-" + index, branch_id: "child", ...pinRecipe(runProbe(board, [fault])!, 4),
})) };
const hud = { derived: board.derived, masked: false, meta: null, traceReady: true,
  onDetails: vi.fn(), onTrace: vi.fn(), onTrust: vi.fn(),
  audit: { envelope: null, blueprintId: "id", branchId: "child", revision: 4, saved: true } };

function api(response: unknown) {
  const request = vi.fn(async (url: string) => Response.json(url.includes("/synthesis?") ? response : list));
  vi.stubGlobal("fetch", request);
  return request;
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe("Liability receipt and live HUD", () => {
  it("checks a saved child twice, keeps the owner private and separates modeled survival from sharing", async () => {
    const request = api(lineage);
    const { result } = renderHook(() => useLiability(opts));
    expect(result.current.status).toBe("UNPROVEN");
    await waitFor(() => expect(result.current.status).toBe("BATTLE-TESTED"));
    expect(request.mock.calls.filter(([url]) => url.includes("/synthesis?"))).toHaveLength(2);
    const { container, rerender } = render(<AdaptiveHud {...hud} liability={result.current} />);
    const trust = screen.getByRole("button", { name: /battle-tested/i });
    expect(trust.textContent).toContain("Check sharing");
    fireEvent.focus(trust);
    expect(screen.getByRole("tooltip").textContent).toMatch(/eligible.*holds.*not cost or field proof/i);
    expect(container.innerHTML).not.toContain("PRIVATE PERSON");
    fireEvent.keyDown(trust, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.click(trust);
    expect(hud.onTrust).toHaveBeenCalledTimes(1);
    rerender(<AdaptiveHud {...hud} audit={{ ...hud.audit, revision: 5 }} liability={result.current} />);
    expect(container.textContent).not.toMatch(/BATTLE-TESTED/);
    rerender(<AdaptiveHud {...hud} synthesizing liability={result.current} />);
    expect(container.textContent).not.toMatch(/BATTLE-TESTED|Check sharing|fault injected/i);
    for (const selector of [".hud-trust", ".hud-pool", ".hud-trace", ".hud-flow button"]) {
      expect(container.querySelector<HTMLButtonElement>(selector)?.disabled).toBe(true);
    }
    expect(container.textContent).toMatch(/ghost/i);
  });

  it("drops a prior receipt before painting a new branch, preview or masked session", async () => {
    const request = api(lineage);
    const { result, rerender } = renderHook(useLiability, { initialProps: opts });
    await waitFor(() => expect(result.current.status).toBe("BATTLE-TESTED"));
    const calls = request.mock.calls.length;
    for (const patch of [{ masked: true }, { suspended: true }, { saved: false }]) {
      rerender({ ...opts, ...patch });
      expect(result.current.status).toBe("UNPROVEN");
      expect(result.current.receipt).toBeNull();
      expect(result.current.owner).toBeNull();
    }
    expect(request.mock.calls.length).toBe(calls);
    rerender({ ...opts, branchId: "other" });
    expect(result.current.status).toBe("UNPROVEN");
    await waitFor(() => expect(result.current.reason).toMatch(/refresh/i));
    expect(result.current.receipt).toBeNull();
  });

  it("fails closed if the parent changes while replaying pins", async () => {
    let reads = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.includes("/probes?")) return Response.json(list);
      return Response.json(++reads === 1 ? lineage : { ...lineage, parent_rev: 3 });
    }));
    const { result } = renderHook(() => useLiability(opts));
    await waitFor(() => expect(result.current.reason).toMatch(/refresh/i));
    expect(result.current.status).toBe("UNPROVEN");
    expect(result.current.receipt).toBeNull();
  });

  it("never promotes stale or missing lineage, regardless of the pin list", async () => {
    for (const change of [{ stale: true }, { parent_id: "child" }, { parent_rev: null },
      { base_rev: 3 }, { synthesis: null }, { synthesis: { ...input, fallback_owner: null } }]) {
      const request = api({ ...lineage, ...change });
      const { result, unmount } = renderHook(() => useLiability(opts));
      await act(async () => { await Promise.resolve(); });
      expect(result.current.status).toBe("UNPROVEN");
      expect(request.mock.calls.some(([url]) => url.includes("/probes?"))).toBe(false);
      unmount();
    }
  });
});
