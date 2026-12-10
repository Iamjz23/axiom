import { branchCurrency, formatMinutes, formatMoney } from "./format";
import type { Projection } from "./project";
import type { RoutedSummary } from "./routedSummary";
import type { BoardEdge, BoardNode, Layer } from "./types";

/**
 * W5b: the three readings of one board. The layer changes what a wire says and
 * which controls it offers; it changes no node, no wire and no digest.
 */

export type RouteArm = "standard" | "exception";

export type RoutedArmCount = {
  edgeId: string;
  arm: RouteArm;
  count: number | null;
  /** The split that owns the wire. */
  splitId: string;
};

export const MODEL_BOUNDARY =
  "Model boundary: weekly capacity is occupied minutes per week, not elapsed calendar time. A week that fits says the work fits inside the pool; it is not a promise about turnaround.";

/** The routed count on each split arm, from the same summary the strip states. */
export function routedArmCounts(
  nodes: BoardNode[],
  edges: BoardEdge[],
  summary: RoutedSummary | null,
): RoutedArmCount[] {
  const counts: RoutedArmCount[] = [];
  for (const split of nodes.filter((node) => node.data.family === "decision")) {
    for (const edge of edges) {
      if (edge.relation !== "flows_to" || edge.source !== split.id) continue;
      const arm =
        edge.sourceHandle === "standard_out"
          ? "standard"
          : edge.sourceHandle === "exception_out"
            ? "exception"
            : null;
      if (!arm) continue;
      const recorded =
        arm === "standard" ? split.data.standardCases : split.data.exceptionCases;
      const routed = summary
        ? arm === "standard"
          ? summary.standard
          : summary.exception
        : null;
      counts.push({
        edgeId: edge.id,
        arm,
        count: routed ?? (typeof recorded === "number" ? recorded : null),
        splitId: split.id,
      });
    }
  }
  return counts;
}

export function routedCountFor(
  edge: BoardEdge,
  nodes: BoardNode[],
  summary: RoutedSummary | null,
): RoutedArmCount | null {
  return (
    routedArmCounts(nodes, [edge], summary).find((count) => count.edgeId === edge.id) ?? null
  );
}

function evidenceFor(nodeId: string, nodes: BoardNode[], edges: BoardEdge[]): BoardNode[] {
  return edges
    .filter((edge) => edge.relation === "attaches_evidence" && edge.target === nodeId)
    .map((edge) => nodes.find((node) => node.id === edge.source))
    .filter((node): node is BoardNode => Boolean(node) && node?.data.family === "evidence");
}

const AUTHORITY_TERMS = /\b(authority|authori[sz]ed|may release|permitted to release|delegat\w*)\b/i;

/**
 * A claim may stand as the authority only when it is attached to an endpoint of
 * the wire and its own subject or direction names authority. An unrelated claim
 * on the branch is not evidence about this decision, however close it sits.
 */
function concernsAuthority(claim: BoardNode): boolean {
  return [claim.data.subject, claim.data.direction].some(
    (text) => typeof text === "string" && AUTHORITY_TERMS.test(text),
  );
}

export type DecisionReading = {
  authority: string;
  observed: string;
  missing: string;
  /** The one fact that would reverse this reading, stated in the layer. */
  reversal: string;
  /** One line short enough for the board. */
  line: string;
};

/**
 * What the Decision layer states about one wire: who can decide, when a decision
 * was observed, and which approval is missing. It reads gates, attached claims
 * and the exception register; it does not invent a reviewer or a date.
 */
