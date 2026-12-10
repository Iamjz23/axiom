import { applyPreview, previewMechanism, type MechanismPreview } from "./mechanisms";
import type { Projection } from "./project";
import { projectGraph } from "./project";
import type { BoardEdge, BoardNode, GateState } from "./types";

/**
 * Competing designs (handbook M4.2).
 *
 * Three designs are produced for the same case: current practice, a low-tech
 * process change and an AI-assisted version that pays for review, failures and
 * handoff. Each names its claimant, beneficiary and the party absorbing added
 * work. Every input carries provenance; an ownership change is rejected unless
 * the evidence on the branch actually grants that authority.
 *
 * The comparison is allowed to keep current practice: a design that serves no
 * more and costs more work does not win by being newer.
 */
export type DesignKind = "current_practice" | "low_tech" | "ai_assisted";

export type DesignResult = {
  units: number | null;
  status: "pass" | "blocked" | "unknown";
  contributionCents: number | null;
  minutes: number | null;
};

export type Design = {
  kind: DesignKind;
  title: string;
  thesis: string;
  claimant: string;
  beneficiary: string;
  burdenParty: string;
  burden: string;
  provenance: Array<{ claimId: string | null; title: string; detail: string }>;
  authorityChanges: Array<{
    nodeId: string;
    field: string;
    from: string;
    to: string;
    permitted: boolean;
    reason: string;
  }>;
  preview: MechanismPreview | null;
  result: DesignResult | null;
  rejected: string | null;
  /**
   * Every ratio this design rests on, kept with its source. A mechanism design
   * carries its preview's labelled assumptions; current practice carries the
   * statement that it applies none.
   */
  assumptions: string[];
};

export type DesignOptions = {
  /**
   * Gates the comparison decides as a stated what-if. Without this every gate the
   * branch has not decided keeps its design's release unknown, which is the
   * default: a comparison cannot quietly assume its own condition passed.
   */
  gateStates?: Record<string, GateState>;
};

export type DesignSet = {
  requestedUnits: number;
  designs: Design[];
  winner: DesignKind;
  statement: string;
  provenanceComplete: boolean;
  /** The gate ids this run decided as a what-if, named in the statement. */
  decidedGates: string[];
};

function minutes(ticks: unknown): number | null {
  const value = typeof ticks === "number" ? ticks : typeof ticks === "string" ? Number(ticks) : NaN;
  return Number.isFinite(value) ? Math.round((value / 10_000 / 60) * 10) / 10 : null;
}

/**
 * Every occupied pool, not only the first: a design that moves work from the
 * clerk to the reviewer, or adds a machine pool and a handoff, must pay for it
 * in the comparison. A pool whose load is unknown makes the total unknown.
 */
function totalMinutes(pools: ReadonlyArray<{ usedTicks?: unknown }> | undefined): number | null {
  if (!pools || pools.length === 0) return 0;
  let total = 0;
  for (const pool of pools) {
    const ticks = pool.usedTicks;
    if (ticks === null || ticks === undefined) return null;
    const value = typeof ticks === "number" ? ticks : Number(ticks);
    if (!Number.isFinite(value)) return null;
    total += value;
  }
  return minutes(total);
}

function resultOf(projection: Projection): DesignResult | null {
  if (!projection.result) return null;
  const feasible = projection.result.feasible;
  return {
    units: feasible?.units ?? null,
    status: projection.result.requested.status,
    contributionCents:
      feasible?.profitCents === null || feasible?.profitCents === undefined
        ? null
        : Number(feasible.profitCents),
    minutes: totalMinutes(feasible?.pools),
  };
}

function evidenceClaims(nodes: BoardNode[]) {
  return nodes.filter((node) => node.data.family === "evidence" && node.data.review !== "contradicted");
}

const RELEASE_TERMS = /\breleas\w*/i;
const AUTHORITY_TERMS = /\b(authority|authori[sz]ed|may release|permitted to release|delegat\w*)\b/i;

/**
 * Does any claim on the branch grant this role the authority to release? The
 * role, the release and an authority phrase must all appear: a substring such as
 * "authority" anywhere on the branch cannot move the release.
 */
