import { OPERATORS, operatorById, presetIdForAlias, type OperatorId } from "./operators";
import type { BoardEdge, BoardNode, Candidate, Gate } from "./types";

/**
 * Executable mechanism presets (handbook M4.1).
 *
 * The six operators are portable; their inputs, owners and economics are local.
 * A preset therefore carries RATIOS and a role-based target, never a project's
 * minutes or money. Applying it resolves the target against the graph in front
 * of it, produces a semantic diff and a named preview, and leaves the graph
 * untouched until the caller applies that preview — and the workbench applies
 * it on a child branch, never on the live one.
 *
 * Every number a preset uses is a binding: a value read off this graph, or an
 * explicit assumption with the observation that would replace it. A preset
 * cannot carry a demo constant as if it were local evidence.
 *
 * The preview is a candidate: the same record the comparison reads. Reapplying
 * returns the SAME named preview; an explicit fork is the only way to get a
 * second, distinct proposal from an already-applied graph.
 */
export type PresetId = OperatorId;

export type MechanismPatch = {
  nodeId: string;
  field: string;
  before: unknown;
  after: unknown;
  label: string;
};

export type MechanismBinding = {
  id: string;
  label: string;
  value: string | number | boolean | null;
  unit: "text" | "seconds" | "ratio" | "cents" | "basis_points" | "units" | "days" | "boolean";
  /** The card, field or role this value was read from on this graph. */
  local?: string;
  /** The assumption this number stands in for, and the observation that replaces it. */
  assumption?: string;
};

export type MechanismAddedLoad = {
  owner: string;
  seconds: number | null;
  note: string;
};

export type MechanismCounterexample = {
  text: string;
  triggered: boolean;
  detail: string;
};

export type MechanismPreview = {
  previewId: string;
  presetId: PresetId;
  operator: OperatorId;
  title: string;
  thesis: string;
  applicability: { ok: boolean; reasons: string[] };
  /** The artifact the case must already carry for this mechanism to apply. */
  requiredArtifact: string;
  eligibility: string;
  acceptedUnit: string;
  expectedEdit: string;
  bindings: MechanismBinding[];
  assumptions: string[];
  patches: MechanismPatch[];
  addNodes: BoardNode[];
  addEdges: BoardEdge[];
  removeEdges: string[];
  diff: string[];
  sources: string[];
  addedBurden: string;
  addedLoad: MechanismAddedLoad;
  burdenOwner: string;
  fallback: string;
  counterexample: MechanismCounterexample;
  evidenceToCollect: string;
  protectedGate: string | null;
  stopCondition: string;
  rollback: string;
  claimant: string;
  beneficiary: string;
  candidate: Candidate;
  alreadyApplied: boolean;
  fork: boolean;
  /** The named rule that decided this preview, when one did. */
  rule: string | null;
  /** Present when this operator cannot be bound on a graph at all. */
  nonExecutableReason: string | null;
};

export type MechanismPreviewOptions = {
  /** Ask for a second, distinct proposal on an already-applied graph. */
  fork?: boolean;
  /** Override the route's own manual-review reading (a person can release without the machine). */
  manualReview?: boolean;
};

type MechanismInput = {
  nodes: BoardNode[];
  edges: BoardEdge[];
  variant: "base" | "fork";
  manualReview?: boolean;
};

type BuildResult = {
  ok: boolean;
  reasons: string[];
  rule: string | null;
  patches: MechanismPatch[];
  addNodes: BoardNode[];
  addEdges: BoardEdge[];
  removeEdges: string[];
  diff: string[];
  sources: string[];
  bindings: MechanismBinding[];
  addedLoad: MechanismAddedLoad;
  burdenOwner: string;
  protectedGate: string | null;
  claimant: string;
  beneficiary: string;
  counterexampleTriggered: boolean;
  counterexampleDetail: string;
};

type Preset = {
  id: PresetId;
  operator: OperatorId;
  title: string;
  thesis: string;
  requiredArtifact: string;
  eligibility: string;
  acceptedUnit: string;
  expectedEdit: string;
  addedBurden: string;
  stopCondition: string;
  rollback: string;
  fallback: string;
  /** The handbook's failure case for this operator, kept with the preset. */
  counterexample: string;
  evidenceToCollect: string;
  executable: boolean;
  nonExecutableReason?: string;
  build: (input: MechanismInput) => BuildResult;
  /** Stable across value edits: the case identity, not its current numbers. */
  identity: (input: { nodes: BoardNode[]; edges: BoardEdge[] }) => string;
  /** Whether this graph already carries the mechanism (not a re-derived value). */
  marker: (input: { nodes: BoardNode[]; edges: BoardEdge[] }) => boolean;
};

const stepSeconds = (value: number | null | undefined): number =>
  typeof value === "number" && value > 0 ? value : 0;

function hash(text: string): string {
  let value = 5381;
  for (let index = 0; index < text.length; index += 1) {
    value = ((value << 5) + value + text.charCodeAt(index)) | 0;
  }
  return Math.abs(value).toString(36);
}

/** The serial work route: demand → process… → economics. */
function workRoute(nodes: BoardNode[], edges: BoardEdge[]) {
  const demand = nodes.find((node) => node.data.family === "demand") ?? null;
  const economics = nodes.find((node) => node.data.family === "economics") ?? null;
  const next = new Map(
    edges
      .filter((edge) => edge.relation === "flows_to")
      .map((edge) => [edge.source, edge.target] as const),
  );
  const steps: BoardNode[] = [];
  let cursor = demand?.id;
  const seen = new Set<string>();
  while (cursor) {
    if (seen.has(cursor)) break;
    seen.add(cursor);
    const node = nodes.find((candidate) => candidate.id === cursor) ?? null;
    if (!node) break;
    if (node.data.family === "process") steps.push(node);
    cursor = next.get(cursor);
  }
  return { demand, economics, steps };
}

function evidence(nodes: BoardNode[]): BoardNode[] {
  return nodes.filter((node) => node.data.family === "evidence");
}

function gateId(steps: BoardNode[]): string | null {
  for (const step of [...steps].reverse()) {
    const gate = step.data.gates?.[0];
    if (gate?.id) return gate.id;
  }
  return null;
}

function poolNode(nodes: BoardNode[], resourceId: string | undefined): BoardNode | null {
  if (!resourceId) return null;
  return (
    nodes.find(
      (node) =>
        node.data.family === "constraint" && (node.data.resourceId ?? node.id) === resourceId,
    ) ?? null
  );
}

function roleOf(step: BoardNode): string {
  return String(step.data.owner ?? step.data.actor ?? "").trim();
}

const MACHINE_ROLE = /\b(model|machine|automation|automated|algorithm|ai)\b/i;

function isHumanRole(role: string): boolean {
  return role.trim().length > 0 && !MACHINE_ROLE.test(role);
}

/** A fresh id that cannot collide with a card on this graph or another id in this batch. */
function uniqueNodeId(base: string, nodes: BoardNode[], batch: string[] = []): string {
  const taken = new Set<string>([...nodes.map((node) => node.id), ...batch]);
  if (!taken.has(base)) return base;
  let index = 2;
  while (taken.has(base + "-" + index)) index += 1;
  return base + "-" + index;
}

function addGate(gates: Gate[] | undefined, gate: Gate): Gate[] {
  const list = gates ?? [];
  if (list.some((entry) => entry.id === gate.id)) {
    return list.map((entry) => (entry.id === gate.id ? { ...entry, ...gate } : entry));
  }
  return [...list, gate];
}

const MACHINE_TERMS = /\b(machine|machines|machine-assisted|automated|automation|algorithm|model|ai)\b/i;
const FORBID_TERMS =
  /\b(forbid\w*|forbidden|prohibit\w*|may not|must not|cannot|can not|not permitted|no machine|never)\b/i;