export function decisionReading(
  edge: BoardEdge,
  nodes: BoardNode[],
  edges: BoardEdge[],
): DecisionReading {
  const source = nodes.find((node) => node.id === edge.source);
  const target = nodes.find((node) => node.id === edge.target);
  const endpoints = [source, target].filter((node): node is BoardNode => Boolean(node));
  const gates = endpoints.flatMap((node) =>
    (node.data.gates ?? []).map((gate) => ({ node, gate })),
  );
  // Only a claim attached to one of this wire's own endpoints and concerning
  // authority can stand as its authority. There is no branch-wide fallback: a
  // claim attached somewhere else is not evidence about this wire.
  const claimPool = endpoints
    .flatMap((node) => evidenceFor(node.id, nodes, edges))
    .filter(concernsAuthority);
  const namedGate = gates.find(({ gate }) => gate.reviewer?.trim());
  const authority = namedGate
    ? `${namedGate.gate.reviewer} (${namedGate.gate.id})`
    : claimPool[0]
      ? `“${claimPool[0].data.title}” (${claimPool[0].data.review ?? "assumed"})`
      : "No authority source is recorded.";

  const failing = gates.filter(({ gate }) => gate.state !== "pass");
  const missing = failing.length
    ? failing
        .map(
          ({ node, gate }) =>
            `${gate.id} ${gate.state === "fail" ? "refused" : "unknown"} on “${node.data.title}”`,
        )
        .join(" · ")
    : claimPool.some((claim) => claim.data.review === "assumed" || claim.data.review === "unresolved")
      ? `Approval not recorded: “${claimPool[0].data.title}” is ${claimPool[0].data.review}.`
      : "No missing approval is recorded.";

  const arm =
    source?.data.family === "decision" && edge.sourceHandle === "standard_out"
      ? "standard"
      : source?.data.family === "decision" && edge.sourceHandle === "exception_out"
        ? "exception"
        : null;
  const economics = nodes.find((node) => node.data.family === "economics");
  const rows = economics?.data.exceptionRegister ?? [];
  const reviewers = gates.map(({ gate }) => gate.reviewer).filter(Boolean);
  const actors = endpoints.map((node) => node.data.actor).filter(Boolean);
  const matching = arm
    ? rows.filter((row) => row.path === arm)
    : rows.filter(
        (row) =>
          reviewers.some((reviewer) => reviewer && row.verifier.includes(reviewer)) ||
          actors.some((actor) => actor && row.verifier.includes(actor)),
      );
  const dated = matching
    .map((row) => row.decidedAt)
    .filter((date) => Boolean(date))
    .sort()
    .at(-1);
  const observed = dated ? `${dated} (register)` : "not recorded";
  // "What would reverse this?" is part of the Decision reading, not a separate
  // report: an undecided gate, an assumed claim, or a different arm count each
  // names the smallest fact that would change the decision.
  const assumed = claimPool.find(
    (claim) => claim.data.review === "assumed" || claim.data.review === "unresolved",
  );
  const reversal = failing.length
    ? `Decide ${failing[0].gate.id} (or record a refusal) to reverse the hold.`
    : assumed
      ? `A reviewed source that contradicts “${assumed.data.title}” would reverse this.`
      : arm
        ? "Moving one case across the split arm, or one more minute in the binding pool, would reverse the count."
        : "A different authority, gate value or case classification would reverse this.";

  return {
    authority,
    observed,
    missing,
    reversal,
    line: `authority: ${authority} · observed: ${observed} · ${missing} · reverse: ${reversal}`,
  };
}

export type MoneyChain = {
  payer: string;
  offer: string;
  invoice: string;
  receipt: string;
  projected: string;
  observedCash: string;
  note: string;
};

/**
 * W5b: payer → offer → invoice → receipt. A projection is not cash; the two
 * measures have their own fields so a reader can never mistake one for the other.
 */
export function moneyChain(
  nodes: BoardNode[],
  summary: RoutedSummary | null,
  projection: Projection | null,
): MoneyChain {
  const demand = nodes.find((node) => node.data.family === "demand");
  const economics = nodes.find((node) => node.data.family === "economics");
  const offer = demand?.data.pilotOffer;
  const currency = branchCurrency(nodes);
  const completed =
    summary?.completed ??
    projection?.result?.feasible?.units ??
    projection?.result?.requested.units ??
    null;
  const price = demand?.data.unitPriceCents;
  const payer = offer?.payer?.trim() || offer?.buyer?.trim() || demand?.data.actor || "not named";
  const offerText = offer
    ? offer.feeCents !== null && offer.feeCents !== undefined
      ? `${offer.shape ?? "pilot"} · ${formatMoney(offer.feeCents, currency)}${offer.deliverable ? ` · ${offer.deliverable}` : ""}`
      : offer.deliverable || `${offer.shape ?? "offer"} · fee not stated`
    : "No offer is recorded on this branch.";
  const invoice =
    typeof price === "number" && completed !== null
      ? `${formatMoney(price * completed, currency)} projected invoice at ${completed} ${completed === 1 ? "case" : "cases"}`
      : "Not modeled: no price × completed quantity is recorded.";
  const actualCash =
    typeof economics?.data.actualCashCents === "number" ? economics.data.actualCashCents : null;
  const measured =
    typeof economics?.data.measuredResultCents === "number"
      ? economics.data.measuredResultCents
      : null;
  const receipt =
    actualCash !== null
      ? `${formatMoney(actualCash, currency)} received`
      : measured !== null
        ? `not recorded; ${formatMoney(measured, currency)} is a measured result, not cash received`
        : "No cash receipt is recorded.";
  const projected =
    summary?.contributionText ??
    (typeof projection?.result?.feasible?.profitCents === "number"
      ? formatMoney(projection.result.feasible.profitCents, currency)
      : "unknown");
  return {
    payer,
    offer: offerText,
    invoice,
    receipt,
    projected,
    observedCash: actualCash !== null ? formatMoney(actualCash, currency) : "not recorded",
    note: "Projected contribution is modelled from this route; observed cash is a receipt. They are separate measures and are never substituted for one another.",
  };
}

