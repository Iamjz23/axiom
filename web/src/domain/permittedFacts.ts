import type { FieldLog, SourceSummary } from "../api/client";
import type { BoardNode } from "./types";
import { QUANTITY_DIMENSION, isQuantity, type Quantity } from "./units";

/**
 * One permission decision, taken before any outward artifact is built.
 *
 * The rule (handbook 2, P1): a number derived from a restricted record may not
 * leave the machine, and until the lineage of a field is complete every field
 * that could depend on that record is withheld. The old behaviour withheld the
 * *headline* and then printed the requested quantity, the fee, the assumed
 * benefit, the measured result and the actual cash beside it.
 *
 * Two axes, deliberately separate:
 *  - restricted: any private source or private observation exists for the
 *    blueprint. Everything quantitative and every unattributed claim goes.
 *  - lineage: a specific field names the observation that produced it. When
 *    that record is private or no longer exists, the field and every cumulative
 *    result that contains it are withheld even if nothing private remains.
 */

export type FactId =
  | "requested_units"
  | "served"
  | "contribution"
  | "minutes"
  | "price"
  | "capacity"
  | "rate"
  | "fee"
  | "money_summary"
  | "claims"
  | "selection"
  | "assumptions"
  | "bottlenecks";

/** Every fact id, in one place, so an envelope's permitted list can be inverted. */
export const FACT_IDS: readonly FactId[] = [
  "requested_units",
  "served",
  "contribution",
  "minutes",
  "price",
  "capacity",
  "rate",
  "fee",
  "money_summary",
  "claims",
  "selection",
  "assumptions",
  "bottlenecks",
];

export type ClaimScope = "shareable" | "private" | "unattributed";

export type PermissionInput = {
  sources?: Array<Pick<SourceSummary, "id" | "share_scope">>;
  logs?: Array<Pick<FieldLog, "id" | "share_scope" | "node_id" | "input_key">>;
  /** Blueprint-level count, so a private observation on another branch still counts. */
  privateLogs?: number;
  /** Source count when the caller only has the number, not the rows. */
  privateSources?: number;
  /**
   * Dependent facts the server's claim_dependencies graph blocks (handbook 4
   * line 185 and 5 line 214: traverse the graph; an unknown parent blocks
   * outward release). Keys are `<child_kind>:<child_id>`.
   */
  blocked?: string[];
};

export type FieldLineage = {
  nodeId: string;
  title: string;
  field: Quantity;
  claimId: string;
  scope: "shareable" | "private" | "missing";
};

export type Permissions = {
  restricted: boolean;
  privateSources: number;
  privateLogs: number;
  withheld: Set<FactId>;
  lineage: FieldLineage[];
  claimScope: (node: BoardNode) => ClaimScope;
  /**
   * Whether this claim card may be named in an outward artifact. Narrower than
   * `claimScope`: a claim whose own dependency chain is blocked is withheld even
   * when its source is shareable (M1.4 / PROOF-2).
   */
  claimVisible: (node: BoardNode) => boolean;
  reasons: string[];
};

const CUMULATIVE: FactId[] = ["served", "contribution", "minutes", "fee", "money_summary"];

// Claims are decided per source below, so they are not in the blanket set.
const EVERYTHING: FactId[] = [
  "requested_units",
  "served",
  "contribution",
  "minutes",
  "price",
  "capacity",
  "rate",
  "fee",
  "money_summary",
  "selection",
  "assumptions",
  "bottlenecks",
];

/** Which outward fact a stored input feeds. */
export const FIELD_FACT: Partial<Record<Quantity, FactId>> = {
  requestedUnits: "requested_units",
  unitPriceCents: "price",
  fixedWeeklyCents: "money_summary",
  availableSeconds: "capacity",
  activeSeconds: "minutes",
  setupSeconds: "minutes",
};

