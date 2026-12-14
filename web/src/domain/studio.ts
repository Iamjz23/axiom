import type { GraphPayload } from "./snapshot";
import type { BoardNode, CardData } from "./types";

export type StudioTemplate = "service" | "enterprise" | "role";
export type EconomicLens = "role_mastery" | "owner_pl" | "client_pitch";
export type StudioStart = { template: StudioTemplate; lens: EconomicLens; prompt: string };
export type KpiBinding =
  | "revenue_cents" | "contribution_cents"
  | "held_cases" | "deferred_cases" | "exception_cases" | "released_cases"
  | "pool_demand_seconds" | "pool_used_seconds";
export type DomainKpi = {
  label: string;
  unit: "currency" | "cases" | "seconds";
  why_it_matters: string;
  binding: KpiBinding;
  pool_id?: string;
};
export type NodeContext = {
  why_insiders_keep_it: string;
  hidden_tax: string;
  discovery_question: string;
};
export type Assumption = { kind: "base_rate" | "missing" };
export type StudioConfidence =
  | (Assumption & { modified?: boolean })
  | { kind: "quoted"; source_label: string; source_id: string };
export type StudioMeta<C = StudioConfidence> = {
  /** Returned only by the server, never a self-declared observation. */
  practice?: "ap-practice/1";
  lens: EconomicLens;
  domain_kpis: [DomainKpi, DomainKpi];
  staffing?: { constraint_id: string; seconds_per_person: number };
  node_context: Record<string, NodeContext>;
  shadow_work: { node_id: string; label: string; confidence: "base_rate" }[];
  confidence: Record<string, Record<string, C>>;
};
/** The server turns raw quoted excerpts into private source records. Never store raw imports in UI state. */
export type StudioImport<C = Assumption | { kind: "quoted"; source_label: string; source_excerpt: string }> =
  Omit<StudioMeta<C>, "practice"> & {
    version: 1;
    title: string;
    mode: "business" | "career" | "workflow";
    graph: GraphPayload & { schema_version: 2 };
  };

export type QuickBarInput = { volume?: number; teamSize?: number; priceCents?: number | null };

function asAssumption(data: CardData, keys: string[]): CardData {
  const provenance = { ...data.provenance };
  const fieldMeta = { ...data.fieldMeta };
  for (const key of keys) {
    provenance[key] = data[key] == null ? "unknown" : "assumed";
    const unit = fieldMeta[key]?.unit;
    if (unit) fieldMeta[key] = { unit };
    else delete fieldMeta[key];
  }
  return { ...data, provenance, fieldMeta };
}

/**
 * Never display an old quote beside a changed number while autosave is pending.
 * Existing graph edits (inspector, presets, etc.) go through this same rule.
 * Undo restores the original graph and confidence snapshot together.
 */
export function reviseConfidence(before: BoardNode[], next: BoardNode[], meta: StudioMeta) {
  const previous = new Map(before.map((node) => [node.id, node.data]));
  let confidence = meta.confidence;
  const nodes = next.map((node) => {
    const original = previous.get(node.id);
    previous.delete(node.id);
    const fields = meta.confidence[node.id];
    if (!original || !fields || original === node.data) return node;
    const changed = Object.keys(fields).filter((key) => node.data[key] !== original[key]);
    if (!changed.length) return node;
    const values = { ...fields };
    const assumed: string[] = [];
    for (const key of changed) {
      if (key === "observedCases" && fields[key].kind === "missing" && original.observedCases == null &&
          node.data.observedCases?.length && node.data.provenance?.observedCases === "observed") {
        // An explicitly confirmed manual cohort is neither the old missing
        // input nor a newly invented excerpt. Keep its recorded provenance.
        delete values[key];
        continue;
      }
      const missing = node.data[key] == null;
      values[key] = { kind: missing ? "missing" : "base_rate", modified: true };
      // A fresh field-log observation supplies its own new evidence. An inherited
      // claim cannot be re-used for the new value.
      const claim = node.data.fieldMeta?.[key]?.claimId;
      if (!claim || claim === original.fieldMeta?.[key]?.claimId) assumed.push(key);
    }
    if (confidence === meta.confidence) confidence = { ...confidence };
    confidence[node.id] = values;
    return { ...node, data: asAssumption(node.data, assumed) };
  });
  for (const removed of previous.keys()) {
    if (confidence === meta.confidence) confidence = { ...confidence };
    delete confidence[removed];
  }
  return confidence === meta.confidence ? { nodes: next, studioMeta: meta }
    : { nodes, studioMeta: { ...meta, confidence } };
}