const RELEASE_TERMS = /\breleas\w*/i;

/**
 * The local issuer's refusal: an evidence claim that names a machine, a release
 * and a prohibition. Returned by name so a preview can show whose rule refused.
 */
export function issuerForbidsMachineRelease(
  nodes: BoardNode[],
): Array<{ title: string; issuer: string; text: string }> {
  const found: Array<{ title: string; issuer: string; text: string }> = [];
  for (const claim of evidence(nodes)) {
    if (claim.data.review === "contradicted") continue;
    const text = [claim.data.quote, claim.data.subject, claim.data.direction, claim.data.detail]
      .filter(Boolean)
      .join(" ");
    if (!MACHINE_TERMS.test(text)) continue;
    if (!FORBID_TERMS.test(text)) continue;
    if (!RELEASE_TERMS.test(text)) continue;
    found.push({
      title: String(claim.data.title ?? claim.id),
      issuer: String(claim.data.reviewer ?? claim.data.sourceTitle ?? "the local issuer"),
      text,
    });
  }
  return found;
}

const AUTHORITY_TERMS = /\b(authority|authori[sz]ed|may release|permitted to release|delegat\w*)\b/i;
// A claim that denies the grant cannot be read as one. "may release ... without a
// second signature" is a grant; "may not release" and "not authorised" are not.
const AUTHORITY_DENIALS =
  /\b(not authori[sz]ed|may not release|cannot release|can't release|never release|no (?:release )?authority|forbidden|prohibited|must not release|is not permitted|not permitted to release|denied|denies|lacks|revoked|withdrawn|not granted|does not have|never had|no longer authori[sz]ed|without (?:release )?authority|not allowed to release)\b/i;

/**
 * The claim, if any, that names this role and grants it release authority. The
 * role AND the release AND an authority phrase must all appear: a claim that
 * merely mentions "authority" cannot reassign the work.
 */
function authorityClaimFor(
  nodes: BoardNode[],
  edges: BoardEdge[],
  role: string,
  stepId: string,
): BoardNode | null {
  const needle = role.trim().toLowerCase();
  if (!needle) return null;
  for (const claim of evidence(nodes)) {
    if (claim.data.review === "contradicted") continue;
    // The claim must support the step whose owner changes; a branch-wide mention
    // is not local authority (handbook 6:481).
    const attached = edges.some(
      (edge) =>
        edge.relation === "attaches_evidence" &&
        edge.source === claim.id &&
        edge.target === stepId,
    );
    if (!attached) continue;
    const text = [claim.data.quote, claim.data.subject, claim.data.direction, claim.data.detail]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    if (!text.includes(needle)) continue;
    if (!RELEASE_TERMS.test(text)) continue;
    if (!AUTHORITY_TERMS.test(text)) continue;
    if (AUTHORITY_DENIALS.test(text)) continue;
    return claim;
  }
  return null;
}

function addLoad(owner: string, seconds: number | null, note: string): MechanismAddedLoad {
  return { owner, seconds, note };
}

function emptyResult(reasons: string[], rule: string | null = null): BuildResult {
  return {
    ok: false,
    reasons,
    rule,
    patches: [],
    addNodes: [],
    addEdges: [],
    removeEdges: [],
    diff: [],
    sources: [],
    bindings: [],
    addedLoad: addLoad("", null, ""),
    burdenOwner: "",
    protectedGate: null,
    claimant: "",
    beneficiary: "",
    counterexampleTriggered: false,
    counterexampleDetail: "",
  };
}

function assumption(label: string, value: string | number | boolean): string {
  return "Assumption: " + label + " (" + String(value) + ").";
}

/* ------------------------------------------------------------------ */
/* collect_earlier (the preset shipped as prefill_inputs)              */
/* ------------------------------------------------------------------ */

const collecting: Preset = {
  id: "collect_earlier",
  operator: "collect_earlier",
  title: "Prefill the evidence before the case opens",
  thesis:
    "Move part of the first check into the request: the requester supplies the evidence, the first step shrinks and the reviewing step grows to check it.",
  requiredArtifact:
    "The evidence a requester can supply at intake: a receipt reference, a photo, a supplier reference or a filled identifier.",
  eligibility:
    "Two consecutive work steps in different pools, an evidence card for the release condition, and active time on both steps.",
  acceptedUnit: "A case that arrives with the required evidence attached.",
  expectedEdit:
    "Shorten the first work step, grow the second to check the prefill, and add an undecided prefilled-evidence gate.",
  addedBurden:
    "The requester supplies the evidence up front and absorbs rejections; the second step checks what arrived.",
  stopCondition:
    "A case arrives without the prefilled evidence, or a duplicate is released because the prefill was trusted unread.",
  rollback: "Restore both steps' times and remove the prefilled-evidence gate.",
  fallback:
    "A case that arrives without the evidence takes the original, unshortened first step; no case is refused for a missing prefill.",
  counterexample: "Inputs arrive later, or the form causes abandonment.",
  evidenceToCollect:
    "Five recent requests: could the requester have supplied the evidence at intake, and how many abandoned when asked?",
  executable: true,
  identity: ({ nodes, edges }) => {
    const { demand, economics, steps } = workRoute(nodes, edges);
    return hash("prefill|" + (demand?.id ?? "") + "|" + (economics?.id ?? "") + "|" + steps.slice(0, 2).map((step) => step.id).join(","));
  },
  marker: ({ nodes, edges }) => {
    const { steps } = workRoute(nodes, edges);
    return Boolean(steps[1]?.data.gates?.some((gate) => gate.id === "prefilled_evidence_checked"));
  },
  build: ({ nodes, edges }) => {
    const { demand, steps } = workRoute(nodes, edges);
    const reasons: string[] = [];
    if (!demand) reasons.push("the route has no demand card");
    if (steps.length < 2) reasons.push("the route needs two consecutive work steps");
    if (steps.length >= 2 && steps[0].data.resourceId === steps[1].data.resourceId) {
      reasons.push("the two steps draw on the same pool, so prefilling cannot move work between them");
    }
    const claims = evidence(nodes);
    if (claims.length === 0) {
      reasons.push("the design needs an evidence card for the release condition");
    }
    for (const step of steps.slice(0, 2)) {
      if (stepSeconds(step.data.activeSeconds) <= 0) {
        reasons.push("a targeted step has no active time to reduce");
      }
    }
    if (reasons.length > 0) return emptyResult(reasons);
    const first = steps[0];
    const second = steps[1];
    const firstBefore = stepSeconds(first.data.activeSeconds);
    const secondBefore = stepSeconds(second.data.activeSeconds);
    // Ratios, not minutes: every project binds its own numbers.
    const firstAfter = Math.max(15, Math.round(firstBefore * 0.8));
    const secondAfter = Math.round(secondBefore * 1.1);
    const gate = gateId([second]) ?? "prefilled_evidence_checked";
    const gatesBefore = second.data.gates ?? [];
    const gatesAfter = gatesBefore.some((entry) => entry.id === "prefilled_evidence_checked")
      ? gatesBefore
      : [...gatesBefore, { id: "prefilled_evidence_checked", state: "unknown" as const }];
    const patches: MechanismPatch[] = [
      {
        nodeId: first.id,
        field: "activeSeconds",
        before: firstBefore,
        after: firstAfter,
        label:
          first.data.title +
          ": " +
          firstBefore +
          "s → " +
          firstAfter +
          "s as the evidence arrives prefilled",
      },
      {
        nodeId: second.id,
        field: "activeSeconds",
        before: secondBefore,
        after: secondAfter,
        label:
          second.data.title +
          ": " +
          secondBefore +
          "s → " +
          secondAfter +
          "s to check the prefill",
      },
      {
        nodeId: second.id,
        field: "gates",
        before: gatesBefore,
        after: gatesAfter,
        label: "Add the prefilled-evidence gate as undecided",
      },
    ];
    const bindings: MechanismBinding[] = [
      {
        id: "first_step",
        label: "First work step",
        value: String(first.data.title),
        unit: "text",
        local: first.id,
      },
      {
        id: "second_step",
        label: "Second work step",
        value: String(second.data.title),
        unit: "text",
        local: second.id,
      },
      {
        id: "first_step_seconds",
        label: "First step today",
        value: firstBefore,
        unit: "seconds",
        local: first.id + ".activeSeconds",
      },
      {
        id: "second_step_seconds",
        label: "Second step today",
        value: secondBefore,
        unit: "seconds",
        local: second.id + ".activeSeconds",
      },
      {
        id: "first_ratio",
        label: "First step after the prefill",
        value: 0.8,
        unit: "ratio",
        assumption: assumption(
          "collecting the evidence at intake removes about a fifth of the first step; time five prefilled cases",
          0.8,
        ),
      },
      {
        id: "second_ratio",
        label: "Second step to check the prefill",
        value: 1.1,
        unit: "ratio",
        assumption: assumption(
          "checking the prefill adds about a tenth to the second step; time five checks",
          1.1,
        ),
      },
      {
        id: "floor_seconds",
        label: "Shortest allowed step",
        value: 15,
        unit: "seconds",
        assumption: assumption("no targeted step falls below fifteen seconds", 15),
      },
      {
        id: "prefill_gate",
        label: "Prefilled-evidence gate",
        value: "prefilled_evidence_checked",
        unit: "text",
        local: second.id + ".gates",
      },
      {
        id: "protected_gate",
        label: "Protected release gate",
        value: gate,
        unit: "text",
        local: second.id + ".gates",
      },
    ];
    const contradicted = claims.find((claim) => claim.data.review === "contradicted") ?? null;
    return {
      ok: true,
      reasons: [],
      rule: null,
      patches,
      addNodes: [],
      addEdges: [],
      removeEdges: [],
      diff: [
        patches[0].label,
        patches[1].label,
        patches[2].label,
        "The requester absorbs the intake effort; the reviewing step owns the check",
      ],
      sources: claims.slice(0, 2).map((claim) => claim.data.title),
      bindings,
      addedLoad: addLoad(
        String(second.data.actor ?? "the reviewing role"),
        secondAfter - secondBefore,
        "per case, to check the prefilled evidence",
      ),
      burdenOwner: String(second.data.actor ?? "the reviewing role"),
      protectedGate: gate,
      claimant: demand?.data.decisionOwner ?? "the decision owner",
      beneficiary: String(first.data.actor ?? "the receiving role"),
      counterexampleTriggered: Boolean(contradicted),
      counterexampleDetail: contradicted
        ? "The cited claim " + contradicted.data.title + " was contradicted, so the prefilled evidence may be wrong."
        : "No cited claim contradicts the prefill; abandonment is still unmeasured.",
    };
  },
};

/* ------------------------------------------------------------------ */
/* standardize_artifact                                                */
/* ------------------------------------------------------------------ */

const standardizing: Preset = {
  id: "standardize_artifact",
  operator: "standardize_artifact",
  title: "Replace free text with a reviewed standard form",
  thesis:
    "Give the first step a reviewed specification or stable case key: the conforming case gets faster, setup is charged per batch and an atypical case pays an exception review.",
  requiredArtifact:
    "A reviewed specification, form or stable case key for the artifact the first step receives.",
  eligibility:
    "A first work step with known active, setup and rework times, a capacity pool, and an evidence card that describes the reviewed standard.",
  acceptedUnit: "A case whose artifact fits the reviewed standard.",
  expectedEdit:
    "Shorten the first step on a conforming case, charge setup per batch, raise its rework share for misfits, and add an undecided schema-fit gate.",
  addedBurden:
    "The receiving role fills the standard form and the same step absorbs the exception review for cases that do not fit.",
  stopCondition:
    "A valid but unusual case is dropped or misclassified because it does not fit the form.",
  rollback: "Restore the first step's time, setup and rework, and remove the schema-fit gate.",
  fallback:
    "A case that does not fit the form keeps the original free-text path as an exception review; it is never dropped silently.",
  counterexample: "A legitimate atypical case is rejected or misclassified.",
  evidenceToCollect:
    "Twenty recent artifacts: how many fit the proposed form, and what happened to the ones that did not?",
  executable: true,
  identity: ({ nodes, edges }) => {
    const { demand, economics, steps } = workRoute(nodes, edges);
    return hash("standard|" + (demand?.id ?? "") + "|" + (economics?.id ?? "") + "|" + (steps[0]?.id ?? ""));
  },
  marker: ({ nodes, edges }) => {
    const { steps } = workRoute(nodes, edges);
    return Boolean(steps[0]?.data.gates?.some((gate) => gate.id === "standard_schema_fit"));
  },
  build: ({ nodes, edges }) => {
    const { demand, steps } = workRoute(nodes, edges);
    const reasons: string[] = [];
    if (!demand) reasons.push("the route has no demand card");
    if (steps.length < 1) reasons.push("the route needs a first work step to standardize");
    const claims = evidence(nodes);
    if (claims.length === 0) {
      reasons.push("the design needs an evidence card for the reviewed standard");
    }
    const first = steps[0];
    if (first) {
      if (stepSeconds(first.data.activeSeconds) <= 0) {
        reasons.push("the first step has no active time to standardize");
      }
      if (!first.data.resourceId || !poolNode(nodes, first.data.resourceId)) {
        reasons.push("the first step has no capacity pool to charge the setup and exception review");
      }
      if (typeof first.data.setupSeconds !== "number") {
        reasons.push("the first step's setup time is unknown, so the form's setup cannot be charged");
      }
      if (typeof first.data.reworkBps !== "number") {
        reasons.push("the first step's rework share is unknown, so the misfit path cannot be charged");
      }
    }
    if (reasons.length > 0 || !first || !demand) return emptyResult(reasons);
    const activeBefore = stepSeconds(first.data.activeSeconds);
    const setupBefore = first.data.setupSeconds ?? 0;
    const reworkBefore = first.data.reworkBps ?? 0;
    const activeAfter = Math.max(15, Math.round(activeBefore * 0.75));
    const setupAfter = setupBefore + 60;
    const reworkAfter = reworkBefore + 1_000;
    const gatesBefore = first.data.gates ?? [];
    const gatesAfter = addGate(gatesBefore, { id: "standard_schema_fit", state: "unknown" });
    const patches: MechanismPatch[] = [
      {
        nodeId: first.id,
        field: "activeSeconds",
        before: activeBefore,
        after: activeAfter,
        label:
          first.data.title + ": " + activeBefore + "s → " + activeAfter + "s on a conforming case",
      },
      {
        nodeId: first.id,
        field: "setupSeconds",
        before: setupBefore,
        after: setupAfter,
        label: "Charge the form's setup: " + setupBefore + "s → " + setupAfter + "s per batch",
      },
      {
        nodeId: first.id,
        field: "reworkBps",
        before: reworkBefore,
        after: reworkAfter,
        label: "Charge the misfit share: " + reworkBefore + " → " + reworkAfter + " basis points",
      },
      {
        nodeId: first.id,
        field: "gates",
        before: gatesBefore,
        after: gatesAfter,
        label: "Add the schema-fit gate as undecided",
      },
    ];
    const bindings: MechanismBinding[] = [
      {
        id: "target_step",
        label: "First work step",
        value: String(first.data.title),
        unit: "text",
        local: first.id,
      },
      {
        id: "conforming_ratio",
        label: "Conforming-case time",
        value: 0.75,
        unit: "ratio",
        assumption: assumption(
          "a conforming case takes about three quarters of today's first step; time five conforming cases",
          0.75,
        ),
      },
      {
        id: "form_setup_seconds",
        label: "Form setup per batch",
        value: 60,
        unit: "seconds",
        assumption: assumption(
          "preparing the form costs about a minute per batch; time one preparation",
          60,
        ),
      },
      {
        id: "misfit_bps",
        label: "Misfit exception share",
        value: 1_000,
        unit: "basis_points",
        assumption: assumption(
          "one case in ten falls outside the form and needs the exception review; count misfits in twenty artifacts",
          1_000,
        ),
      },
      {
        id: "schema_gate",
        label: "Schema-fit gate",
        value: "standard_schema_fit",
        unit: "text",
        local: first.id + ".gates",
      },
      {
        id: "standard_source",
        label: "Reviewed standard",
        value: String(claims[0]?.data.title ?? "none"),
        unit: "text",
        local: claims[0]?.id ?? "",
      },
    ];
    const contradicted = claims.find((claim) => claim.data.review === "contradicted") ?? null;
    const cohort = String(demand.data.cohort ?? "").trim();
    const counterexampleDetail = contradicted
      ? "The cited standard " + contradicted.data.title + " was contradicted."
      : cohort === ""
        ? "The demand card names no cohort, so the form's coverage is unmeasured."
        : "The form's coverage is still an assumption until misfits are counted.";
    return {
      ok: true,
      reasons: [],
      rule: null,
      patches,
      addNodes: [],
      addEdges: [],
      removeEdges: [],
      diff: [
        patches[0].label,
        patches[1].label,
        patches[2].label,
        patches[3].label,
        "A misfit is reviewed on the same step rather than dropped",
      ],
      sources: claims.slice(0, 2).map((claim) => claim.data.title),
      bindings,
      addedLoad: addLoad(
        String(first.data.actor ?? "the receiving role"),
        60 + Math.round(activeAfter * 0.1),
        "per case: the form's setup at batch size 1 plus a tenth of cases needing exception review",
      ),
      burdenOwner: String(first.data.actor ?? "the receiving role"),
      protectedGate: "standard_schema_fit",
      claimant: demand.data.decisionOwner ?? "the decision owner",
      beneficiary: String(claims[0]?.data.title ?? "the next step"),
      counterexampleTriggered: Boolean(contradicted) || cohort === "",
      counterexampleDetail,
    };
  },
};

/* ------------------------------------------------------------------ */
/* batch_compatible                                                    */
/* ------------------------------------------------------------------ */

const batching: Preset = {
  id: "batch_compatible",
  operator: "batch_compatible",
  title: "Batch compatible work behind one cutoff",
  thesis:
    "Pool the compatible cases into one setup and move the service promise to a stated cutoff, keeping a separate rush route for cases that cannot wait.",
  requiredArtifact:
    "A recorded service promise, the buyer's latest acceptable day, and one work step whose queue can be pooled.",
  eligibility:
    "A demand card with both a promised day and a buyer deadline that still leaves room, a cohort that names what is batched, and a first work step with known setup time.",
  acceptedUnit: "A compatible case that can wait for the shared batch cutoff.",
  expectedEdit:
    "Set the first work step's batch size and setup, extend the promise inside the buyer's tolerance, record the batched cohort, and add an undecided cutoff gate.",
  addedBurden:
    "The pooled role waits for the cutoff and absorbs the setup; urgent cases keep a separate rush route on a fork.",
  stopCondition:
    "Compatible demand misses the batching cutoff, or the buyer cannot wait for the extended promise.",
  rollback: "Restore the batch size, setup, promise and cohort, and remove the cutoff gate.",
  fallback:
    "A case whose deadline cannot wait for the cutoff keeps the batch-size-1 rush route on a fork; it is not silently delayed.",
  counterexample: "Compatible demand misses the batching cutoff, or the buyer cannot wait.",
  evidenceToCollect:
    "Ten recent cases: how many can share one setup, and how many missed the cutoff because the buyer would not wait?",
  executable: true,
  identity: ({ nodes, edges }) => {
    const { demand, economics, steps } = workRoute(nodes, edges);
    return hash("batch|" + (demand?.id ?? "") + "|" + (economics?.id ?? "") + "|" + (steps[0]?.id ?? ""));
  },
  marker: ({ nodes, edges }) => {
    const { steps } = workRoute(nodes, edges);
    const first = steps[0];
    return Boolean(
      first &&
        ((typeof first.data.batchSize === "number" && first.data.batchSize > 1) ||
          first.data.gates?.some((gate) => gate.id === "batch_cutoff_met")),
    );
  },
  build: ({ nodes, edges }) => {
    const { demand, steps } = workRoute(nodes, edges);
    const reasons: string[] = [];
    if (!demand) reasons.push("the route has no demand card");
    if (steps.length < 1) reasons.push("the route needs a first work step to batch");
    const claims = evidence(nodes);
    if (claims.length === 0) {
      reasons.push("the design needs an evidence card for the batch cutoff rule");
    }
    const first = steps[0];
    const promised = demand?.data.promisedDays;
    const buyerMax = demand?.data.buyerMaxDays;
    if (typeof promised !== "number" || typeof buyerMax !== "number") {
      reasons.push(
        "the demand card records no service promise and buyer deadline, so a batch cutoff cannot be offered",
      );
    } else if (buyerMax <= promised) {
      reasons.push(
        "the buyer's latest acceptable day is not later than the promise, so no case can wait for a batch",
      );
    }
    if (String(demand?.data.cohort ?? "").trim() === "") {
      reasons.push("the demand card names no cohort, so the batched eligibility cannot be stated");
    }
    if (first) {
      if (stepSeconds(first.data.activeSeconds) <= 0) {
        reasons.push("the first step has no active time to batch");
      }
      if (typeof first.data.batchSize === "number" && first.data.batchSize > 1) {
        reasons.push("the first work step already batches");
      }
      if (typeof first.data.setupSeconds !== "number") {
        reasons.push("the first step's setup time is unknown, so a batching gain cannot be charged");
      }
      if (!first.data.resourceId || !poolNode(nodes, first.data.resourceId)) {
        reasons.push("the first step has no capacity pool to batch against");
      }
    }
    if (reasons.length > 0 || !first || !demand || typeof promised !== "number" || typeof buyerMax !== "number") {
      return emptyResult(reasons);
    }
    const batchBefore = typeof first.data.batchSize === "number" ? first.data.batchSize : 1;
    const batchAfter = 4;
    const setupBefore = first.data.setupSeconds ?? 0;
    const setupAfter = setupBefore + 120;
    const promisedAfter = promised + 1;
    const cohortBefore = String(demand.data.cohort ?? "");
    const cohortAfter = cohortBefore + " · batched behind the common cutoff";
    const gatesBefore = first.data.gates ?? [];
    const gatesAfter = addGate(gatesBefore, { id: "batch_cutoff_met", state: "unknown" });
    const patches: MechanismPatch[] = [
      {
        nodeId: first.id,
        field: "batchSize",
        before: batchBefore,
        after: batchAfter,
        label: first.data.title + ": batch size " + batchBefore + " → " + batchAfter,
      },
      {
        nodeId: first.id,
        field: "setupSeconds",
        before: setupBefore,
        after: setupAfter,
        label: "Charge the batch setup: " + setupBefore + "s → " + setupAfter + "s per batch",
      },
      {
        nodeId: demand.id,
        field: "promisedDays",
        before: promised,
        after: promisedAfter,
        label: "Promise: " + promised + " → " + promisedAfter + " days (the buyer accepts up to " + buyerMax + ")",
      },
      {
        nodeId: demand.id,
        field: "cohort",
        before: cohortBefore,
        after: cohortAfter,
        label: "Record the batched cohort: " + cohortAfter,
      },
      {
        nodeId: first.id,
        field: "gates",
        before: gatesBefore,
        after: gatesAfter,
        label: "Add the batch-cutoff gate as undecided",
      },
    ];
    const bindings: MechanismBinding[] = [
      {
        id: "batch_step",
        label: "Batched work step",
        value: String(first.data.title),
        unit: "text",
        local: first.id,
      },
      {
        id: "batch_size",
        label: "Compatible cases per batch",
        value: batchAfter,
        unit: "units",
        assumption: assumption("four compatible cases can share one setup; measure one batch", batchAfter),
      },
      {
        id: "batch_setup_seconds",
        label: "Setup per batch",
        value: 120,
        unit: "seconds",
        assumption: assumption("pooling adds about two minutes of setup per batch; time one", 120),
      },
      {
        id: "promise_extension_days",
        label: "Promise extension",
        value: promisedAfter - promised,
        unit: "days",
        assumption: assumption(
          "the promise can move one day and still sit inside the buyer's deadline; ask the buyer before relying on it",
          promisedAfter - promised,
        ),
      },
      {
        id: "cutoff_gate",
        label: "Batch-cutoff gate",
        value: "batch_cutoff_met",
        unit: "text",
        local: first.id + ".gates",
      },
      {
        id: "buyer_deadline",
        label: "Buyer's latest acceptable day",
        value: buyerMax,
        unit: "days",
        local: demand.id + ".buyerMaxDays",
      },
    ];
    return {
      ok: true,
      reasons: [],
      rule: null,
      patches,
      addNodes: [],
      addEdges: [],
      removeEdges: [],
      diff: [
        patches[0].label,
        patches[1].label,
        patches[2].label,
        patches[3].label,
        patches[4].label,
        "Urgent cases keep the batch-size-1 rush route on a fork",
      ],
      sources: claims.slice(0, 2).map((claim) => claim.data.title),
      bindings,
      addedLoad: addLoad(
        String(first.data.actor ?? "the batched role"),
        120,
        "per batch of compatible cases; the waiting time is elapsed time, not occupied time",
      ),
      burdenOwner: String(first.data.actor ?? "the batched role"),
      protectedGate: "batch_cutoff_met",
      claimant: demand.data.decisionOwner ?? "the decision owner",
      beneficiary: String(first.data.actor ?? "the receiving role"),
      counterexampleTriggered: buyerMax <= promisedAfter,
      counterexampleDetail:
        buyerMax <= promisedAfter
          ? "The extended promise uses the buyer's whole tolerance (" + buyerMax + " days), so a late batch has no room."
          : "The extended promise still sits inside the buyer's tolerance; the cutoff's coverage is unmeasured.",
    };
  },
};

/* ------------------------------------------------------------------ */
/* assist_and_review (the preset shipped as assist_review)             */
/* ------------------------------------------------------------------ */

const assisting: Preset = {
  id: "assist_and_review",
  operator: "assist_and_review",
  title: "Draft with a machine, review with a person",
  thesis:
    "Add a machine draft in its own pool before the final review and shorten the review, while the reviewer's check, the handoff and every retry stay charged.",
  requiredArtifact:
    "An opened case with its inputs, a person authorized to release, and a local issuer policy that permits machine assistance.",
  eligibility:
    "A final review step with one direct incoming work wire, a prior step, an evidence card for the review condition, and either an issuer that permits machine assistance or a manual review path.",
  acceptedUnit: "A case whose machine draft a person checked and released.",
  expectedEdit:
    "Insert a machine draft with its own pool, shorten the review but charge its check, rework and handoff, gate the draft as undecided, and keep the person's release.",
  addedBurden:
    "The reviewer checks the draft, takes the handoff and absorbs its failures; the machine pool carries retries at its own rate.",
  stopCondition:
    "A failed machine draft is released unchecked, or reviewer rework and handoff grow past the time the draft saved.",
  rollback: "Remove the machine step, its pool and wires, restore the review time and rework, and restore the direct wire.",
  fallback:
    "Where the issuer forbids machine release or the draft fails, a person completes the step by hand at the original review time (the manual fallback).",
  counterexample: "Poor inputs raise reviewer touch time enough to erase the gain.",
  evidenceToCollect:
    "Ten drafts: the reviewer's check minutes, how often the draft is wrong, what a retry costs, and the manual redo time.",
  executable: true,
  identity: ({ nodes, edges }) => {
    const { demand, economics, steps } = workRoute(nodes, edges);
    return hash("assist|" + (demand?.id ?? "") + "|" + (economics?.id ?? "") + "|" + (steps.at(-1)?.id ?? ""));
  },
  marker: ({ nodes }) =>
    nodes.some(
      (node) =>
        node.data.title === "Machine draft" &&
        Boolean(node.data.gates?.some((gate) => gate.id === "machine_output_checked")),
    ),
  build: ({ nodes, edges, variant, manualReview }) => {
    const { demand, steps } = workRoute(nodes, edges);
    const reasons: string[] = [];
    if (!demand) reasons.push("the route has no demand card");
    if (steps.length < 2) reasons.push("the route needs a step before the review");
    const claims = evidence(nodes);
    if (claims.length === 0) {
      reasons.push("the design needs an evidence card for the review condition");
    }
    const last = steps.at(-1);
    const previous = steps.at(-2);
    if (last && stepSeconds(last.data.activeSeconds) <= 0) {
      reasons.push("the reviewed step has no active time to reduce");
    }
    if (last && typeof last.data.reworkBps !== "number") {
      reasons.push("the reviewer's existing rework share is unknown, so the new check cannot be charged");
    }
    const inbound = last
      ? edges.find((edge) => edge.relation === "flows_to" && edge.target === last.id)
      : undefined;
    if (!last || !previous || !inbound || inbound.source !== previous.id) {
      reasons.push("the final review needs one direct incoming work wire");
    }
    if (reasons.length > 0 || !last || !previous || !inbound || !demand) {
      return emptyResult(reasons);
    }
    // The local issuer's rule, checked before anything is added: machine
    // assistance is refused when the issuer forbids it and nobody can release it.
    const forbids = issuerForbidsMachineRelease(nodes);
    const humanReview = isHumanRole(roleOf(last));
    const manual = typeof manualReview === "boolean" ? manualReview : humanReview;
    if (forbids.length > 0 && !manual) {
      const refusal = forbids[0];
      return emptyResult(
        [
          refusal.issuer +
            " forbids machine-assisted release (" +
            refusal.title +
            ") and no manual review is available on this route, so the machine step cannot be added",
        ],
        "issuer_forbids_machine_release",
      );
    }
    const reviewBefore = stepSeconds(last.data.activeSeconds);
    const reviewRatio = 0.85;
    const handoffSeconds = 20;
    const reviewAfter = Math.max(15, Math.round(reviewBefore * reviewRatio)) + handoffSeconds;
    const reworkBefore = last.data.reworkBps ?? 0;
    const reviewReworkAfter = reworkBefore + 1_000;
    const idSeed = hash(
      "assist-id|" + (demand.id ?? "") + "|" + last.id + "|" + previous.id + "|" + variant,
    );
    const machineId = uniqueNodeId("machine-" + idSeed, nodes);
    // Reuse a machine pool this route already records; otherwise add one, with a
    // fresh id that cannot collide with another application's pool.
    const recordedMachinePool = poolNode(nodes, "machine");
    const machinePoolId = recordedMachinePool
      ? recordedMachinePool.id
      : uniqueNodeId("machine-pool-" + idSeed, nodes, [machineId]);
    const machinePool: BoardNode = {
      id: machinePoolId,
      type: "card",
      position: { x: previous.position.x + 260, y: previous.position.y - 160 },
      data: {
        family: "constraint",
        title: "Machine minutes",
        resourceId: "machine",
        resourceLabel: "machine minutes this week",
        availableSeconds: 3_600,
        detail:
          "Assumption: sixty spare machine minutes a week at CAD 6.00 an hour. Replace with the local metered minutes and rate.",
      },
    };
    const machine: BoardNode = {
      id: machineId,
      type: "card",
      position: { x: previous.position.x + 120, y: previous.position.y - 80 },
      data: {
        family: "process",
        title: "Machine draft",
        actor: "Model",
        tag: "Machine Step",
        artifactIn: previous.data.artifactOut ?? "An opened case",
        artifactOut: last.data.artifactIn ?? "A drafted case",
        owner: demand.data.decisionOwner ?? "the decision owner",
        resourceId: "machine",
        activeSeconds: 30,
        batchSize: 1,
        setupSeconds: 0,
        reworkBps: 2_500,
        rateCentsPerHour: 600,
        unitCents: 0,
        repeatCents: 25,
        setupCents: 0,
        gates: [{ id: "machine_output_checked", state: "unknown" }],
      },
    };
    const patches: MechanismPatch[] = [
      {
        nodeId: last.id,
        field: "activeSeconds",
        before: reviewBefore,
        after: reviewAfter,
        label:
          last.data.title +
          ": " +
          reviewBefore +
          "s → " +
          reviewAfter +
          "s including the check and the handoff",
      },
      {
        nodeId: last.id,
        field: "reworkBps",
        before: reworkBefore,
        after: reviewReworkAfter,
        label:
          "Charge the reviewer's manual redo: " +
          reworkBefore +
          " → " +
          reviewReworkAfter +
          " basis points",
      },
    ];
    const bindings: MechanismBinding[] = [
      {
        id: "reviewed_step",
        label: "Reviewed step",
        value: String(last.data.title),
        unit: "text",
        local: last.id,
      },
      {
        id: "reviewer_pool",
        label: "Reviewer's pool",
        value: String(last.data.resourceId ?? "unknown"),
        unit: "text",
        local: last.id + ".resourceId",
      },
      {
        id: "review_before_seconds",
        label: "Review time today",
        value: reviewBefore,
        unit: "seconds",
        local: last.id + ".activeSeconds",
      },
      {
        id: "review_saving_ratio",
        label: "Review time after the draft",
        value: reviewRatio,
        unit: "ratio",
        assumption: assumption(
          "checking a draft takes about 85% of writing the case; time ten checks",
          reviewRatio,
        ),
      },
      {
        id: "handoff_seconds",
        label: "Draft handoff",
        value: handoffSeconds,
        unit: "seconds",
        assumption: assumption(
          "the reviewer spends about twenty seconds taking the handoff; time ten handoffs",
          handoffSeconds,
        ),
      },
      {
        id: "reviewer_rework_bps",
        label: "Manual redo share",
        value: 1_000,
        unit: "basis_points",
        assumption: assumption(
          "a tenth of drafts need the reviewer to redo the case by hand; count ten drafts",
          1_000,
        ),
      },
      {
        id: "machine_seconds",
        label: "Machine draft time",
        value: 30,
        unit: "seconds",
        assumption: assumption("one draft takes about thirty seconds of machine time; measure ten", 30),
      },
      {
        id: "machine_retry_bps",
        label: "Machine retry share",
        value: 2_500,
        unit: "basis_points",
        assumption: assumption(
          "a quarter of drafts are retried; count retries in ten drafts, not a clean run",
          2_500,
        ),
      },
      {
        id: "machine_retry_cents",
        label: "Machine retry charge",
        value: 25,
        unit: "cents",
        assumption: assumption("each retry costs CAD 0.25; take the metered price", 25),
      },
      {
        id: "machine_hour_cents",
        label: "Machine rate",
        value: 600,
        unit: "cents",
        assumption: assumption("machine minutes cost CAD 6.00 an hour; take the metered rate", 600),
      },
      {
        id: "machine_pool_seconds",
        label: "Machine capacity",
        value: 3_600,
        unit: "seconds",
        assumption: assumption("sixty spare machine minutes a week; read the local pool", 3_600),
      },
      {
        id: "manual_review",
        label: "Manual review path",
        value: manual,
        unit: "boolean",
        local: manual
          ? last.id + ": a person can release without the machine"
          : "no person is on the reviewed step",
      },
      {
        id: "output_gate",
        label: "Machine-output gate",
        value: "machine_output_checked",
        unit: "text",
        local: machineId + ".gates",
      },
    ];
    const diff = [
      patches[0].label,
      patches[1].label,
      "Add a 30-second machine draft in its own pool (retries charged)",
      "Gate the draft with machine_output_checked (undecided)",
    ];
    if (forbids.length > 0) {
      diff.push(
        "The issuer forbids machine-assisted release: the machine only drafts and a person releases",
      );
    }
    const contradiction = claims.find((claim) => claim.data.review === "contradicted") ?? null;
    return {
      ok: true,
      reasons: [],
      rule: forbids.length > 0 ? "machine_drafts_only" : null,
      patches,
      addNodes: recordedMachinePool ? [machine] : [machine, machinePool],
      addEdges: [
        {
          id: "flow-machine-in-" + machineId,
          source: previous.id,
          target: machineId,
          sourceHandle: "volume_out",
          targetHandle: "volume_in",
          relation: "flows_to",
        } as BoardEdge,
        {
          id: "flow-machine-out-" + machineId,
          source: machineId,
          target: last.id,
          sourceHandle: "volume_out",
          targetHandle: "volume_in",
          relation: "flows_to",
        } as BoardEdge,
        {
          id: "pool-" + machinePoolId + "-" + machineId,
          source: machinePoolId,
          target: machineId,
          sourceHandle: "resource_out",
          targetHandle: "resource_in",
          relation: "uses_resource",
        } as BoardEdge,
      ],
      removeEdges: [inbound.id],
      diff,
      sources: claims.slice(0, 2).map((claim) => claim.data.title),
      bindings,
      addedLoad: addLoad(
        String(last.data.actor ?? "the reviewing role"),
        reviewAfter - reviewBefore,
        "per case: checking the draft and taking the handoff; the machine's retries are charged in the machine pool",
      ),
      burdenOwner: String(last.data.actor ?? "the reviewing role"),
      protectedGate: "machine_output_checked",
      claimant: demand.data.decisionOwner ?? "the decision owner",
      beneficiary: previous.data.actor ?? "the upstream role",
      counterexampleTriggered: reviewAfter >= reviewBefore || Boolean(contradiction),
      counterexampleDetail: contradiction
        ? "The cited claim " + contradiction.data.title + " was contradicted, so poor inputs are expected."
        : reviewAfter >= reviewBefore
          ? "The check and handoff add " +
            (reviewAfter - reviewBefore) +
            "s per case, erasing the draft's saving on this route."
          : "The check and handoff still leave a saving; reviewer touch time is unmeasured.",
    };
  },
};

/* ------------------------------------------------------------------ */
/* change_ownership                                                    */
/* ------------------------------------------------------------------ */

const owning: Preset = {
  id: "change_ownership",
  operator: "change_ownership",
  title: "Move the release to the role that may hold it",
  thesis:
    "Reassign the release step to the role the local evidence authorizes, charge that role's pool and record the acceptance check.",
  requiredArtifact:
    "An evidence claim that names the receiving role and grants it release authority, plus the receiving pool's available minutes.",
  eligibility:
    "A final release step, a different role earlier on the route, and a non-contradicted claim that names the receiving role with release authority.",
  acceptedUnit: "A case released by the receiving role under the recorded delegation.",
  expectedEdit:
    "Reassign the release step's owner, actor and pool to the receiving role, wire that pool, and add an undecided acceptance gate.",
  addedBurden:
    "The receiving role carries the release; its pool absorbs the work and its acceptance is a condition.",
  stopCondition:
    "Transferred work accumulates in a less visible pool, or the permission is missing.",
  rollback:
    "Restore the original owner, actor and pool wire, and remove the acceptance gate.",
  fallback:
    "If the receiving role declines or its permission is withdrawn, the original owner keeps the step and no edit is applied.",
  counterexample: "Transferred work accumulates in a less visible pool, or the permission is missing.",
  evidenceToCollect:
    "The delegation or policy that names the receiving role, plus one week of that pool's available minutes and a written acceptance.",
  executable: true,
  identity: ({ nodes, edges }) => {
    const { demand, economics, steps } = workRoute(nodes, edges);
    const first = steps[0];
    return hash(
      "owner|" +
        (demand?.id ?? "") +
        "|" +
        (economics?.id ?? "") +
        "|" +
        (steps.at(-1)?.id ?? "") +
        "|" +
        (first ? roleOf(first) : ""),
    );
  },
  marker: ({ nodes, edges }) => {
    const { steps } = workRoute(nodes, edges);
    return Boolean(steps.at(-1)?.data.gates?.some((gate) => gate.id === "new_owner_accepted"));
  },
  build: ({ nodes, edges, variant }) => {
    const { demand, steps } = workRoute(nodes, edges);
    const reasons: string[] = [];
    if (!demand) reasons.push("the route has no demand card");
    if (steps.length < 2) reasons.push("the route needs an earlier role to hand the release to");
    const claims = evidence(nodes);
    if (claims.length === 0) {
      reasons.push("the design needs an evidence card that grants the receiving role authority");
    }
    const last = steps.at(-1);
    const first = steps[0];
    if (last && stepSeconds(last.data.activeSeconds) <= 0) {
      reasons.push("the release step has no active time to move");
    }
    const receiving = first ? roleOf(first) : "";
    const currentOwner = last ? roleOf(last) : "";
    if (receiving && currentOwner && receiving.toLowerCase() === currentOwner.toLowerCase()) {
      reasons.push("the release step is already held by " + receiving);
    }
    const authority = receiving && last ? authorityClaimFor(nodes, edges, receiving, last.id) : null;
    if (receiving && !authority) {
      reasons.push(
        "No evidence on this branch grants " + receiving + " release authority, so ownership cannot move.",
      );
    }
    if (reasons.length > 0 || !last || !first || !demand || !authority) {
      return emptyResult(
        reasons,
        receiving && !authority ? "ownership_not_permitted" : null,
      );
    }
    const receivingResource = String(first.data.resourceId ?? "").trim();
    const existingPool = poolNode(nodes, receivingResource);
    const idSeed = hash("owner-id|" + receiving + "|" + last.id + "|" + variant);
    const newPoolId = existingPool
      ? existingPool.id
      : uniqueNodeId("owner-pool-" + idSeed, nodes);
    const poolSeconds = existingPool
      ? typeof existingPool.data.availableSeconds === "number"
        ? existingPool.data.availableSeconds
        : null
      : 3_600;
    const activeBefore = stepSeconds(last.data.activeSeconds);
    const oldOwner = String(last.data.owner ?? last.data.actor ?? "");
    const oldResource = String(last.data.resourceId ?? "");
    const gatesBefore = last.data.gates ?? [];
    const gatesAfter = addGate(gatesBefore, { id: "new_owner_accepted", state: "unknown" });
    const poolEdges = edges.filter(
      (edge) => edge.relation === "uses_resource" && edge.target === last.id,
    );
    const patches: MechanismPatch[] = [
      {
        nodeId: last.id,
        field: "owner",
        before: oldOwner,
        after: receiving,
        label: last.data.title + ": owner " + (oldOwner || "unrecorded") + " → " + receiving,
      },
      {
        nodeId: last.id,
        field: "actor",
        before: String(last.data.actor ?? ""),
        after: receiving,
        label: last.data.title + ": actor → " + receiving,
      },
      {
        nodeId: last.id,
        field: "resourceId",
        before: oldResource,
        after: receivingResource,
        label: "Charge the receiving pool: " + (oldResource || "none") + " → " + receivingResource,
      },
      {
        nodeId: last.id,
        field: "gates",
        before: gatesBefore,
        after: gatesAfter,
        label: "Add the new-owner acceptance gate as undecided",
      },
    ];
    const bindings: MechanismBinding[] = [
      {
        id: "release_step",
        label: "Release step",
        value: String(last.data.title),
        unit: "text",
        local: last.id,
      },
      {
        id: "receiving_role",
        label: "Receiving role",
        value: receiving,
        unit: "text",
        local: first.id + ".actor",
      },
      {
        id: "current_owner",
        label: "Current owner",
        value: oldOwner || "unrecorded",
        unit: "text",
        local: last.id + ".owner",
      },
      {
        id: "authority_claim",
        label: "Authority claim",
        value: String(authority.data.title),
        unit: "text",
        local: authority.id,
      },
      {
        id: "receiving_pool",
        label: "Receiving pool",
        value: receivingResource || "new pool",
        unit: "text",
        local: existingPool ? existingPool.id : "added by this preview",
      },
      {
        id: "receiving_pool_seconds",
        label: "Receiving pool capacity",
        value: poolSeconds,
        unit: "seconds",
        assumption: existingPool
          ? undefined
          : assumption(
              "sixty spare minutes a week for the receiving pool; read its recorded capacity",
              3_600,
            ),
      },
      {
        id: "acceptance_gate",
        label: "Acceptance gate",
        value: "new_owner_accepted",
        unit: "text",
        local: last.id + ".gates",
      },
    ];
    const requested = typeof demand.data.requestedUnits === "number" ? demand.data.requestedUnits : 0;
    const needed = activeBefore * requested;
    const newResourceId = receivingResource || receiving.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    return {
      ok: true,
      reasons: [],
      rule: null,
      patches,
      addNodes: existingPool
        ? []
        : [
            {
              id: newPoolId,
              type: "card",
              position: { x: first.position.x + 320, y: first.position.y + 240 },
              data: {
                family: "constraint",
                title: receiving + " minutes",
                resourceId: newResourceId,
                resourceLabel: receiving + " minutes this week",
                availableSeconds: 3_600,
                detail:
                  "Assumption: sixty spare minutes a week for the receiving pool. Replace with its recorded capacity.",
              },
            },
          ],
      addEdges: [
        {
          id: "pool-" + newPoolId + "-" + last.id,
          source: newPoolId,
          target: last.id,
          sourceHandle: "resource_out",
          targetHandle: "resource_in",
          relation: "uses_resource",
        } as BoardEdge,
      ],
      removeEdges: poolEdges.map((edge) => edge.id),
      diff: [
        patches[0].label,
        patches[1].label,
        patches[2].label,
        patches[3].label,
        existingPool
          ? "Reuse the receiving role's existing pool"
          : "Add a pool for " + receiving + " with an assumed capacity",
        "The release authority rests on " + authority.data.title,
      ],
      sources: [...new Set([String(authority.data.title), ...claims.slice(0, 1).map((claim) => claim.data.title)])],
      bindings,
      addedLoad: addLoad(receiving, activeBefore, "per case: the release work moves into the receiving pool"),
      burdenOwner: receiving,
      protectedGate: "new_owner_accepted",
      claimant: demand.data.decisionOwner ?? "the decision owner",
      beneficiary: receiving,
      counterexampleTriggered: poolSeconds !== null && needed > 0 && poolSeconds < needed,
      counterexampleDetail:
        poolSeconds !== null && needed > 0 && poolSeconds < needed
          ? "The receiving pool holds " +
            poolSeconds +
            "s but the requested volume needs " +
            needed +
            "s of release work."
          : "The receiving pool's capacity and acceptance are still unmeasured.",
    };
  },
};

/* ------------------------------------------------------------------ */
/* change_offer                                                        */
/* ------------------------------------------------------------------ */

const offering: Preset = {
  id: "change_offer",
  operator: "change_offer",
  title: "Change the paid offer",
  thesis:
    "Change the paid unit, terms, inclusion or service level, and compare the two offers on one common cohort or as two separate buyer experiments.",
  requiredArtifact:
    "A recorded offer: paid unit, terms, buyer, payer and paid outcome, with the cash actually received.",
  eligibility:
    "Never as a graph edit: this branch carries no buyer or paid-outcome record, so a locally bound offer cannot be stated here.",
  acceptedUnit: "A paid outcome under the new terms.",
  expectedEdit:
    "No graph edit: the offer drawer records the shape, buyer, payer and paid outcome; the graph cannot invent them.",
  addedBurden:
    "A new buyer experiment, a separate payer and a written acceptance; none of them is a branch edit.",
  stopCondition:
    "The apparent margin depends on a different buyer accepting a different promise.",
  rollback: "Keep the current offer; no branch edit was made.",
  fallback:
    "Keep the current offer until a buyer accepts the new terms in writing and the cash is recorded.",
  counterexample: "The apparent margin depends on a different buyer accepting a different promise.",
  evidenceToCollect:
    "One buyer's written acceptance of the new paid unit, and the recorded cash received under it.",
  executable: false,
  nonExecutableReason:
    "Change the offer is typed but not locally bindable on a graph: the branch carries no buyer, payer or paid-outcome record. Use the offer drawer (M4.3) to record the terms, then compare the two offers under one payer or as separate buyer experiments.",
  identity: ({ nodes, edges }) => {
    const { demand, economics } = workRoute(nodes, edges);
    return hash("offer|" + (demand?.id ?? "") + "|" + (economics?.id ?? ""));
  },
  marker: () => false,
  build: () =>
    emptyResult(
      [
        offering.nonExecutableReason ??
          "the offer cannot be bound on this graph",
      ],
      "not_locally_bindable",
    ),
};

export const PRESETS: Preset[] = [
  collecting,
  standardizing,
  batching,
  assisting,
  owning,
  offering,
];

export function presetById(id: string | null | undefined): Preset | null {
  if (!id) return null;
  const canonical = presetIdForAlias(id);
  return PRESETS.find((preset) => preset.id === canonical) ?? null;
}

/** A preset with an executable structural edit; change_offer never qualifies. */
export function executablePresets(): Preset[] {
  return PRESETS.filter((preset) => preset.executable);
}

const CANDIDATE_METRIC: Record<OperatorId, Candidate["metric"]> = {
  collect_earlier: "review_minutes_released",
  standardize_artifact: "throughput",
  batch_compatible: "throughput",
  assist_and_review: "throughput",
  change_ownership: "review_minutes_released",
  change_offer: "weekly_contribution_delta",
};

/**
 * Resolve a preset against this graph without mutating it. Two calls on the same
 * graph return the same preview id; an applied graph reports alreadyApplied
 * instead of computing a second, rival preview. A fork request always returns a
 * distinct proposal with its own pool ids.
 */
export function previewMechanism(
  nodes: BoardNode[],
  edges: BoardEdge[],
  presetId: string,
  options: MechanismPreviewOptions = {},
): MechanismPreview | null {
  const preset = presetById(presetId);
  if (!preset) return null;
  const identity = preset.identity({ nodes, edges });
  const variant = options.fork ? "fork" : "base";
  const built = preset.build({ nodes, edges, variant, manualReview: options.manualReview });
  const already = built.ok ? preset.marker({ nodes, edges }) : false;
  const baseId = "mech-" + preset.id + "-" + identity;
  const previewId = options.fork
    ? baseId + "-fork-" + hash(identity + "|" + variant + "|" + nodes.map((node) => node.id).join(","))
    : baseId;
  const operator = operatorById(preset.operator);
  const assumptions = built.bindings
    .filter((binding) => Boolean(binding.assumption))
    .map((binding) => binding.assumption as string);
  const candidate: Candidate = {
    id: previewId,
    mechanism: operator?.label ?? preset.title,
    rival: preset.stopCondition,
    nextTest:
      "Run the next week with the same cohort and check the " + (built.protectedGate ?? "release") + " gate.",
    stopIf: preset.stopCondition,
    sampleAccess: "unknown",
    conditionId: null,
    metric: CANDIDATE_METRIC[preset.operator],
    estimatedTestMinutes: null,
    proposedBranchId: null,
    owner: built.claimant || "the decision owner",
    payer: built.beneficiary || undefined,
    burdenOwner: built.burdenOwner || undefined,
    newBurden: preset.addedBurden,
    evidenceClaimIds: built.sources,
    kind: "workflow",
    requiredConditions: built.protectedGate ? [built.protectedGate] : [],
    baselineRev: null,
    candidateRev: null,
  };
  return {
    previewId,
    presetId: preset.id,
    operator: preset.operator,
    title: preset.title,
    thesis: preset.thesis,
    applicability: { ok: built.ok, reasons: built.reasons },
    requiredArtifact: preset.requiredArtifact,
    eligibility: preset.eligibility,
    acceptedUnit: preset.acceptedUnit,
    expectedEdit: preset.expectedEdit,
    bindings: built.bindings,
    assumptions,
    patches: built.patches,
    addNodes: built.addNodes,
    addEdges: built.addEdges,
    removeEdges: built.removeEdges,
    diff: built.diff,
    sources: built.sources,
    addedBurden: preset.addedBurden,
    addedLoad: built.addedLoad,
    burdenOwner: built.burdenOwner,
    fallback: preset.fallback,
    counterexample: {
      text: preset.counterexample,
      triggered: built.counterexampleTriggered,
      detail: built.counterexampleDetail,
    },
    evidenceToCollect: preset.evidenceToCollect,
    protectedGate: built.protectedGate,
    stopCondition: preset.stopCondition,
    rollback: preset.rollback,
    claimant: built.claimant,
    beneficiary: built.beneficiary,
    candidate,
    alreadyApplied: already,
    fork: Boolean(options.fork),
    rule: built.rule ?? (preset.executable ? null : "not_locally_bindable"),
    nonExecutableReason: preset.nonExecutableReason ?? null,
  };
}

/**
 * The exact edit a preview claims, as a string. A caller compares it against a
 * fresh preview after any save: a route edited while the preview was open must
 * not receive the older claim's values.
 */
export function previewFingerprint(preview: MechanismPreview): string {
  return JSON.stringify({
    previewId: preview.previewId,
    patches: preview.patches.map((patch) => [patch.nodeId, patch.field, patch.before, patch.after]),
    addNodes: preview.addNodes.map((node) => node.id),
    addEdges: preview.addEdges.map((edge) => [edge.id, edge.source, edge.target]),
    removeEdges: preview.removeEdges,
  });
}

/** Apply a preview to a copy of the graph; the caller owns persistence/undo. */
export function applyPreview(
  nodes: BoardNode[],
  edges: BoardEdge[],
  preview: MechanismPreview,
): { nodes: BoardNode[]; edges: BoardEdge[] } {
  const nextNodes = nodes
    .filter((node) => !preview.addNodes.some((added) => added.id === node.id))
    .map((node) => {
      const patches = preview.patches.filter((patch) => patch.nodeId === node.id);
      if (patches.length === 0) return node;
      const data = { ...node.data } as Record<string, unknown>;
      for (const patch of patches) data[patch.field] = patch.after;
      return { ...node, data: data as BoardNode["data"] };
    });
  const nextEdges = edges
    .filter((edge) => !preview.removeEdges.includes(edge.id))
    .filter((edge) => !preview.addEdges.some((added) => added.id === edge.id));
  return {
    nodes: [...nextNodes, ...preview.addNodes],
    edges: [...nextEdges, ...preview.addEdges],
  };
}

export function presetOperator(presetId: PresetId | string): OperatorId | null {
  return presetById(presetId)?.operator ?? null;
}

export function operatorCount(): number {
  return OPERATORS.length;
}
