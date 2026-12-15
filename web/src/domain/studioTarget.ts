import { api, type ActionResult } from "../api/client";
import { useBlueprint } from "../state/blueprint";
import type { DraftPayload } from "./hydrate";
import { prepareDeconstruct, type GraphSnapshot } from "./prepareCandidate";
import { seedFor } from "./seeds";
import { toGraphPayload } from "./snapshot";
import type { EconomicLens } from "./studio";

export type StudioTarget = {
  topic: string;
  mode: "business" | "workflow" | "career";
  blueprintId: string;
  branchId: string;
  rev: number;
  snapshot: GraphSnapshot;
};
export type TargetProvider = Awaited<ReturnType<typeof api.actionUsage>>;

/** No provider call on Enter. The new local project has neither the previous
 * board's evidence nor a dummy process a fixture could mistakenly retain. */
export async function startStudioTarget(text: string, lens: EconomicLens): Promise<StudioTarget> {
  const topic = text.trim();
  if (!topic || Array.from(topic).length > 120 || /[\r\n]/.test(text)) throw new Error("Name a target in one line of 120 characters or less.");
  const state = useBlueprint.getState();
  const mode = lens === "role_mastery" ? "career" : lens === "client_pitch" ? "workflow" : "business";
  const blank = seedFor("blank");
  // Keep the board's cards neutral. Only the explicitly reviewed topic, not
  // the project's original title, belongs in the provider's packet.
  await state.createProject({
    seed: { ...blank, mode, nodes: blank.nodes.filter((n) => n.data.family !== "process"), edges: [] },
    word: "", title: topic, synthetic: [],
  });
  const current = useBlueprint.getState();
  const { blueprintId, branchId, rev, nodes, edges, requestedUnits, nextNodeNumber } = current;
  if (!blueprintId || !branchId || blueprintId === state.blueprintId || branchId === state.branchId ||
      current.title !== topic || current.saveState !== "saved" || current.whatIf || edges.length ||
      nodes.some((node) => node.data.family === "process")) {
    throw new Error(current.saveError || "Couldn't start a new project. No target was sent.");
  }
  current.setLens(mode === "career" ? "role" : mode);
  return { topic, mode, blueprintId, branchId, rev, snapshot: { nodes, edges, requestedUnits, nextNodeNumber } };
}

export function assertCurrentTarget(target: StudioTarget) {
  const state = useBlueprint.getState();
  if (state.branchId !== target.branchId || state.blueprintId !== target.blueprintId ||
      state.rev !== target.rev || state.saveState !== "saved" || state.whatIf ||
      JSON.stringify(toGraphPayload(state.nodes, state.edges)) !==
        JSON.stringify(toGraphPayload(target.snapshot.nodes, target.snapshot.edges))) {
    throw new Error("The project changed. Start a fresh preview from the target menu.");
  }
}

export function validTargetProvider(info: TargetProvider) {
  return !!info && typeof info.provider_guard === "string" && /^[a-f0-9]{64}$/.test(info.provider_guard) &&
    (info.provider === "fixture" ? info.provider_label === "fixture"
      : info.provider === "live" && typeof info.provider_host === "string" && !!info.provider_host.trim() &&
        typeof info.provider_label === "string" && /^(opencode|gemini):\S+$/u.test(info.provider_label));
}

/** The guarded API is the only source of a draft. Studio requests do not send
 * notebook excerpts, and a valid abstention is never an actionable proposal. */
export async function previewTarget(target: StudioTarget, topic: string, provider: TargetProvider, signal: AbortSignal) {
  if (!validTargetProvider(provider) || !topic.trim() || topic.length > 2000) throw new Error("Check the target and provider.");
  assertCurrentTarget(target);
  const request_id = crypto.randomUUID();
  const response = await api.runAction("deconstruct", {
    request_id, blueprint_id: target.blueprintId, branch_id: target.branchId, base_rev: target.rev,
    target_id: null, source_spans: [], args: { topic: topic.trim(), mode: target.mode },
  }, signal, provider.provider_guard);
  assertCurrentTarget(target);
  if (response.request_id !== request_id || response.branch_id !== target.branchId || response.base_rev !== target.rev ||
      (response.origin !== provider.provider && response.origin !== "template")) {
    throw new Error("This preview did not match the request. Nothing was applied.");
  }
  if (response.outcome === "abstained") throw new Error("No supported draft. Add a clearer trigger, steps and outcome.");
  if ((response.outcome !== "validated" && response.outcome !== "fallback") ||
      !Array.isArray(response.payload.steps) || !response.payload.steps.length ||
      !Array.isArray(response.payload.citations) || response.payload.citations.length) {
    throw new Error("No usable steps were returned. Nothing was applied.");
  }
  return response;
}

/** A one-unit scenario is a deliberate modeling basis, not measured weekly
 * demand. Keep the price, timing, resource capacity and costs unknown. */
export function targetCandidate(target: StudioTarget, response: ActionResult) {
  const payload = response.payload as DraftPayload;
  const clip = (value?: string) => value?.trim().slice(0, 120);
  const candidate = prepareDeconstruct(target.snapshot, {
    ...payload, trigger: clip(payload.trigger), payer: clip(payload.payer), outcome: clip(payload.outcome),
    steps: payload.steps?.map((step) => ({ ...step, title: clip(step.title) ?? "" })),
  });
  const count = candidate.addedSteps;
  if (!count || count !== payload.steps?.length) throw new Error("Every step needs a title before it can be added.");
  // The serial path limit includes demand and outcome, not the resource pool.
  if (count > 38) throw new Error("Split the workflow into smaller parts. The canvas supports 38 steps per serial path.");
  let index = 0;
  const nodes = candidate.nodes.map((node) => {
    const data = node.data;
    if (data.family === "constraint") return { ...node, position: { x: 160 * (count + 1), y: 280 } };
    const x = data.family === "demand" ? 0 : data.family === "economics" ? 320 * (count + 1) : 320 * ++index;
    const tag = { ...data, subtitle: "Assumed · draft" };
    if (data.family === "demand") return { ...node, position: { x, y: 0 }, data: {
      ...tag, requestedUnits: 1, provenance: { requestedUnits: "assumed" as const },
      detail: "One illustrative unit. Confirm weekly demand, capacity and price before using the model.",
    } };
    return { ...node, position: { x, y: 0 }, data: data.family === "process"
      ? { ...tag, reworkBps: null, repeatCents: null, setupCents: null } : tag };
  });
  return { nodes, edges: candidate.edges };
}
