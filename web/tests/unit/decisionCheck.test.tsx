// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ap from "../../../fixtures/studio/ap.axiom.json";
import type { EvidenceCheck } from "../../src/api/evidenceCheck";
import { stressBreakpoints } from "../../src/domain/breakpoints";
import { projectProbe } from "../../src/domain/probe";
import { fromGraphPayload, type GraphPayload } from "../../src/domain/snapshot";
import { ghostOptions } from "../../src/domain/synthesis";
import { inspectDecision, summarizeInspection } from "../../src/domain/selfInspection";
import { DecisionCheck } from "../../src/panels/DecisionCheck";

const evidence: EvidenceCheck = {
  version: "evidence-check/1", receipt: "c".repeat(64), status: "counterevidence",
  items: [
    { claim_id: "claim", anchor: "located", basis: "recorded_review", relation: "supports", reason_code: "review_supports" },
    { claim_id: "other", anchor: "located", basis: "recorded_review", relation: "contradicts", reason_code: "review_contradicts" },
  ],
  next_check: {
    question: "Which original record led the reviewer to dispute this claim?",
    answerable_by: "Process owner",
    answer_that_changes: "If the same cases and period are involved, recheck the claim. Otherwise narrow its scope.",
  },
  limits: ["Reviews are recorded opinions. Up to three permitted references, not proof or authorization."],
};
const targetId = "ap-exception";
function example(detail = "PRIVATE", gate = false) {
  const { nodes, edges } = fromGraphPayload(ap.graph as GraphPayload);
  for (const id of ["claim", "other"]) {
    nodes.push({ ...nodes[0], id, data: { family: "evidence", title: "PRIVATE", quote: "PRIVATE", detail } });
    edges.push({ id: "link-" + id, source: id, target: targetId, relation: "attaches_evidence" });
  }
  if (gate) {
    nodes.find(n => n.id === targetId)!.data = { ...nodes.find(n => n.id === targetId)!.data,
      gates: [{ id: "permission", state: "unknown" }] };
    const split = nodes.find(n => n.id === "ap-split")!;
    split.data = { ...split.data, holdGate: "permission" };
  }
  return { branchId: "saved", revision: 4, targetId, claimId: "claim", board: projectProbe(nodes, edges, 10),
    evidence, onUnavailable: vi.fn() };
}
const reply = (body = evidence) => new Response(JSON.stringify(body));
const inspect = () => screen.getByRole("button", { name: /test this decision/i });
const result = () => document.getElementById("decision-result");
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("one local inspection of a saved claim", () => {
  it("checks the same receipt around one read-only replay and shows a contradiction before a modeled gain", async () => {
    const p = example();
    const before = JSON.stringify(p.board);
    const fetch = vi.fn(async () => reply());
    vi.stubGlobal("fetch", fetch);
    render(<DecisionCheck {...p} />);
    expect(fetch).not.toHaveBeenCalled();
    expect(document.querySelector("#claim-next")?.textContent).toContain("Process owner");
    fireEvent.click(inspect());
    await waitFor(() => expect(result()?.dataset.status).toBe("disputed"));
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const [url, init] of fetch.mock.calls as unknown as [string, RequestInit][]) {
      expect(url).toBe("/api/branches/saved/evidence-check");
      expect(JSON.parse(String(init.body))).toEqual({ base_rev: 4, target_id: targetId, claim_id: "claim", expected_receipt: evidence.receipt });
    }
    expect(result()?.textContent).toMatch(/9\/10.*10\/10.*330 s.*331 s.*#10/);
    expect(result()?.textContent).toContain("Not payment approval");
    expect(result()?.textContent).not.toMatch(/PRIVATE|earned|verified|authorized/i);
    expect(document.querySelectorAll("#claim-next")).toHaveLength(1);
    expect(document.querySelector("#claim-next")?.textContent).toContain(evidence.next_check.question);
    expect(JSON.stringify(p.board)).toBe(before);
  });

  it("does not upgrade a located quote, an incomplete sample or an unsupported board into a verdict", () => {
    const { board } = example();
    const report = stressBreakpoints(board, ghostOptions(board, targetId)[0], 10)!;
    const open: EvidenceCheck = { ...evidence, status: "insufficient", items: [
      { claim_id: "claim", anchor: "located", basis: "unreviewed", relation: "insufficient", reason_code: "unreviewed" },
    ] };
    expect(summarizeInspection(open, report).status).toBe("unknown");
    expect(summarizeInspection(evidence, null).status).toBe("unsupported");
    const reviewed: EvidenceCheck = { ...evidence, status: "reviewed_only", items: [evidence.items[0]] };
    const partial = { ...report, core: { ...report.core, proof: "tested" as const } };
    expect(summarizeInspection(reviewed, partial).witness).not.toMatch(/certified|exact/i);
    expect(summarizeInspection(reviewed, partial).witness).toMatch(/tested/i);
    expect(summarizeInspection(reviewed, report).status).toBe("reversal");
    expect(summarizeInspection(reviewed, { ...report, core: { ...report.core, proof: "unknown" } }).status).toBe("unknown");
  });

  it("a missing approval outranks throughput and disagreement; never names a reviewer or grants authority", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => reply()));
    const data = await inspectDecision(example("PRIVATE", true), new AbortController().signal);
    expect(data.status).toBe("blocked");
    expect(data.next.question).toMatch(/authori|approval/i);
    expect(JSON.stringify(data)).not.toContain("PRIVATE");
  });

  it.each([1, 2])("invalidates the whole receipt at permission check %i without showing old output", async n => {
    const p = example();
    let call = 0;
    vi.stubGlobal("fetch", vi.fn(async () => ++call === n ? reply({ ...evidence, receipt: "d".repeat(64) }) : reply()));
    render(<DecisionCheck {...p} />);
    fireEvent.click(inspect());
    await waitFor(() => expect(p.onUnavailable).toHaveBeenCalledOnce());
    expect(call).toBe(n);
    expect(result()).toBeNull();
  });

  it("refuses detached references and an inconsistent digest before requesting data", async () => {
    const p = example();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    for (const board of [{ ...p.board, edges: p.board.edges.slice(0, -1) },
      { ...p.board, derived: { ...p.board.derived, digest: "wrong" } }]) {
      await expect(inspectDecision({ ...p, board }, new AbortController().signal)).rejects.toThrow();
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("aborts an active worker on issuer-only changes and discards its late response", async () => {
    const p = example();
    const stop = vi.fn(), sent = vi.fn();
    let send!: (event: MessageEvent) => void;
    vi.stubGlobal("Worker", class {
      postMessage = sent;
      terminate = stop;
      set onmessage(cb: typeof send) { send = cb; }
    });
    const fetch = vi.fn(async () => reply());
    vi.stubGlobal("fetch", fetch);
    const { rerender } = render(<DecisionCheck {...p} />);
    fireEvent.click(inspect());
    await waitFor(() => expect(sent).toHaveBeenCalledOnce());
    const next = example("Issuer forbids machine release.");
    expect(next.board.derived.digest).toBe(p.board.derived.digest);
    rerender(<DecisionCheck {...next} />);
    await waitFor(() => expect(stop).toHaveBeenCalledOnce());
    send(new MessageEvent("message", { data: { result: {} } }));
    expect(fetch).toHaveBeenCalledOnce();
    expect(result()).toBeNull();
  });

  it("stops a request that ignores abort after 15s; manual cancel never replays", async () => {
    vi.useFakeTimers();
    const p = example();
    let signal!: AbortSignal;
    vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => {
      signal = init.signal!;
      return new Promise(() => {});
    }));
    render(<DecisionCheck {...p} />);
    fireEvent.click(inspect());
    fireEvent.click(screen.getByRole("button", { name: /cancel/i }));
    expect(signal.aborted).toBe(true);
    expect(p.onUnavailable).not.toHaveBeenCalled();
    fireEvent.click(inspect());
    await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
    expect(signal.aborted).toBe(true);
    expect(p.onUnavailable).toHaveBeenCalledOnce();
    expect(result()).toBeNull();
  });
});

