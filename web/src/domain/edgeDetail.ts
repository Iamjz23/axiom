import type { BoardEdge, BoardNode, ContextLabel, Family } from "./types";

/**
 * What the inspector says about one wire (UX-02 / W4a.5): its relation, both
 * ends, the contract it is held to, and the claims that stand behind it. It is
 * a pure read of the graph: a wire the board no longer has gives null.
 */

export type EdgeEnd = { id: string; title: string; family: Family };

export type EdgeEvidence = {
  id: string;
  title: string;
  quote: string | null;
  review: string;
  sourceTitle: string | null;
  /** The source version this claim is anchored to, when it has one (UX-04). */
  sourceId: string | null;
  sourceStart: number | null;
  sourceEnd: number | null;
};

/**
 * Which cases a wire carries. Only a volume wire carries any: an annotation, a
 * pool, a claim or an action chip records a relationship and routes nothing, so
 * it says so instead of offering a cohort that does not exist.
 */
export type EdgeCohort =
  | { kind: "arm"; arm: "standard" | "exception" }
  | { kind: "whole-route" }
  | { kind: "none"; reason: string };

export type EdgeDetail = {
  id: string;
  relation: BoardEdge["relation"];
  /** A short noun for the relation: "Volume", "Minutes", "Claim", "Targets", "Annotation: money". */
  relationLabel: string;
  source: EdgeEnd;
  target: EdgeEnd;
  /** The arm a split sends this wire down, when the source is a split. */
  arm: "standard" | "exception" | null;
  /** True for the one relation that carries a quantity into the arithmetic. */
  carriesVolume: boolean;
  /** True for a context wire: it records a relationship and never enters the arithmetic. */
  annotation: boolean;
  /** The annotation's own label, so the inspector can edit it without touching the route. */
  contextLabel: ContextLabel | null;
  contract: string;
  cohort: EdgeCohort;
  /** Claims attached to either end, or the claim itself when this is a claim wire. */
  evidence: EdgeEvidence[];
  summary: string;
};

function endOf(node: BoardNode): EdgeEnd {
  return { id: node.id, title: node.data.title || node.id, family: node.data.family };
}

function evidenceOf(node: BoardNode | undefined): EdgeEvidence | null {
  if (!node || node.data.family !== "evidence") return null;
  return {
    id: node.id,
    title: node.data.title,
    quote: node.data.quote?.trim() ? node.data.quote.trim() : null,
    review: node.data.review ?? "assumed",
    sourceTitle: node.data.sourceTitle?.trim() ? node.data.sourceTitle.trim() : null,
    sourceId: node.data.sourceId ?? null,
    sourceStart: node.data.sourceId ? node.data.sourceStart ?? 0 : null,
    sourceEnd: node.data.sourceId ? node.data.sourceEnd ?? 0 : null,
  };
}

function cohortOf(relation: BoardEdge["relation"], arm: "standard" | "exception" | null): EdgeCohort {
  switch (relation) {
    case "flows_to":
      return arm ? { kind: "arm", arm } : { kind: "whole-route" };
    case "context":
      return {
        kind: "none",
        reason:
          "An annotation records a relationship between two cards. It routes no cases, so it carries no cohort.",
      };
    case "uses_resource":
      return { kind: "none", reason: "A pool wire carries occupied minutes, not cases, so it has no cohort." };
    case "attaches_evidence":
      return { kind: "none", reason: "A claim wire carries no cases, so it has no cohort." };
    default:
      return { kind: "none", reason: "An action chip points at a card and carries no cases." };
  }
}

export function describeEdge(
  edgeId: string | null,
  nodes: BoardNode[],
  edges: BoardEdge[],
): EdgeDetail | null {
  const edge = edgeId ? edges.find((candidate) => candidate.id === edgeId) : undefined;
  if (!edge) return null;
  const sourceNode = nodes.find((candidate) => candidate.id === edge.source);
  const targetNode = nodes.find((candidate) => candidate.id === edge.target);
  // A wire whose end card is gone is a broken graph, not a process card:
  // describe nothing rather than inventing a title and family for it.
  if (!sourceNode || !targetNode) return null;
  const source = endOf(sourceNode);
  const target = endOf(targetNode);
  // An arm exists only when the source really is the split: a stale handle on
  // any other card must not claim "arm of the split" in its contract.
  const handleArm =
    edge.sourceHandle === "standard_out" ? "standard" : edge.sourceHandle === "exception_out" ? "exception" : null;
  const arm = sourceNode.data.family === "decision" ? handleArm : null;

  let relationLabel: string;
  let contract: string;
  switch (edge.relation) {
    case "flows_to":
      relationLabel = "Volume";
      contract = arm
        ? `Carries volume: every case on the ${arm} arm of the split goes on to “${target.title}”. This is the only wire that enters the arithmetic.`
        : "Carries volume: the quantity of cases or orders in the week. This is the only wire that enters the arithmetic.";
      break;
    case "uses_resource":
      relationLabel = "Minutes";
      contract = "Draws occupied minutes from a shared pool. It carries minutes, never volume.";
      break;
    case "attaches_evidence":
      relationLabel = "Claim";
      contract =
        sourceNode.data.family === "evidence"
          ? "Attaches a claim to the card it supports. It carries no quantity; the reviewer's decision on the claim can change while the arithmetic stays the same."
          : "Links toward a card from a card that is not a claim, so this wire carries no claim text. It carries no quantity.";
      break;
    case "targets":
      relationLabel = "Targets";
      contract = "Points an action chip at a card. It is a preview, never a saved change or a quantity.";
      break;
    default: {
      const kind = edge.contextLabel ?? "information";
      relationLabel = `Annotation: ${kind}`;
      contract = `Annotation: records that ${kind} moves between these two cards. It never enters the arithmetic.`;
    }
  }

  const found: EdgeEvidence[] = [];
  const add = (item: EdgeEvidence | null) => {
    if (item && !found.some((existing) => existing.id === item.id)) found.push(item);
  };
  if (edge.relation === "attaches_evidence") {
    add(evidenceOf(nodes.find((node) => node.id === edge.source)));
  } else {
    for (const other of edges) {
      if (other.relation !== "attaches_evidence") continue;
      if (other.target === edge.source || other.target === edge.target) {
        add(evidenceOf(nodes.find((node) => node.id === other.source)));
      }
    }
  }

  return {
    id: edge.id,
    relation: edge.relation,
    relationLabel,
    source,
    target,
    arm,
    carriesVolume: edge.relation === "flows_to",
    annotation: edge.relation === "context",
    contextLabel: edge.relation === "context" ? edge.contextLabel ?? "information" : null,
    contract,
    cohort: cohortOf(edge.relation, arm),
    evidence: found,
    summary: `${source.title} → ${target.title} (${relationLabel.toLowerCase()})`,
  };
}
