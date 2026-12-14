// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ap from "../../../fixtures/studio/ap.axiom.json";
import { fromGraphPayload, toGraphPayload, type GraphPayload } from "../../src/domain/snapshot";
import { projectProbe } from "../../src/domain/probe";
import { ghostOptions, previewGhost, solveTarget } from "../../src/domain/synthesis";
import { ConstraintChain } from "../../src/panels/ConstraintChain";
import { studioJob } from "../../src/workers/studioJob";

const source = fromGraphPayload(ap.graph as GraphPayload);
function proposal(node = "ap-exception", capacity: number | null = 1140) {
  const before = projectProbe(source.nodes.map((n) => n.id === "ap-reviewer"
    ? { ...n, data: { ...n.data, availableSeconds: capacity } } : n), source.edges, 10);
  const input = ghostOptions(before, node)[0];
  return { before, input, board: previewGhost(before, input)!.preview };
}
const solve = () => screen.getByRole("button", { name: /solve to target/i }) as HTMLButtonElement;
const result = () => document.getElementById("solve-result")!;
const target = () => screen.getByRole("spinbutton", { name: /target/i });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Constraint chain and benchmark", () => {
  it("shows a real repair and a sampled, read-only, keyboard-accessible engine benchmark", async () => {
    const p = proposal();
    const prior = JSON.stringify(p);
    const expected = solveTarget(p.before, p.input, 10);
    const { container } = render(<ConstraintChain {...p} />);
    expect(container.querySelector('[data-chain-state="fixed"]')?.textContent).toMatch(/Reviewer time.*Fixed/);
    expect((target() as HTMLInputElement).value).toBe("10");
    fireEvent.keyDown(target(), { key: "Enter" });
    await waitFor(() => expect(result().dataset.solveState).toBe("met"));
    expect(result().textContent).toContain(expected.activeSeconds + " s");
    expect(result().textContent).toMatch(/sampled/i);
    expect(result().textContent).toContain("10 served");
    expect(JSON.stringify(p)).toBe(prior);
  });

  it("retains a solution across cosmetic drags only, and refuses invalid targets without rounding", async () => {
    const p = proposal();
    const { rerender } = render(<ConstraintChain {...p} />);
    for (const value of ["0", "1.5", "11", ""]) {
      fireEvent.change(target(), { target: { value } });
      expect(solve().disabled).toBe(true);
    }
    fireEvent.change(target(), { target: { value: "9" } });
    fireEvent.click(solve());
    await waitFor(() => expect(result().dataset.solveState).toBe("already"));
    rerender(<ConstraintChain {...p} before={{ ...p.before, nodes: p.before.nodes.map((n) =>
      ({ ...n, position: { x: 50, y: 80 } })) }} />);
    expect(result().dataset.solveState).toBe("already");
    rerender(<ConstraintChain {...proposal("ap-intake")} />);
    expect(result().dataset.solveState).toBe("idle");
    expect(document.querySelector('[data-chain-state="active"]')?.textContent).toContain("Reviewer time");
    fireEvent.change(target(), { target: { value: "10" } });
    fireEvent.click(solve());
    await waitFor(() => expect(result().dataset.solveState).toBe("none_tested"));
    expect(result().textContent).not.toMatch(/impossible/i);
  });

  it("does not present unknown capacity as a fix or zero", async () => {
    const p = proposal("ap-exception", null);
    render(<ConstraintChain {...p} />);
    expect(document.querySelector('[data-chain-state="unknown"]')?.textContent).toMatch(/unknown/i);
    fireEvent.click(solve());
    await waitFor(() => expect(result().dataset.solveState).toBe("unknown"));
    expect(result().textContent).not.toMatch(/0 served/);
  });

  it("rebuilds live engine projections in the worker and rejects a changed generation", async () => {
    const { before, input } = proposal();
    const channel = { onmessage: null as null | ((event: MessageEvent) => void), postMessage: vi.fn() };
    vi.stubGlobal("self", channel);
    await import("../../src/workers/studioJob.worker");
    const request = { graph: toGraphPayload(before.nodes, before.edges), volume: 10,
      digest: before.derived.digest, task: { type: "solve", input, target: 10 } };
    channel.onmessage!(new MessageEvent("message", { data: request }));
    expect(channel.postMessage).toHaveBeenCalledWith({ result: solveTarget(before, input, 10) });
    channel.onmessage!(new MessageEvent("message", { data: { ...request, digest: "stale" } }));
    expect(channel.postMessage).toHaveBeenLastCalledWith({ result: null });
  });

  it("transfers a graph rather than a ledger and cancels superseded heavy runs", async () => {
    const terminate = vi.fn(), postMessage = vi.fn();
    vi.stubGlobal("Worker", class { postMessage = postMessage; terminate = terminate; });
    const { before, input } = proposal();
    const large = projectProbe(before.nodes.map((n) => {
      if (n.id === "ap-demand") return { ...n, data: { ...n.data, requestedUnits: 500 } };
      if (n.id === "ap-split") return { ...n, data: { ...n.data, standardCases: 498 } };
      return n;
    }), before.edges, 500);
    const controller = new AbortController();
    const pending = studioJob(large, { type: "solve", input, target: 10 }, controller.signal,
      () => { throw new Error("unexpected sync run"); });
    expect(postMessage).toHaveBeenCalledOnce();
    expect(postMessage.mock.calls[0][0].volume).toBe(500);
    expect(JSON.stringify(postMessage.mock.calls[0][0])).not.toMatch(/"trace"|"ledger"|"derived"/);
    controller.abort();
    await expect(pending).rejects.toThrow(/interrupted/i);
    expect(terminate).toHaveBeenCalledOnce();
  });
});