describe("the proposed intervention, not a different step-time boundary", () => {
  const reviewed: EvidenceCheck = { ...evidence, status: "reviewed_only", items: [evidence.items[0]] };
  function proposal(availableSeconds: number, fixed: boolean) {
    const { nodes, edges } = fromGraphPayload(ap.graph as GraphPayload);
    const observedCases = Array.from({ length: 10 }, (_, i) => ({
      id: "fiction-" + i, source: "fiction", route: i < 8 ? "standard" as const : "exception" as const,
    }));
    const board = projectProbe(nodes.map(n => n.id === "ap-reviewer"
      ? { ...n, data: { ...n.data, availableSeconds } }
      : fixed && n.id === "ap-split" ? { ...n, data: { ...n.data, observedCases, order: "observed" as const } }
      : n), edges, 10);
    return stressBreakpoints(board, ghostOptions(board, targetId)[0], 10)!;
  }

  it.each([[1140, true], [1260, false]] as const)("does not label a miss at the limit a reversal at 270s (%i)", (cap, fixed) => {
    const report = proposal(cap, fixed);
    expect(report.reduced?.served).toBe(9);
    expect(report.reduced?.value).not.toBe(270);
    const result = summarizeInspection(reviewed, report);
    expect(result.status).toBe("no_reversal");
    const proposed = report.controls.find(c => c.kind === "standardize")!;
    expect(proposed.reduced).toMatchObject({ value: 270, served: 10, poolAvailableSeconds: cap - Math.floor(cap / 20) });
    expect(result.finding).toMatch(/270 s.*10\/10/);
    expect(result.witness).toMatch(/limit/i);
    if (fixed) expect(proposed.extra).toBeNull();
  });

  it("names the tested action and changed mix that actually miss", () => {
    const report = proposal(1140, false);
    const result = summarizeInspection(reviewed, report);
    expect(result.status).toBe("reversal");
    expect(result.finding).toMatch(/270 s.*9\/10.*exception/i);
    expect(result.witness).toMatch(/330 s.*331 s/);
  });

  it("names the actual cut instead of the step-time limit when capacity reverses a proposal", () => {
    const report = proposal(1030, true);
    const result = summarizeInspection(reviewed, report);
    expect(result.status).toBe("reversal");
    expect(result.finding).toMatch(/270 s.*9\/10.*979 s available/);
  });

  it("does not count a different action or a missing test as a survival", () => {
    const report = proposal(1140, true);
    for (const row of report.controls) if (row.kind === "standardize") row.reduced = report.reduced;
    expect(summarizeInspection(reviewed, report).status).toBe("unknown");
  });
});