function grantsAuthority(nodes: BoardNode[], role: string): boolean {
  const needle = role.trim().toLowerCase();
  if (!needle) return false;
  return evidenceClaims(nodes).some((claim) => {
    const text = [claim.data.quote, claim.data.subject, claim.data.direction, claim.data.detail]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return text.includes(needle) && RELEASE_TERMS.test(text) && AUTHORITY_TERMS.test(text);
  });
}

function baselineDesign(nodes: BoardNode[], edges: BoardEdge[], requested: number): Design {
  const demand = nodes.find((node) => node.data.family === "demand");
  const first = nodes.find((node) => node.data.family === "process");
  return {
    kind: "current_practice",
    title: "Current practice",
    thesis: "Keep the route as recorded: no new step, no new gate, no new burden.",
    claimant: demand?.data.decisionOwner ?? "the decision owner",
    beneficiary: demand?.data.actor ?? "the requester",
    burdenParty: first?.data.actor ?? "the operating role",
    burden: "No work is added; the existing team absorbs the same load.",
    provenance: [{ claimId: null, title: "Branch inputs", detail: "Times, pools and gates as recorded on this branch." }],
    authorityChanges: [],
    preview: null,
    result: resultOf(projectGraph(nodes, edges, requested)),
    rejected: null,
    assumptions: [
      "No ratio is assumed: current practice uses this branch's recorded times, pools and gates.",
      "The recorded route is the baseline, not a measured best case.",
    ],
  };
}

/** Apply the caller's stated gate what-ifs to a projected graph. */
function decideGates(
  nodes: BoardNode[],
  gateStates: Record<string, GateState> | undefined,
): BoardNode[] {
  if (!gateStates) return nodes;
  return nodes.map((node) => {
    if (!node.data.gates || node.data.gates.length === 0) return node;
    let changed = false;
    const gates = node.data.gates.map((gate) => {
      const state = gateStates[gate.id];
      if (!state || state === gate.state) return gate;
      changed = true;
      return { ...gate, state };
    });
    return changed ? { ...node, data: { ...node.data, gates } } : node;
  });
}

function mechanismDesign(
  kind: "low_tech" | "ai_assisted",
  preview: MechanismPreview | null,
  nodes: BoardNode[],
  edges: BoardEdge[],
  requested: number,
  authority: { nodeId: string; from: string; to: string } | null,
  gateStates?: Record<string, GateState>,
): Design {
  const base = preview
    ? {
        kind,
        title: kind === "low_tech" ? "Low-tech process change" : "AI-assisted, with review",
        thesis: preview.thesis,
        claimant: preview.claimant,
        beneficiary: preview.beneficiary,
        burdenParty: preview.burdenOwner || "the operating role",
        burden: preview.addedBurden,
        provenance: preview.sources.map((title) => ({
          claimId: title,
          title,
          detail: "Cited by the mechanism preview.",
        })),
        preview,
        assumptions: preview.assumptions,
      }
    : {
        kind,
        title: kind === "low_tech" ? "Low-tech process change" : "AI-assisted, with review",
        thesis: "This design does not apply to this route.",
        claimant: "the decision owner",
        beneficiary: "the requester",
        burdenParty: "the operating role",
        burden: "None; the design is refused.",
        provenance: [],
        preview: null,
        assumptions: [],
      };
  const authorityChanges =
    authority && preview
      ? [
          {
            nodeId: authority.nodeId,
            field: "owner",
            from: authority.from,
            to: authority.to,
            permitted: grantsAuthority(nodes, authority.to),
            reason: grantsAuthority(nodes, authority.to)
              ? "The evidence names this role with release authority."
              : "No evidence on this branch grants " + authority.to + " release authority.",
          },
        ]
      : [];
  // The route's own refusal comes first: a mechanism that cannot apply is not a
  // question about authority.
  const blocked = preview && !preview.applicability.ok
    ? { reason: preview.applicability.reasons.join(" ") }
    : authorityChanges.find((change) => !change.permitted) ?? null;
  if (blocked) {
    return {
      ...base,
      authorityChanges,
      result: null,
      rejected: "reason" in blocked ? blocked.reason : "the design is not applicable",
    };
  }
  if (!preview) {
    return { ...base, authorityChanges, result: null, rejected: "The mechanism preview is unavailable." };
  }
  const applied = applyPreview(nodes, edges, preview);
  return {
    ...base,
    authorityChanges,
    result: resultOf(
      projectGraph(decideGates(applied.nodes, gateStates), applied.edges, requested),
    ),
    rejected: null,
  };
}

