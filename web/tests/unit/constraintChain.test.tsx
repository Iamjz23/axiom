// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ap from "../../../fixtures/studio/ap.axiom.json";
import { fromGraphPayload, toGraphPayload, type GraphPayload } from "../../src/domain/snapshot";
import { stressBreakpoints } from "../../src/domain/breakpoints";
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
  it("shows a real repair and a certified, read-only, keyboard-accessible engine benchmark", async () => {
    const p = proposal();
    const prior = JSON.stringify(p);
    const expected = solveTarget(p.before, p.input, 10);
    const { container } = render(<ConstraintChain {...p} />);
    expect(container.querySelector('[data-chain-state="fixed"]')?.textContent).toMatch(/Reviewer time.*Fixed/);
    expect((target() as HTMLInputElement).value).toBe("10");
    fireEvent.keyDown(target(), { key: "Enter" });
    await waitFor(() => expect(result().dataset.solveState).toBe("met"));
    expect(result().textContent).toContain(expected.activeSeconds + " s");
    expect(result().textContent).toMatch(/certified/i);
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
    const replay = { ...request, task: { ...request.task, type: "breakpoints" } };
    channel.onmessage!(new MessageEvent("message", { data: replay }));
    expect(channel.postMessage).toHaveBeenLastCalledWith({ result: stressBreakpoints(before, input, 10) });
    channel.onmessage!(new MessageEvent("message", { data: { ...replay, digest: "stale" } }));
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

const limits = () => screen.getByRole("button", { name: /what would reverse this/i }) as HTMLButtonElement;
const report = () => document.getElementById("breakpoint-report");
describe("reversal checks", () => {
  it("keeps the neighboring core and draft-exemption thresholds on their own mixes; tries only an explicit certified core", async () => {
    const p = proposal();
    const prior = JSON.stringify(p);
    const onTryCore = vi.fn();
    const { rerender } = render(<ConstraintChain {...p} revision={1} branchId="a" onTryCore={onTryCore} />);
    expect(report()).toBeNull();
    fireEvent.click(limits());
    const attempt = await screen.findByRole("button", { name: /try 330 s/i });
    const content = report()!.textContent;
    expect(content).toMatch(/330 s.*10\/10.*331 s.*9\/10/);
    expect(content).toMatch(/#10.*331 s.*329 s/);
    expect(content).toMatch(/95%.*9\/10/);
    expect(content).toMatch(/draft.*\+1 exception.*33.34%.*10\/10.*33.33%.*9\/10/i);
    expect(content).toMatch(/not payment approval/i);
    expect(onTryCore).not.toHaveBeenCalled();
    fireEvent.click(attempt);
    expect(onTryCore).toHaveBeenCalledWith(330);
    fireEvent.click(screen.getByRole("button", { name: /compare/i }));
    const rows = screen.getAllByRole("row");
    expect(rows[1].textContent).toMatch(/same mix.*9\/10.*10\/10.*10\/10.*10\/10.*10\/10/i);
    expect(rows[2].textContent).toMatch(/\+1 exception.*9\/10.*9\/10.*9\/10.*10\/10.*9\/10/i);
    expect(report()!.textContent).toMatch(/priority.*9.*9.*exception.*standard/i);
    rerender(<ConstraintChain {...p} revision={2} branchId="a" onTryCore={onTryCore} />);
    expect(report()).toBeNull();
    expect(JSON.stringify(p)).toBe(prior);
  });

  it("never offers a preview for partial targets or unknown capacity", async () => {
    const onTryCore = vi.fn();
    const { rerender } = render(<ConstraintChain {...proposal()} onTryCore={onTryCore} />);
    fireEvent.change(target(), { target: { value: "9" } });
    fireEvent.click(limits());
    await waitFor(() => expect(report()?.textContent).toMatch(/tested/i));
    expect(document.getElementById("try-certified-core")).toBeNull();
    rerender(<ConstraintChain {...proposal("ap-exception", null)} onTryCore={onTryCore} />);
    fireEvent.change(target(), { target: { value: "10" } });
    fireEvent.click(limits());
    await waitFor(() => expect(report()?.textContent).toMatch(/unknown|unavailable/i));
    expect(report()?.textContent).not.toMatch(/\b0\/10/);
    expect(document.getElementById("try-certified-core")).toBeNull();
    expect(onTryCore).not.toHaveBeenCalled();
  });

  it("cancels a certificate when only an issuer prohibition in evidence detail changes", async () => {
    const p = proposal();
    function addRule(detail: string) {
      const evidence = { ...p.before.nodes[0], id: "issuer", data: { family: "evidence" as const, title: "Policy", detail } };
      return projectProbe([...p.before.nodes, evidence], p.before.edges, 10);
    }
    const before = addRule("Policy text");
    const restricted = addRule("The issuer forbids machine release.");
    expect(restricted.derived.digest).toBe(before.derived.digest);
    const { rerender } = render(<ConstraintChain {...p} before={before} />);
    fireEvent.click(limits());
    await waitFor(() => expect(report()?.textContent).toContain("33.34%"));
    rerender(<ConstraintChain {...p} before={restricted} />);
    expect(report()).toBeNull();
    fireEvent.click(limits());
    await waitFor(() => expect(report()?.textContent).toContain("330 s"));
    expect(report()?.textContent).not.toContain("33.34%");
  });

  it("starts only on demand, cancels on scope changes, rejects late output and does not send the owner", async () => {
    const posted = vi.fn(), terminate = vi.fn();
    let reply!: (event: MessageEvent) => void;
    vi.stubGlobal("Worker", class {
      postMessage = posted;
      terminate = terminate;
      set onmessage(callback: typeof reply) { reply = callback; }
    });
    const p = proposal();
    p.input = { ...p.input, fallback_owner: "private actor" };
    const { rerender } = render(<ConstraintChain {...p} branchId="a" revision={1} />);
    expect(posted).not.toHaveBeenCalled();
    fireEvent.click(limits());
    expect(posted).toHaveBeenCalledOnce();
    expect(posted.mock.calls[0][0].task).toMatchObject({ type: "breakpoints", input: { fallback_owner: null } });
    rerender(<ConstraintChain {...p} branchId="b" revision={1} />);
    await waitFor(() => expect(terminate).toHaveBeenCalledOnce());
    reply(new MessageEvent("message", { data: { result: stressBreakpoints(p.before, p.input, 10) } }));
    expect(report()).toBeNull();
    fireEvent.click(limits());
    fireEvent.change(target(), { target: { value: "8" } });
    await waitFor(() => expect(terminate).toHaveBeenCalledTimes(2));
    fireEvent.click(limits());
    fireEvent.click(screen.getByRole("button", { name: /cancel/i }));
    await waitFor(() => expect(terminate).toHaveBeenCalledTimes(3));
    expect(report()).toBeNull();
    rerender(<ConstraintChain {...p} branchId="b" revision={1} disabled />);
    expect(limits().disabled).toBe(true);
    expect(solve().disabled).toBe(true);
  });
});