function targets(nodes: BoardNode[], meta: StudioMeta | null) {
  const demands = nodes.filter((node) => node.data.family === "demand");
  const demand = demands.length === 1 ? demands[0] : undefined;
  const binding = meta?.staffing;
  const seconds = binding?.seconds_per_person;
  const pool = nodes.find((node) => node.data.family === "constraint" && node.id === binding?.constraint_id);
  const staffing = pool && seconds && Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 1e9
    ? { pool, seconds } : undefined;
  return { demand, staffing };
}

export function quickBarValues(nodes: BoardNode[], meta: StudioMeta | null) {
  const { demand, staffing } = targets(nodes, meta);
  const available = staffing?.pool.data.availableSeconds;
  return {
    volume: demand?.data.requestedUnits ?? null,
    priceCents: demand?.data.unitPriceCents ?? null,
    teamSize: staffing && available != null && available % staffing.seconds === 0
      ? available / staffing.seconds : null,
  };
}

export function quickBarLocks(nodes: BoardNode[], meta: StudioMeta | null) {
  const { demand, staffing } = targets(nodes, meta);
  const locks: Partial<Record<keyof QuickBarInput, string>> = {};
  if (!demand) locks.volume = locks.priceCents = "Select a case with one demand card.";
  if (!staffing) locks.teamSize = "This case has no named pool with a per-person capacity.";
  const split = nodes.find((node) => node.data.family === "decision");
  if (split) {
    // The route mix is input, not a percentage to silently rescale.
    locks.volume = split.data.observedCases?.length || split.data.order === "observed"
      ? "Volume follows the observed case list. Change the cohort, not its count."
      : "Edit the split counts together to change volume.";
  }
  return locks;
}

/** Validate the whole operation first. All inputs use the engine's integer units. */
export function editQuickBar(nodes: BoardNode[], meta: StudioMeta | null, input: QuickBarInput): BoardNode[] {
  const locks = quickBarLocks(nodes, meta);
  const { demand, staffing } = targets(nodes, meta);
  const { volume, priceCents, teamSize } = input;
  function check(key: keyof QuickBarInput, value: number, max: number) {
    if (locks[key]) throw new Error(locks[key]);
    if (!Number.isSafeInteger(value) || value < 0 || value > max) {
      throw new Error(`Enter a whole number from 0 to ${max} for ${key}.`);
    }
  }
  if (volume !== undefined) check("volume", volume, 10_000);
  if (priceCents !== undefined) check("priceCents", priceCents ?? 0, 1e12);
  if (teamSize !== undefined) check("teamSize", teamSize, Math.floor(1e9 / (staffing?.seconds ?? 1)));
  return nodes.map((node) => {
    const patch: Partial<CardData> = {};
    if (node === demand) {
      if (volume !== undefined && node.data.requestedUnits !== volume) patch.requestedUnits = volume;
      if (priceCents !== undefined && node.data.unitPriceCents !== priceCents) patch.unitPriceCents = priceCents;
    }
    if (teamSize !== undefined && staffing?.pool === node) {
      const seconds = teamSize * staffing.seconds;
      if (seconds !== node.data.availableSeconds) patch.availableSeconds = seconds;
    }
    const keys = Object.keys(patch);
    return keys.length ? { ...node, data: asAssumption({ ...node.data, ...patch }, keys) } : node;
  });
}