export function buildDesignSet(
  nodes: BoardNode[],
  edges: BoardEdge[],
  requested: number,
  options: DesignOptions = {},
): DesignSet {
  const first = nodes.find((node) => node.data.family === "process");
  const last = [...nodes].reverse().find((node) => node.data.family === "process");
  const prefill = previewMechanism(nodes, edges, "prefill_inputs");
  const assisted = previewMechanism(nodes, edges, "assist_review");
  // The low-tech design moves release to the first role; the branch's own
  // evidence decides whether that authority exists.
  const authority =
    first && last
      ? { nodeId: last.id, from: String(last.data.owner ?? last.data.actor ?? "the reviewer"), to: String(first.data.actor ?? "the first role") }
      : null;
  const designs: Design[] = [
    baselineDesign(nodes, edges, requested),
    mechanismDesign("low_tech", prefill, nodes, edges, requested, authority, options.gateStates),
    mechanismDesign("ai_assisted", assisted, nodes, edges, requested, null, options.gateStates),
  ];

  const comparable = designs.filter((design) => !design.rejected && design.result?.units !== null);
  const rank = (design: Design) => [
    design.result?.units ?? -1,
    design.result?.contributionCents ?? Number.NEGATIVE_INFINITY,
    -(design.result?.minutes ?? Number.POSITIVE_INFINITY),
  ];
  const best = [...comparable].sort((left, right) => {
    const a = rank(left);
    const b = rank(right);
    for (let index = 0; index < a.length; index += 1) {
      if (a[index] !== b[index]) return b[index] > a[index] ? 1 : -1;
    }
    return left.kind === "current_practice" ? -1 : 1;
  })[0];
  const winner: DesignKind = best?.kind ?? "current_practice";
  const baseline = designs[0];
  const parts: string[] = [];
  if (winner === "current_practice") {
    parts.push("Current practice wins: it serves " + (baseline.result?.units ?? "unknown") + " cases");
    const other = comparable.find((design) => design.kind !== "current_practice");
    if (other) {
      parts.push(
        "the " + other.title.toLowerCase() + " serves " + other.result?.units + " with " +
          other.result?.minutes + " minutes",
      );
    }
  } else {
    parts.push(
      "The " + designs.find((design) => design.kind === winner)?.title.toLowerCase() + " wins on this cohort",
    );
  }
  const rejected = designs.filter((design) => design.rejected);
  if (rejected.length > 0) {
    parts.push(rejected.map((design) => design.title + ": " + design.rejected).join("; "));
  }
  const unknown = designs.find(
    (design) =>
      !design.rejected &&
      design.result !== null &&
      (design.result.units === null || design.result.status !== "pass"),
  );
  if (unknown) parts.push(unknown.title + " is not comparable until its gate is decided");
  const assumed = designs.filter((design) => design.assumptions.length > 0);
  if (assumed.length > 0) {
    parts.push(
      "Every ratio is a labelled assumption, and each design names its claimant, beneficiary and burden party",
    );
  }
  const decidedGates = Object.entries(options.gateStates ?? {})
    .filter(([, state]) => Boolean(state))
    .map(([id, state]) => id + "=" + state);
  if (decidedGates.length > 0) {
    parts.push("Gate states used as a stated what-if: " + decidedGates.join(", "));
  }
  return {
    requestedUnits: requested,
    designs,
    winner,
    statement: parts.join(". ") + ".",
    provenanceComplete: designs.every((design) => design.provenance.length > 0 || design.rejected !== null),
    decidedGates: decidedGates.map((entry) => entry.split("=")[0]),
  };
}

export const DESIGN_TITLES: Record<DesignKind, string> = {
  current_practice: "Current practice",
  low_tech: "Low-tech process change",
  ai_assisted: "AI-assisted, with review",
};

export function designUnitLabel(nodes: BoardNode[]): string {
  return nodes.find((node) => node.data.family === "demand")?.data.unitLabel ?? "case";
}
