import { projectRouted } from "../routedProjection";
import type { GraphPayload } from "../snapshot";
import type { BoardEdge, BoardNode } from "../types";

/**
 * A scenario pack is a compact teaching case with its own commercial or
 * operational logic (handbook section 4). It is data, not code: the same
 * manifest instantiates the shelf case, the invoice-exception case and every
 * later playbook, so a new industry never needs a custom simulator.
 *
 * Admission is explicit. `validatePack` refuses a pack whose ids collide, whose
 * wires cannot exist, whose metric is malformed, whose change names a card that
 * is not there, or whose supporting claim is not an evidence card. A pack that
 * passes can still leave values unknown — that is the point.
 */

export type Metric =
  | { kind: "throughput"; unit: string; period: "week" }
  | { kind: "occupied_time"; pool: string; unit: "second"; commonOutput: number }
  | { kind: "contribution"; currency: "CAD" | "USD"; period: "week" };

export type PackSource = {
  /** Pack-local, stable across releases. */
  key: string;
  title: string;
  attribution: string;
  capturedAt: string;
  /** What the pack is allowed to claim from it. */
  allowedUse: "public" | "operator_permission" | "synthetic";
  url?: string;
  fixtureRef?: string;
  text: string;
};

export type CaseExample = {
  key: string;
  kind: "ordinary" | "exception" | "held-out";
  unit: string;
  outcome: string;
  note?: string;
};

import { isOperator, type OperatorId } from "../operators";

export type ProposedChange = {
  id: string;
  /** Pack-local card id. */
  nodeId: string;
  field: string;
  operation: "set";
  value: number | string | null;
  expectedType: "number" | "string" | "null";
  owner: string;
  /** One of the six typed operators; a proposal without one is a relabel. */
  operator: OperatorId;
  requiredConditions: string[];
  supportingClaimIds: string[];
  /** The case in which this change loses. */
  anticipatedFailure: string;
};

export type PackRef = {
  id: string;
  version: number;
  industry: string;
  decision: string;
  beneficiary: string;
  unit: string;
  releaseOwner: string;
  mainMetric: Metric;
  /** The case contract the workbench brief has to carry, not just the card text. */
  artifact: string;
  exception: string;
  rival: string;
  reversingObservation: string;
  /** What this case deliberately does not model (handbook 9 item 7). */
  limitations: string;
  /**
   * The condition that ends the intervention (handbook 7: "Stop the fast path
   * if ...", "Stop expansion when ..."). A pack without one has no way to say
   * when its own recommendation has failed.
   */
  stopCondition: string;
};

export type ScenarioPack = PackRef & {
  /** Project title when the pack is instantiated. */
  title: string;
  /** Prefix for every instantiated node and wire id. */
  idPrefix: string;
  paidWhen: string | null;
  /** The document that changes hands at release. */
  artifact: string;
  /** One recorded ordinary/exception outcome the case is built around. */
  exception: string;
  /** The most plausible competing explanation. */
  rival: string;
  /** The observation that would reverse the pack's usual recommendation. */
  reversingObservation: string;
  stopCondition: string;
  graph: GraphPayload;
  sources: PackSource[];
  examples: CaseExample[];
  alternatives: ProposedChange[];
};

export const PACK_LIMITS = {
  nodes: 60,
  edges: 120,
  sources: 8,
  examples: 12,
  alternatives: 8,
} as const;

const FLOW_SOURCE = new Set(["demand", "process", "decision"]);
const FLOW_TARGET = new Set(["process", "decision", "economics"]);
const RELATION_PORTS: Record<string, [string, string]> = {
  flows_to: ["volume_out", "volume_in"],
  uses_resource: ["resource_out", "resource_in"],
  attaches_evidence: ["evidence_out", "evidence_in"],
  targets: ["action_out", "action_in"],
};
const TARGETS_ALLOWED = new Set(["demand", "process", "constraint", "economics", "evidence"]);

export type PackValidation = { ok: boolean; errors: string[] };

