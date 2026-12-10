// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { instantiatePack } from "../../src/domain/packs/instantiate";
import { packById } from "../../src/domain/packs";
import {
  advanceLoop,
  restoreLoopRun,
  resumeLoop,
  serializeLoopRun,
  startLoop,
  type LoopRequest,
  type LoopState,
} from "../../src/domain/loop";
import type { LoopRunRecord } from "../../src/domain/loop";
import { LoopPanel } from "../../src/panels/LoopPanel";
import type { BoardEdge, BoardNode } from "../../src/domain/types";

const DIGEST = "a".repeat(64);
const UNITS = 20;
const OBJECTIVE =
  "Serve this week's cases with fewer occupied minutes, without hiding a failure.";
const CANDIDATES: LoopRequest["candidates"] = [
  { kind: "preset", presetId: "collect_earlier" },
  { kind: "preset", presetId: "assist_and_review" },
];

const pack = instantiatePack(packById("ap-exception")!);
const baseNodes: BoardNode[] = pack.nodes;
const baseEdges: BoardEdge[] = pack.edges;

function withGate(nodes: BoardNode[], gateId: string, state: "pass" | "fail" | "unknown"): BoardNode[] {
  return nodes.map((node) => ({
    ...node,
    data: {
      ...node.data,
      gates: (node.data.gates ?? []).map((gate) => (gate.id === gateId ? { ...gate, state } : gate)),
    },
  }));
}

function unknownGateIds(nodes: BoardNode[]): string[] {
  return [
    ...new Set(
      nodes.flatMap((node) =>
        (node.data.gates ?? []).filter((gate) => gate.state === "unknown").map((gate) => gate.id),
      ),
    ),
  ];
}

function frozenRequest(
  nodes: BoardNode[],
  budget = { maxReplays: 2, maxMinutes: 20 },
): LoopRequest {
  return {
    baselineId: "AP baseline · rev 0",
    baselineDigest: DIGEST,
    objective: OBJECTIVE,
    nodes,
    edges: baseEdges,
    requestedUnits: UNITS,
    candidates: CANDIDATES,
    hardGates: unknownGateIds(nodes),
    honorProtectedGates: true,
    budget,
    maxProposals: 6,
    maxRounds: 4,
  };
}

function apiRun(record: LoopRunRecord, overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    id: "loop-1",
    blueprint_id: "bp",
    branch_id: "br",
    baseline_run_id: record.baseline_id,
    baseline_digest: record.baseline_digest,
    baseline: {
      nodes: baseNodes,
      edges: baseEdges,
      requested_units: UNITS,
      engine_version: "serial",
    },
    objective: record.objective,
    policy_version: record.policy_version,
    max_proposals: record.max_proposals,
    max_rounds: record.max_rounds,
    budget: record.budget,
    status: record.status,
    rounds: record.rounds,
    parent_proposal_id: record.parent_proposal_id,
    semantic_fingerprint: record.semantic_fingerprint,
    counterexamples: record.counterexamples,
    new_costs: record.new_costs,
    unresolved_evidence: record.unresolved_evidence,
    stopping_reason: record.stopping_reason,
    replays: record.replays,
    spent_minutes: record.spent_minutes,
    proposals: record.proposals,
    ...overrides,
  };
}

type Call = { url: string; method: string; body: Record<string, unknown> | null };
let calls: Call[] = [];
let getRun: Record<string, unknown> | null = null;
let createdRun: Record<string, unknown> | null = null;
let advanceRun: ((body: Record<string, unknown>) => Record<string, unknown>) | null = null;
let advanceFailure: { code: string; message: string } | null = null;

function json(body: unknown) {
  return Promise.resolve({
    ok: true,
    status: 200,
    statusText: "OK",
    text: async () => JSON.stringify(body),
  });
}

function installFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      const method = init.method ?? "GET";
      let body: Record<string, unknown> | null = null;
      if (typeof init.body === "string") body = JSON.parse(init.body) as Record<string, unknown>;
      calls.push({ url, method, body });
      if (url.includes("loop-runs?limit=10")) {
        return json({ items: getRun ? [getRun] : [] });
      }
      if (url.endsWith("/loop-runs") && method === "POST") {
        return json(createdRun);
      }
      if (url.endsWith("/advance")) {
        if (advanceFailure) {
          return Promise.resolve({
            ok: false,
            status: 409,
            statusText: "Conflict",
            text: async () => JSON.stringify(advanceFailure),
          });
        }
        return json(advanceRun ? advanceRun(body ?? {}) : getRun);
      }
      if (url.endsWith("/stop")) return json(getRun);
      return json({});
    }),
  );
}

function renderPanel(nodes: BoardNode[], edges: BoardEdge[], units = UNITS) {
  return render(
    <LoopPanel
      blueprintId="bp"
      branchId="br"
      branchName="AP baseline"
      rev={0}
      nodes={nodes}
      edges={edges}
      requestedUnits={units}
    />,
  );
}

beforeEach(() => {
  calls = [];
  getRun = null;
  createdRun = null;
  advanceRun = null;
  advanceFailure = null;
  installFetch();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("LoopPanel resume against the stored baseline (F-03/F-04)", () => {
  it("replays the stored route after the live branch is edited, and keeps the digest", async () => {
    const frozen = frozenRequest(baseNodes);
    const record = serializeLoopRun(startLoop(frozen), "loop-1");
    // Only the first candidate is still pending; it replays against the frozen
    // graph and is charged once.
    record.proposals = record.proposals.slice(0, 1);
    getRun = apiRun(record);

    const expected = advanceLoop(restoreLoopRun(record), frozen);
    expect(expected.rounds).toBe(1);
    expect(expected.replays).toBe(1);
    advanceRun = () => apiRun(serializeLoopRun(expected, "loop-1"));

    // The live branch renamed/changed a time after the run was frozen. A replay
    // rebuilt from this graph cannot resolve the pending candidate and charges
    // nothing, which is exactly the bug this test rejects.
    const editedNodes = baseNodes.map((node) =>
      node.id === "ap-match"
        ? { ...node, data: { ...node.data, activeSeconds: 1, title: "Edited after the run" } }
        : node,
    );
    const liveRequest = { ...frozen, nodes: editedNodes };
    const wrong = advanceLoop(restoreLoopRun(record), liveRequest);
    expect(wrong.rounds).toBe(0);

    const { rerender } = renderPanel(baseNodes, baseEdges);
    await screen.findByRole("button", { name: /Resume/ });
    rerender(
      <LoopPanel
        blueprintId="bp"
        branchId="br"
        branchName="AP baseline"
        rev={1}
        nodes={editedNodes}
        edges={baseEdges}
        requestedUnits={UNITS}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: /Resume/ }));

    await waitFor(() => {
      expect(calls.some((call) => call.url.endsWith("/advance"))).toBe(true);
    });
    const advance = calls.find((call) => call.url.endsWith("/advance"))!;
    expect(advance.body?.budget).toEqual({ max_replays: 2, max_minutes: 20 });
    const settled = (advance.body?.proposals as Array<Record<string, unknown>>)[0];
    expect(settled.status).toBe("unresolved");
    expect(settled.charged).toBe(true);
    expect(settled.round).toBe(1);

    await waitFor(() => {
      expect(document.getElementById("loop-replays")?.textContent).toContain("1 replay(s)");
    });
    const digest = document.getElementById("loop-baseline-digest")?.textContent ?? "";
    expect(digest).toContain(DIGEST);
    expect(digest).toContain("AP baseline");
    expect(screen.getByText(/Resumed run loop-1/).textContent).toContain("1 replay(s)");
  });

  it("offers a fresh-budget new run instead of a resume after a budget stop", async () => {
    const frozen = frozenRequest(baseNodes);
    const first = advanceLoop(startLoop(frozen), frozen);
    const paused: LoopState = {
      ...first,
      status: "paused",
      stopKind: "budget",
      stoppingReason: "budget: 1/1 replays, 1/20 minutes",
      budget: { maxReplays: 1, maxMinutes: 20 },
    };
    const record = serializeLoopRun(paused, "loop-1");
    getRun = apiRun(record, { status: "paused" });
    createdRun = apiRun(serializeLoopRun(startLoop(frozen), "loop-2"), { id: "loop-2" });

    renderPanel(baseNodes, baseEdges);
    await screen.findByRole("button", { name: "Start a new run (fresh budget)" });
    expect(screen.queryByRole("button", { name: /Resume/ })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Start a new run (fresh budget)" }));
    await waitFor(() => {
      expect(calls.some((call) => call.url.endsWith("/loop-runs") && call.method === "POST")).toBe(
        true,
      );
    });
    const created = calls.find((call) => call.url.endsWith("/loop-runs") && call.method === "POST")!;
    // The fresh run starts under the declared fresh budget, not a larger promise
    // attached to the stopped run.
    expect(created.body?.budget).toEqual({ max_replays: 3, max_minutes: 20 });
    expect((created.body?.baseline as Record<string, unknown>).requested_units).toBe(UNITS);
    expect(calls.some((call) => call.url.endsWith("/advance"))).toBe(false);
    await waitFor(() => {
      expect(document.getElementById("loop-notice")?.textContent).toContain("fresh budget");
    });
  });

  it("resumes an unknown-evidence pause and re-checks the branch's decided gate", async () => {
    const unknownNodes = withGate(baseNodes, "authorized_release", "unknown");
    const frozen = frozenRequest(unknownNodes);
    const start = startLoop(frozen);
    const blocked: LoopState = {
      ...start,
      status: "paused",
      stopKind: "unknown_evidence",
      stoppingReason: "unknown decisive evidence: authorized_release",
      proposals: [
        {
          ...start.proposals[0],
          status: "blocked_pending_evidence",
          reason: "blocked pending evidence: authorized_release has no decided value",
          blockedOn: ["authorized_release"],
        },
      ],
    };
    const record = serializeLoopRun(blocked, "loop-1");
    getRun = apiRun(record, { status: "paused" });

    // The route and the counts stay frozen; only the evidence state is decided on
    // the branch. The rechecked candidate now replays and is charged once.
    const decidedNodes = withGate(baseNodes, "authorized_release", "pass").map((node) => ({
      ...node,
      data: {
        ...node.data,
        // The route/time edit must still not enter the replay.
        activeSeconds: node.id === "ap-match" ? 1 : node.data.activeSeconds,
      },
    }));
    const expected = advanceLoop(
      resumeLoop(restoreLoopRun(record), {
        maxReplays: record.budget.max_replays,
        maxMinutes: record.budget.max_minutes,
      }),
      {
        ...frozen,
        nodes: withGate(baseNodes, "authorized_release", "pass"),
      },
    );
    expect(expected.rounds).toBe(1);
    expect(expected.replays).toBe(1);
    advanceRun = () => apiRun(serializeLoopRun(expected, "loop-1"));

    renderPanel(decidedNodes, baseEdges);
    await screen.findByRole("button", { name: "Resume and re-check evidence" });
    await userEvent.click(screen.getByRole("button", { name: "Resume and re-check evidence" }));

    await waitFor(() => {
      expect(calls.some((call) => call.url.endsWith("/advance"))).toBe(true);
    });
    const advance = calls.find((call) => call.url.endsWith("/advance"))!;
    expect(advance.body?.budget).toEqual({ max_replays: 2, max_minutes: 20 });
    const settled = (advance.body?.proposals as Array<Record<string, unknown>>)[0];
    expect(settled.status).toBe("unresolved");
    expect(settled.charged).toBe(true);
    await waitFor(() => {
      expect(document.getElementById("loop-notice")?.textContent).toContain("1 replay(s)");
    });
  });

  it("never shows a replay the server refused", async () => {
    const frozen = frozenRequest(baseNodes);
    const record = serializeLoopRun(startLoop(frozen), "loop-1");
    record.proposals = record.proposals.slice(0, 1);
    getRun = apiRun(record);
    advanceFailure = {
      code: "loop_round_conflict",
      message: "The run is at round 0; the next round is 1, not 2.",
    };

    renderPanel(baseNodes, baseEdges);
    await screen.findByRole("button", { name: /Resume/ });
    await userEvent.click(screen.getByRole("button", { name: /Resume/ }));

    await waitFor(() => {
      expect(document.getElementById("loop-notice")?.textContent).toContain("Not saved");
    });
    // The local preview computed a replay, but the notebook refused it. The
    // screen keeps the persisted ledger: zero replays and a still-pending card.
    expect(document.getElementById("loop-replays")?.textContent).toContain("0 replay(s)");
    const proposal = document.querySelector("#loop-report li");
    expect(proposal?.getAttribute("data-status")).toBe("pending");
    expect(proposal?.getAttribute("data-charged")).toBe("false");
  });

  it("retires a candidate on a hard stress scenario and shows and stores its exact counterexample", async () => {
    // The routed AP week with every gate decided, a fee on the demand card and the
    // buyer's refusal of that fee on record: the ordinary panel must retire the
    // redesign, not only the domain function with test-supplied scenarios.
    const routed = instantiatePack(packById("ap-routed")!);
    const nodes: BoardNode[] = routed.nodes.map((node) => {
      const decided = (node.data.gates ?? []).map((gate) => ({ ...gate, state: "pass" as const }));
      if (node.data.family === "demand") {
        return {
          ...node,
          data: {
            ...node.data,
            unitPriceCents: 5000,
            gates: [{ id: "buyer_accepts_fee", state: "fail" as const }],
          },
        };
      }
      return node.data.gates ? { ...node, data: { ...node.data, gates: decided } } : node;
    });
    renderPanel(nodes, routed.edges, 10);
    await userEvent.click(screen.getByRole("button", { name: "Run the loop" }));

    await waitFor(() => {
      expect(document.querySelector('#loop-report li[data-status="rejected"]')).not.toBeNull();
    });
    const retired = document.querySelector('#loop-report li[data-status="rejected"]')!;
    expect(retired.textContent).toContain("Budget refusal");
    const exact = retired.querySelector('[data-counterexample="budget_refusal"]');
    expect(exact).not.toBeNull();
    expect(exact?.textContent).toContain("0 released");
    expect(exact?.textContent).toContain("rejected");

    await waitFor(() => {
      expect(calls.some((call) => call.url.endsWith("/loop-runs") && call.method === "POST")).toBe(true);
    });
    const created = calls.find((call) => call.url.endsWith("/loop-runs") && call.method === "POST")!;
    const sent = (created.body?.proposals as Array<{ status: string; counterexamples: string[] }>).find(
      (proposal) => proposal.status === "rejected",
    )!;
    // The words, then the exact counterexample as one short tagged line.
    expect(sent.counterexamples.some((line) => line.startsWith("counterexample/1 "))).toBe(true);
    for (const line of sent.counterexamples) expect(line.length).toBeLessThanOrEqual(500);
  });

  it("reads back a run as the notebook stores it, without the fields it does not keep", async () => {
    // The API keeps no `source`, `preview_id` or `assumptions` for a proposal. A
    // reload used to throw on the missing list and silently show no run at all.
    const frozen = frozenRequest(baseNodes);
    const settled = advanceLoop(startLoop(frozen), frozen);
    const record = serializeLoopRun(settled, "loop-1");
    const stored = record.proposals.map((proposal) => {
      const { source: _s, preview_id: _p, assumptions: _a, ...kept } = proposal as Record<string, unknown>;
      return kept;
    });
    getRun = apiRun(record, { proposals: stored });

    renderPanel(baseNodes, baseEdges);
    await waitFor(() => {
      expect(document.getElementById("loop-report")?.getAttribute("data-source")).toBe("persisted");
    });
    expect(document.querySelectorAll("#loop-report li").length).toBe(record.proposals.length);
    // A preset candidate's assumptions are rebuilt from the stored baseline.
    expect(document.querySelector("#loop-report li")?.textContent).toContain("Assumptions:");
  });
});