export function permissionsFor(nodes: BoardNode[], input: PermissionInput = {}): Permissions {
  const sources = input.sources ?? [];
  const logs = input.logs ?? [];
  const privateSources =
    (input.privateSources ?? 0) + sources.filter((source) => source.share_scope === "private").length;
  const privateLogs =
    (input.privateLogs ?? 0) + logs.filter((log) => log.share_scope === "private").length;
  const restricted = privateSources > 0 || privateLogs > 0;
  const byId = new Map(logs.map((log) => [log.id, log]));
  const sourceById = new Map(sources.map((source) => [source.id, source]));

  const withheld = new Set<FactId>();
  const reasons: string[] = [];
  const lineage: FieldLineage[] = [];

  for (const node of nodes) {
    for (const [field, meta] of Object.entries(node.data.fieldMeta ?? {})) {
      if (!isQuantity(field) || !meta?.claimId) continue;
      const record = byId.get(meta.claimId);
      const scope = record ? record.share_scope === "shareable" ? "shareable" : "private" : "missing";
      lineage.push({
        nodeId: node.id,
        title: node.data.title,
        field,
        claimId: meta.claimId,
        scope,
      });
      if (scope === "shareable") continue;
      const fact = FIELD_FACT[field];
      if (fact) withheld.add(fact);
      for (const cumulative of CUMULATIVE) withheld.add(cumulative);
      reasons.push(
        scope === "private"
          ? `${node.data.title} · ${field} comes from a private observation (${meta.claimId}).`
          : `${node.data.title} · ${field} names observation ${meta.claimId}, which is no longer on this branch; its lineage is unknown.`,
      );
    }
  }

  // A dependency the server reports as blocked is withheld whether or not the
  // branch looks restricted locally: the record lives in the database, and a
  // private or unknown parent it names is a decision this client cannot see.
  const blocked = input.blocked ?? [];
  if (blocked.length > 0) {
    for (const fact of EVERYTHING) withheld.add(fact);
    reasons.push(
      `${blocked.length} dependent fact(s) are blocked by a private or unknown parent: ` +
        `${blocked.slice(0, 3).join("; ")}${blocked.length > 3 ? "…" : ""}.`,
    );
  }

  if (restricted) {
    for (const fact of EVERYTHING) withheld.add(fact);
    reasons.unshift(
      `${privateSources} private source(s) and ${privateLogs} private observation(s) exist for this blueprint.`,
    );
  } else if (lineage.length === 0 && (privateSources > 0 || privateLogs > 0)) {
    // Handbook 2 (P1): "Until lineage is complete, withhold every potentially
    // dependent field when restricted evidence exists." A branch can reach this
    // point with no field metadata at all — imported or typed numbers, or a
    // claim whose source row has gone — and the loop above withheld nothing, so
    // every modeled fact was published. Fail closed and say what would unblock
    // the page: attach the fields to their records.
    const anyClaim = nodes.some((node) => node.data.family === "evidence");
    if (anyClaim) {
      for (const fact of EVERYTHING) withheld.add(fact);
      reasons.push(
        "No stored input names the record that produced it, so lineage is incomplete: every " +
          "modeled value is withheld until each field is attached to its observation.",
      );
    }
  }

  const claimScope = (node: BoardNode): ClaimScope => {
    if (node.data.family !== "evidence") return "unattributed";
    const sourceId = node.data.sourceId;
    if (!sourceId) return "unattributed";
    const source = sourceById.get(sourceId);
    if (!source) return "unattributed";
    return source.share_scope === "shareable" ? "shareable" : "private";
  };

  // A claim whose own source is shareable is not dependent on the private
  // record elsewhere, so it stays. A claim with no attributable source cannot
  // be proved independent and goes with everything else.
  if (restricted) {
    const evidenceNodes = nodes.filter((node) => node.data.family === "evidence");
    const anyShareable = evidenceNodes.some((node) => claimScope(node) === "shareable");
    if (evidenceNodes.length > 0 && !anyShareable) withheld.add("claims");
  }

  const blockedSet = new Set(blocked);
  const claimBlocked = (node: BoardNode) =>
    ["field", "calculation", "document", "selection"].some((kind) =>
      blockedSet.has(`${kind}:${node.id}`),
    );
  const claimVisible = (node: BoardNode) =>
    !claimBlocked(node) && (!restricted || claimScope(node) === "shareable");

  return {
    restricted,
    privateSources,
    privateLogs,
    withheld,
    lineage,
    claimScope,
    claimVisible,
    reasons,
  };
}

export function mayShow(permissions: Permissions, fact: FactId): boolean {
  return !permissions.withheld.has(fact);
}

export function withheldFacts(permissions: Permissions): FactId[] {
  return [...permissions.withheld];
}

/** True when any modeled quantity is masked, so an artifact can say so once. */
export function numbersWithheld(permissions: Permissions): boolean {
  return (
    permissions.withheld.has("served") ||
    permissions.withheld.has("contribution") ||
    permissions.withheld.has("minutes") ||
    permissions.withheld.has("price") ||
    permissions.withheld.has("capacity") ||
    permissions.withheld.has("rate") ||
    permissions.withheld.has("requested_units")
  );
}

export function quantityFields(): Quantity[] {
  return Object.keys(QUANTITY_DIMENSION) as Quantity[];
}