function isText(value: unknown, min = 1, max = 400): value is string {
  return typeof value === "string" && value.trim().length >= min && value.length <= max;
}

export function metricProblem(metric: Metric | undefined): string | null {
  if (!metric) return "a pack needs one main metric";
  if (metric.kind === "throughput") {
    if (!isText(metric.unit, 1, 40)) return "a throughput metric needs a unit";
    if (metric.period !== "week") return "this release models a one-week period";
    return null;
  }
  if (metric.kind === "occupied_time") {
    if (!isText(metric.pool, 1, 64)) return "an occupied-time metric needs a pool";
    if (metric.unit !== "second") return "occupied time is recorded in seconds";
    if (!Number.isInteger(metric.commonOutput) || metric.commonOutput <= 0) {
      return "an occupied-time metric needs a common output";
    }
    return null;
  }
  if (metric.kind === "contribution") {
    if (metric.currency !== "CAD" && metric.currency !== "USD") {
      return "a contribution metric needs CAD or USD";
    }
    if (metric.period !== "week") return "this release models a one-week period";
    return null;
  }
  return "unknown metric kind";
}

export function validatePack(pack: ScenarioPack): PackValidation {
  const errors: string[] = [];
  const fail = (message: string) => errors.push(message);
  if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(pack.id ?? "")) fail("pack id must be a lowercase slug");
  if (!isText(pack.idPrefix, 2, 40) || !/^[a-z0-9][a-z0-9-]*$/.test(pack.idPrefix)) {
    fail("idPrefix must be a lowercase slug");
  }
  if (!Number.isInteger(pack.version) || pack.version < 1) fail("version must be a whole number above zero");
  for (const field of ["industry", "decision", "beneficiary", "unit", "releaseOwner"] as const) {
    if (!isText(pack[field], 3, 200)) fail(`${field} needs a sentence`);
  }
  for (const field of ["title", "artifact", "exception", "rival", "reversingObservation"] as const) {
    if (!isText(pack[field], 3, 300)) fail(`${field} needs a sentence`);
  }
  // Handbook 9 item 7: "explicit evidence limits". A case that does not say what
  // it leaves out is claiming more than it measured.
  // Handbook 7 gives every playbook a stop rule ("Stop the fast path if it
  // releases an unsupported combination", "Stop expansion when a consequential
  // false release occurs"). Admission refuses a pack that cannot say when its
  // own recommendation has failed.
  if (!isText(pack.stopCondition, 20, 400)) {
    fail("stopCondition must name the observation that stops the intervention");
  }
  if (!isText(pack.limitations, 20, 400)) {
    fail("limitations must name what this case does not model");
  }
  const metricIssue = metricProblem(pack.mainMetric);
  if (metricIssue) fail(metricIssue);

  const nodes = pack.graph?.nodes ?? [];
  const edges = pack.graph?.edges ?? [];
  const schemaVersion = pack.graph?.schema_version ?? 1;
  if (schemaVersion !== 1 && schemaVersion !== 2) {
    fail("the graph must use schema version 1 or 2");
  }
  if (schemaVersion === 2 && !nodes.some((node) => node.data.family === "decision")) {
    fail("a schema-2 pack needs a decision card");
  }
  if (nodes.length === 0) fail("a pack needs at least one card");
  if (nodes.length > PACK_LIMITS.nodes) fail("too many cards for one pack");
  if (edges.length > PACK_LIMITS.edges) fail("too many wires for one pack");

  const ids = new Set<string>();
  const families = new Map<string, string>();
  for (const node of nodes) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(node.id)) fail(`card id “${node.id}” is not addressable`);
    if (ids.has(node.id)) fail(`duplicate card id ${node.id}`);
    ids.add(node.id);
    families.set(node.id, String(node.data?.family ?? ""));
    if (
      !["demand", "process", "constraint", "decision", "economics", "evidence", "action"].includes(
        node.data?.family,
      )
    ) {
      fail(`card ${node.id} has no family`);
    }
  }
  const count = (family: string) => nodes.filter((node) => node.data.family === family).length;
  if (count("demand") !== 1) fail("a pack needs exactly one demand card");
  if (count("economics") !== 1) fail("a pack needs exactly one economics card");
  if (count("constraint") === 0) fail("a pack needs at least one capacity card");

  const flowOut = new Set<string>();
  const flowIn = new Set<string>();
  const edgeIds = new Set<string>();
  for (const edge of edges) {
    if (edgeIds.has(edge.id)) fail(`duplicate wire id ${edge.id}`);
    edgeIds.add(edge.id);
    const source = families.get(edge.source);
    const target = families.get(edge.target);
    if (!source || !target) {
      fail(`wire ${edge.id} names a card that is not in the pack`);
      continue;
    }
    if (edge.source === edge.target) fail(`wire ${edge.id} joins a card to itself`);
    if (edge.relation === "flows_to") {
      if (!FLOW_SOURCE.has(source) || !FLOW_TARGET.has(target)) {
        fail(`wire ${edge.id}: volume runs from a demand or process card to a process or economics card`);
      }
      if (schemaVersion === 1) {
        if (flowOut.has(edge.source)) fail(`card ${edge.source} has two volume-out wires`);
        if (flowIn.has(edge.target)) fail(`card ${edge.target} has two volume-in wires`);
        flowOut.add(edge.source);
        flowIn.add(edge.target);
      }
    } else if (edge.relation === "uses_resource") {
      if (source !== "constraint" || target !== "process") {
        fail(`wire ${edge.id}: a resource wire runs from a capacity card to a process`);
      }
    } else if (edge.relation === "attaches_evidence") {
      if (source !== "evidence") fail(`wire ${edge.id}: evidence attaches from an evidence card`);
    } else if (edge.relation === "targets") {
      if (source !== "action" || !TARGETS_ALLOWED.has(target)) {
        fail(`wire ${edge.id}: an action targets one card`);
      }
    } else {
      fail(`wire ${edge.id} uses an unknown relation`);
    }
    const ports = RELATION_PORTS[edge.relation];
    if (ports && !(schemaVersion === 2 && edge.relation === "flows_to")) {
      const [out, into] = ports;
      if ((edge.sourceHandle ?? out) !== out || (edge.targetHandle ?? into) !== into) {
        fail(`wire ${edge.id} uses the wrong ports for ${edge.relation}`);
      }
    }
  }
  // A routed pack compiles through the same compiler the editor uses.
  if (errors.length === 0 && schemaVersion === 2) {
    const compiled = projectRouted(nodes as BoardNode[], edges as BoardEdge[]);
    if (!compiled.spec) {
      const firstError = compiled.diagnostics.find((item) => item.severity === "error");
      fail(firstError?.message ?? "the routed graph does not compile");
    }
  }
  // One serial slice: every process card is reachable from demand and leads to economics.
  if (errors.length === 0 && schemaVersion === 1) {
    const demand = nodes.find((node) => node.data.family === "demand")!;
    const economics = nodes.find((node) => node.data.family === "economics")!;
    const next = new Map(edges.filter((edge) => edge.relation === "flows_to").map((edge) => [edge.source, edge.target]));
    let cursor: string | undefined = demand.id;
    const seen = new Set<string>();
    while (cursor !== undefined) {
      if (seen.has(cursor)) {
        fail("the volume route loops");
        break;
      }
      seen.add(cursor);
      cursor = next.get(cursor);
    }
    if (!seen.has(economics.id)) fail("the volume route does not reach the economics card");
    const processIds = nodes.filter((node) => node.data.family === "process").map((node) => node.id);
    for (const id of processIds) {
      if (!seen.has(id)) fail(`process ${id} is not on the executable route`);
    }
  }

  const seenSources = new Set<string>();
  for (const source of pack.sources ?? []) {
    if (!isText(source.key, 1, 40) || !/^[A-Za-z0-9_-]+$/.test(source.key)) {
      fail("a source key must be a short token");
    }
    if (seenSources.has(source.key)) fail(`duplicate source key ${source.key}`);
    seenSources.add(source.key);
    if (!isText(source.attribution, 3, 300)) fail(`source ${source.key} needs an attribution`);
    if (!isText(source.capturedAt, 4, 40)) fail(`source ${source.key} needs a capture date`);
    if (!["public", "operator_permission", "synthetic"].includes(source.allowedUse)) {
      fail(`source ${source.key} has an unknown allowed use`);
    }
    if (!isText(source.text, 8, 20_000)) fail(`source ${source.key} needs its text`);
  }
  if ((pack.sources?.length ?? 0) > PACK_LIMITS.sources) fail("too many sources for one pack");

  const seenExamples = new Set<string>();
  for (const example of pack.examples ?? []) {
    if (seenExamples.has(example.key)) fail(`duplicate case key ${example.key}`);
    seenExamples.add(example.key);
    if (!["ordinary", "exception", "held-out"].includes(example.kind)) {
      fail(`case ${example.key} has an unknown kind`);
    }
    if (!isText(example.unit, 1, 80)) fail(`case ${example.key} needs its unit`);
    if (!isText(example.outcome, 3, 200)) fail(`case ${example.key} needs an observed outcome`);
  }
  if ((pack.examples?.length ?? 0) > PACK_LIMITS.examples) fail("too many cases for one pack");
  // Item 7's done-when: "an ordinary case, a hold, a rival and a losing
  // redesign". Admission checks for them instead of trusting an empty list.
  const kinds = new Set((pack.examples ?? []).map((example) => example.kind));
  if (!kinds.has("ordinary")) fail("a pack needs an ordinary case");
  if (!kinds.has("exception")) fail("a pack needs an exception or hold case");
  if ((pack.alternatives?.length ?? 0) === 0) fail("a pack needs at least one losing redesign");

  const evidenceIds = new Set(
    nodes.filter((node) => node.data.family === "evidence").map((node) => node.id),
  );
  const seenChanges = new Set<string>();
  for (const change of pack.alternatives ?? []) {
    if (seenChanges.has(change.id)) fail(`duplicate change id ${change.id}`);
    seenChanges.add(change.id);
    if (!families.has(change.nodeId)) fail(`change ${change.id} names a card that is not there`);
    if (!isText(change.field, 1, 60)) fail(`change ${change.id} needs a field`);
    if (change.operation !== "set") fail(`change ${change.id} uses an unknown operation`);
    if (!["number", "string", "null"].includes(change.expectedType)) {
      fail(`change ${change.id} has an unknown type`);
    }
    if (!isText(change.owner, 2, 120)) fail(`change ${change.id} needs an owner`);
    // Section 6.4: "Begin with a small set of typed change operators." A change
    // that names none is a shorter label rather than an operational edit.
    if (!isOperator(change.operator)) {
      fail(`change ${change.id} must name one of the six typed operators`);
    }
    if (!isText(change.anticipatedFailure, 3, 300)) {
      fail(`change ${change.id} needs the case in which it loses`);
    }
    for (const claim of change.supportingClaimIds ?? []) {
      if (!evidenceIds.has(claim)) fail(`change ${change.id} cites ${claim}, which is not an evidence card`);
    }
  }
  if ((pack.alternatives?.length ?? 0) > PACK_LIMITS.alternatives) {
    fail("too many proposed changes for one pack");
  }
  return { ok: errors.length === 0, errors };
}

export function packRef(pack: ScenarioPack): PackRef {
  return {
    id: pack.id,
    version: pack.version,
    industry: pack.industry,
    decision: pack.decision,
    beneficiary: pack.beneficiary,
    unit: pack.unit,
    releaseOwner: pack.releaseOwner,
    mainMetric: pack.mainMetric,
    artifact: pack.artifact,
    exception: pack.exception,
    rival: pack.rival,
    reversingObservation: pack.reversingObservation,
    limitations: pack.limitations,
    stopCondition: pack.stopCondition,
  };
}