/** The contract the EdgeInspector states for the active layer. */
export function layerContract(
  layer: Layer,
  edge: BoardEdge,
  nodes: BoardNode[],
  edges: BoardEdge[],
  context: { summary?: RoutedSummary | null; projection?: Projection | null } = {},
): string {
  const annotation = edge.relation === "context" ? edge.contextLabel ?? "information" : null;
  if (annotation) {
    return `Annotation: ${annotation} moves between these cards. It carries no quantity and never enters the arithmetic; the layer changes its label, not its meaning.`;
  }
  if (layer === "decision") {
    const reading = decisionReading(edge, nodes, edges);
    return `Decision layer: authority ${reading.authority}; observed decision ${reading.observed}; ${reading.missing}`;
  }
  if (layer === "money") {
    const chain = moneyChain(nodes, context.summary ?? null, context.projection ?? null);
    return `Money layer: payer ${chain.payer}; projected contribution ${chain.projected}; observed cash ${chain.observedCash}. This wire is neither an invoice nor a receipt.`;
  }
  const count = routedCountFor(edge, nodes, context.summary ?? null);
  const demand = nodes.find((node) => node.data.family === "demand");
  const target = nodes.find((node) => node.id === edge.target);
  const source = nodes.find((node) => node.id === edge.source);
  const process = [target, source].find((node) => node?.data.family === "process");
  // Mirror the projector: the last resource wire wins, and a pool's own id is
  // its resource id when the card carries no explicit field.
  const usesResources = process
    ? edges.filter((edge) => {
        if (edge.relation !== "uses_resource" || edge.target !== process.id) return false;
        const source = nodes.find((node) => node.id === edge.source);
        return source?.data.family === "constraint";
      })
    : [];
  const wired = usesResources.at(-1);
  const wiredNode = wired ? nodes.find((node) => node.id === wired.source) : undefined;
  const poolKey =
    wiredNode && wiredNode.data.family === "constraint"
      ? wiredNode.data.resourceId ?? wiredNode.id
      : process?.data.resourceId;
  const pool = poolKey
    ? nodes.find(
        (node) =>
          node.data.family === "constraint" && (node.data.resourceId ?? node.id) === poolKey,
      ) ?? null
    : null;
  const register = nodes.find((node) => node.data.family === "economics")?.data
    .exceptionRegister ?? [];
  const ordinary = register.find((row) => row.outcome === "released");
  const held = register.find((row) => row.outcome === "held" || row.outcome === "escalated");
  const summary = context.summary ?? null;
  const denominator = summary
    ? `${summary.completed} released, ${summary.held} held, ${summary.deferred} deferred, ${summary.rejected} rejected`
    : "not measured on this board (no routed summary)";
  const unit = demand?.data.unitLabel || "case";
  const cohort = demand?.data.cohort || "cohort not recorded";
  const period = demand?.data.period || "period not recorded";
  const artifact = process
    ? `${process.data.artifactIn || "no input artifact"} → ${process.data.artifactOut || "no output artifact"}`
    : "no process card on this wire";
  const poolText = pool
    ? `${pool.data.title}${typeof pool.data.availableSeconds === "number" ? ` (${formatMinutes(pool.data.availableSeconds * 10_000)} available)` : " (capacity unknown)"}`
    : "pool not recorded";
  return `Work layer: unit ${unit}; eligible cohort ${cohort}; period ${period}; ${artifact}; pool ${poolText}; denominator ${denominator}; ordinary case ${ordinary?.caseKey ?? "not named"}; held case ${held?.caseKey ?? "not named"}${count ? `; ${count.count ?? "unknown"} ${count.count === 1 ? "case" : "cases"} on the ${count.arm} arm` : "; no routed arm count on this wire"}. Weekly capacity is occupied time, not elapsed days.`;
}
