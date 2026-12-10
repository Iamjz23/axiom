import { ROUTED_ENGINE_VERSION } from "../engine/routed.mjs";
import { ENGINE_VERSION } from "../engine/simulate.mjs";
import { compareEligibility, sideOf } from "./compare";
import { formatMinutes, formatMoney, pluralUnit, statusLabel, unitNoun } from "./format";
import type { RoutedSummary } from "./routedSummary";
import { comparisonSweep, sweepCoverage, sweepCoverageLine, sweepSummary, type SweepSide } from "./sweep";
import {
  briefsFrom,
  CLAIM_CLASSES,
  FORK_RULE,
  postingLine,
  TEMPLATE_ASSUMPTION_RULE,
} from "./destinationBriefs";
import { permissionsFor, type FactId, type Permissions } from "./permittedFacts";
import type { Projection } from "./project";
import { registerSummary, type RegisterSummary } from "./register";
import type {
  BoardEdge,
  BoardNode,
  DestinationBriefs,
  PilotOffer,
  VariableBasis,
} from "./types";
import { resolveVariableCost } from "./variableCost";

export type DocumentKind = "interview" | "pilot" | "product" | "disposition";

/**
 * The compared pair a decision document reports its sensitivity from
 * (handbook M1.2: "Screen reader and export report the same limits"). It is
 * computed by the same `comparisonSweep` the panel and the frozen run use.
 */
export type ComparisonFacts = {
  baseline: string;
  candidate: string;
  /** Why no sweep is reported at all (the baseline could not be read). */
  unavailable: string | null;
  comparable: boolean;
  /** Eligibility reasons when the pair is not comparable. */
  reasons: string[];
  summary: string;
  coverage: string;
  testedFrom: number;
  testedTo: number;
  requestedFrom: number;
  requestedTo: number;
  unit: string;
  omitted: number | null;
  limits: string[];
};

export type DocumentFacts = {
  title: string;
  route: string;
  requestedUnits: number;
  unitLabel: string;
  unitPrice: string;
  status: string;
  served: number | null;
  /** "released" when the week is routed; "served" for a serial route. */
  servedVerb?: "served" | "released";
  routedNote?: string | null;
  contribution: string;
  minutes: string;
  minutesLabel: string;
  currency: string;
  promisedDays: number | null;
  buyerMaxDays: number | null;
  evidenceTotal: number;
  evidenceSupported: number;
  evidenceContradicted: number;
  failedGates: string[];
  unknownGates: string[];
  feeCents: number | null;
  date: string;
  engineVersion: string;
  capacityMinutes: string;
  ratePerHour: string;
  processTitles: string[];
  privateSources: number;
  privateLogs: number;
  restricted: boolean;
  revision: number;
  draft: boolean;
  selection: { claims: string[]; questions: string[] } | null;
  branch: string;
  timeBasis: string;
  evidenceCutoff: string;
  payer: string;
  decisionOwner: string;
  outcome: string;
  bottlenecks: string[];
  improvement: string | null;
  pilot: PilotOffer | null;
  claims: Array<{ title: string; review: string; visible: boolean }>;
  /** Facts a permission decision removed before this document was built. */
  withheld: FactId[];
  assumptions: string[];
  titleTooLong: boolean;
  actualCashCents: number | null;
  assumedBenefitCents: number | null;
  measuredResultCents: number | null;
  /** The per-unit cost intent, so an export cannot omit it silently (M1.1). */
  variableCost: { basis: VariableBasis; cents: number | null } | null;
  /** The AP exception register, summarized for the disposition memo. */
  register: RegisterSummary | null;
  /** The compared pair's sweep, when a baseline is available (D-22). */
  comparison: ComparisonFacts | null;
  /** W7b: the three destination briefs, edited once on the demand card. */
  briefs: DestinationBriefs;
  /**
   * W7b: the authorization this page was composed from. The product page prints
   * the policy revision and fingerprint, so a template is only ever shown
   * against the permission review that produced it.
   */
  permissionReview: {
    policy: string;
    fingerprint: string;
    generation: string;
    restricted: boolean;
  } | null;
  today: string;
  /** PROOF-2: the case, pack or engagement behind this page is a rehearsal. */
  synthetic?: boolean;
};

/**
 * PROOF-2: "A synthetic case can be useful for rehearsal and carries its synthetic label in
 * every export." One exact phrase, carried by the page subtitle (so the preview, the print
 * sheet and the Markdown download all show it) and by a separate line in the Markdown.
 */
export const SYNTHETIC_LABEL = "Synthetic — rehearsal data";
export const SYNTHETIC_NOTE =
  "Nothing here was observed at a real operation; every figure is a rehearsal value and is " +
  "not a result, a saving or a claim about a real business.";

/**
 * A board is synthetic when it has sourced cards and every one of them names a synthetic
 * training fixture. A case with even one real source is not labelled by this rule; the
 * authorization envelope adds the notebook-level decision (every stored source synthetic).
 */
export function isSyntheticBoard(nodes: BoardNode[]): boolean {
  const titles = nodes
    .map((node) => node.data.sourceTitle?.trim())
    .filter((title): title is string => Boolean(title));
  return titles.length > 0 && titles.every((title) => /\(synthetic\)/i.test(title));
}

export type DocumentSection = { heading: string; body: string };
export type DocumentView = {
  kind: DocumentKind;
  title: string;
  subtitle: string;
  sections: DocumentSection[];
  /** A pre-print edit prompt, shown in the drawer and never printed. */
  printPrompt: string | null;
  wordCount: number;
  /** True when the sharing state has not been read: no content is shown (R1-3). */
  held?: true;
  /** PROOF-2: set for a synthetic case; the label is also the start of the subtitle. */
  synthetic?: true;
};

const TITLE_LIMIT = 60;
const WORD_BUDGET = 325;

/**
 * The deterministic local order used when no model selection exists (handbook
 * 496). Supported evidence leads; assumed evidence follows; actions provide the
 * questions the operator would actually ask.
 */
export function localSelection(nodes: BoardNode[]): { claims: string[]; questions: string[] } {
  const rank = (review: string | undefined) =>
    review === "supported" ? 0 : review === "contradicted" ? 1 : 2;
  const claims = nodes
    .filter((node) => node.data.family === "evidence")
    .sort((left, right) => rank(left.data.review) - rank(right.data.review))
    .map((node) => node.data.title)
    .filter(Boolean)
    .slice(0, 3);
  const questions = nodes
    .filter((node) => node.data.family === "action")
    .map((node) => node.data.detail || node.data.title)
    .filter(Boolean)
    .slice(0, 3);
  return { claims, questions };
}


export function factsFrom(input: {
  title: string;
  route: string;
  requestedUnits: number;
  nodes: BoardNode[];
  projection: Projection;
  feeCents: number | null;
  date?: string;
  privateSources?: number;
  privateLogs?: number;
  permissions?: Permissions;
  revision?: number;
  draft?: boolean;
  selection?: { claims: string[]; questions: string[] } | null;
  branch?: string;
  timeBasis?: string;
  evidenceCutoff?: string;
  /** A routed week states released/held/deferred instead of a serial served count. */
  routed?: RoutedSummary | null;
  comparison?: ComparisonFacts | null;
  permissionReview?: DocumentFacts["permissionReview"];
  /** PROOF-2: the envelope's notebook-level decision; a synthetic board is also labelled. */
  synthetic?: boolean;
}): DocumentFacts {
  // The display date is localized; the register needs an ISO day to age a case.
  const isoToday = /^\d{4}-\d{2}-\d{2}$/.test(input.date ?? "")
    ? (input.date as string)
    : new Date().toISOString().slice(0, 10);
  const result = input.projection.result;
  const feasible = result?.feasible ?? null;
  const routed = input.routed ?? null;
  const routedStatus = routed
    ? routed.requestedStatus === "pass"
      ? "Fits"
      : routed.requestedStatus === "blocked"
        ? "Blocked"
        : "Unknown"
    : null;
  const routedBinding = routed
    ? (routed.pools.find((pool) => pool.state !== "pass") ?? routed.pools[0] ?? null)
    : null;
  const demand = input.nodes.find((node) => node.data.family === "demand");
  const evidence = input.nodes.filter((node) => node.data.family === "evidence");
  const processes = input.nodes.filter((node) => node.data.family === "process");
  const pool = input.nodes.find((node) => node.data.family === "constraint");
  const economics = input.nodes.find((node) => node.data.family === "economics");
  const variableCost = economics ? resolveVariableCost(economics.data) : null;
  const currency = economics?.data.currency === "USD" ? "USD" : "CAD";
  const permissions =
    input.permissions ??
    permissionsFor(input.nodes, {
      privateSources: input.privateSources ?? 0,
      privateLogs: input.privateLogs ?? 0,
    });
  const privateSources = permissions.privateSources;
  const privateLogs = permissions.privateLogs;
  const pilot = economics?.data.pilotOffer ?? null;
  const claims = evidence.map((node) => ({
    title: node.data.title,
    review: node.data.review ?? "assumed",
    visible: permissions.claimVisible(node),
  }));
  const assumptions: string[] = [];
  if (typeof demand?.data.unitPriceCents !== "number") assumptions.push("selling price unknown");
  if (variableCost?.basis === "unknown") assumptions.push("per-unit cost unknown");
  if (variableCost?.basis === "legacy_unspecified") assumptions.push("per-unit cost never stated");
  for (const node of input.nodes) {
    for (const [field, tag] of Object.entries(node.data.provenance ?? {})) {
      if (tag === "unknown" || tag === "disputed") {
        assumptions.push(`${node.data.title} ${field} is ${tag}`);
      }
    }
  }
  for (const process of processes) {
    if (typeof process.data.activeSeconds !== "number") {
      assumptions.push(`${process.data.title} active time unknown`);
    }
    for (const gate of process.data.gates ?? []) {
      if (gate.state === "unknown") assumptions.push(`${gate.id} approval unknown`);
    }
  }
  const pools = (result?.requested.pools ?? [])
    .filter((candidate) => typeof candidate.availableSeconds === "number" && candidate.availableSeconds > 0)
    .map((candidate) => {
      const used = Number(candidate.usedTicks ?? candidate.minimumTicks ?? "0") / 10_000;
      return {
        id: candidate.id,
        used,
        available: candidate.availableSeconds ?? 0,
        ratio: used / (candidate.availableSeconds ?? 1),
        state: candidate.state,
      };
    })
    .sort((left, right) => right.ratio - left.ratio)
    .slice(0, 2)
    .map(
      (candidate) =>
        `${candidate.id}: ${formatMinutes(candidate.used * 10_000)} of ${formatMinutes(
          candidate.available * 10_000,
        )} min (${candidate.state})`,
    );
  const firstCandidate = economics?.data.candidates?.[0];
  const improvement = firstCandidate
    ? `${firstCandidate.mechanism}${firstCandidate.newBurden ? ` Trade-off: ${firstCandidate.newBurden}.` : ""}`
    : null;
  return {
    title: input.title,
    route: input.route,
    requestedUnits: input.requestedUnits,
    unitLabel: unitNoun(demand?.data.unitLabel),
    unitPrice: formatMoney(demand?.data.unitPriceCents ?? null, currency),
    status: routedStatus ?? (result ? statusLabel(result.requested.status) : "not computed"),
    served: routed ? routed.completed : (feasible?.units ?? null),
    servedVerb: routed ? "released" : "served",
    contribution: routed
      ? routed.contributionText
      : formatMoney(feasible?.profitCents ?? null, result?.currency ?? "CAD"),
    minutes: routed
      ? String(routedBinding?.usedMinutes ?? 0)
      : formatMinutes(feasible?.pools[0]?.usedTicks),
    minutesLabel: routed
      ? `${routedBinding?.id ?? "pool"} minutes`
      : feasible?.pools[0]?.id
        ? `${feasible.pools[0].id} minutes`
        : "modeled minutes",
    routedNote: routed?.note ?? null,
    currency: result?.currency ?? "CAD",
    promisedDays:
      typeof demand?.data.promisedDays === "number" ? demand.data.promisedDays : null,
    buyerMaxDays:
      typeof demand?.data.buyerMaxDays === "number" ? demand.data.buyerMaxDays : null,
    evidenceTotal: evidence.length,
    evidenceSupported: evidence.filter((node) => node.data.review === "supported").length,
    evidenceContradicted: evidence.filter((node) => node.data.review === "contradicted").length,
    failedGates: result?.requested.failedGates ?? [],
    unknownGates: result?.requested.unknownGates ?? [],
    feeCents: input.feeCents ?? pilot?.feeCents ?? null,
    // The memo names the engine that produced this result, so a routed week
    // never carries the serial version on a serial-looking stamp.
    engineVersion: routed ? ROUTED_ENGINE_VERSION : ENGINE_VERSION,
    capacityMinutes:
      typeof pool?.data.availableSeconds === "number"
        ? formatMinutes(pool.data.availableSeconds * 10_000)
        : "unknown",
    ratePerHour:
      typeof processes[0]?.data.rateCentsPerHour === "number"
        ? `${formatMoney(processes[0].data.rateCentsPerHour, currency)} / hour`
        : "unknown",
    processTitles: processes.map((node) => node.data.title),
    privateSources,
    privateLogs,
    restricted: permissions.restricted,
    withheld: [...permissions.withheld],
    revision: input.revision ?? 0,
    draft: input.draft ?? false,
    selection: input.selection ?? null,
    branch: input.branch ?? "this branch",
    timeBasis: input.timeBasis ?? "one week",
    evidenceCutoff: input.evidenceCutoff ?? "no source yet",
    payer: demand?.data.actor ?? "unknown",
    decisionOwner:
      (typeof demand?.data.decisionOwner === "string" && demand.data.decisionOwner.trim()) ||
      (demand?.data.actor ?? "unknown"),
    outcome: economics?.data.title ?? "unknown",
    bottlenecks: pools,
    improvement,
    pilot,
    claims,
    assumptions,
    titleTooLong: input.title.length > TITLE_LIMIT,
    actualCashCents: economics?.data.actualCashCents ?? null,
    assumedBenefitCents: economics?.data.assumedBenefitCents ?? null,
    measuredResultCents: economics?.data.measuredResultCents ?? null,
    variableCost: variableCost ? { basis: variableCost.basis, cents: variableCost.cents } : null,
    register:
      economics?.data.exceptionRegister && economics.data.exceptionRegister.length > 0
        ? registerSummary(economics.data.exceptionRegister, isoToday)
        : null,
    comparison: input.comparison ?? null,
    briefs: briefsFrom(input.nodes),
    permissionReview: input.permissionReview ?? null,
    synthetic: input.synthetic === true || isSyntheticBoard(input.nodes),
    today: isoToday,
    date:
      input.date ??
      new Date().toLocaleDateString("en-CA", {
        year: "numeric",
        month: "long",
        day: "numeric",
      }),
  };
}

/**
 * The sweep the comparison panel shows, as facts a document can carry. A pair
 * that is not comparable keeps its reasons and reports no preference; a missing
 * baseline says so instead of dropping the section.
 */
export function comparisonFacts(input: {
  baseline: SweepSide | null;
  candidate: { name: string; nodes: BoardNode[]; edges: BoardEdge[]; requestedUnits: number };
  unavailable?: string | null;
}): ComparisonFacts | null {
  const candidate = input.candidate;
  if (!input.baseline) {
    if (!input.unavailable) return null;
    return {
      baseline: "baseline",
      candidate: candidate.name,
      unavailable: input.unavailable,
      comparable: false,
      reasons: [],
      summary: input.unavailable,
      coverage: "",
      testedFrom: 0,
      testedTo: 0,
      requestedFrom: 0,
      requestedTo: 0,
      unit: "requested units",
      omitted: null,
      limits: [],
    };
  }
  const baseline = input.baseline;
  const eligibility = compareEligibility(
    sideOf({ ...baseline, requestedUnits: candidate.requestedUnits }),
    sideOf(candidate),
  );
  const sweep = comparisonSweep(baseline, candidate, candidate.requestedUnits);
  return {
    baseline: baseline.name,
    candidate: candidate.name,
    unavailable: null,
    comparable: eligibility.comparable,
    reasons: eligibility.reasons,
    summary: sweepSummary(sweep),
    coverage: sweepCoverageLine(sweep),
    testedFrom: sweep.from,
    testedTo: sweep.to,
    requestedFrom: sweep.requestedFrom,
    requestedTo: sweep.requestedTo,
    unit: sweep.unit,
    omitted: sweepCoverage(sweep).omitted,
    limits: sweep.limits,
  };
}

function comparisonSection(facts: DocumentFacts, hidden: boolean): DocumentSection | null {
  const comparison = facts.comparison;
  if (!comparison) return null;
  const heading = "Sensitivity of the comparison";
  if (hidden) {
    return {
      heading,
      body:
        "Withheld with the other modeled quantities: the sweep reports served counts that depend " +
        "on a private or unproven record.",
    };
  }
  if (comparison.unavailable) {
    return { heading, body: `No sensitivity is reported: ${comparison.unavailable}` };
  }
  const lines = [
    `${comparison.baseline} against ${comparison.candidate}. ${comparison.summary}`,
    `Coverage: tested ${comparison.testedFrom}–${comparison.testedTo} of the requested ` +
      `${comparison.requestedFrom}–${comparison.requestedTo} ${comparison.unit}.`,
    `Omitted: ${comparison.omitted === null ? "unknown" : comparison.omitted} requested value(s) were not tested.`,
    comparison.comparable
      ? "Eligibility: the two revisions share one contract."
      : `Eligibility: the pair is not comparable, so no preference is reported. ${comparison.reasons.join(" ")}`,
    comparison.limits.length > 0
      ? `Limits: ${comparison.limits.join(" ")}`
      : "Limits: none recorded for this sweep.",
  ];
  return { heading, body: lines.join("\n") };
}

function gaps(facts: DocumentFacts): string {
  const notes: string[] = [];
  if (facts.restricted) {
    notes.push(
      `the numeric result is withheld because ${facts.privateSources} private source(s) and ${facts.privateLogs} private observation(s) exist; export a shareable version first`,
    );
  } else if (facts.withheld.length > 0) {
    notes.push(
      `${facts.withheld.length} modeled value(s) are withheld because the field that produced one names an observation that is private or no longer present`,
    );
  }
  if (facts.evidenceContradicted > 0) {
    notes.push(
      `${facts.evidenceContradicted} claim(s) are contradicted by a recorded observation; the recommendation reopens until the claim is resolved`,
    );
  }
  if (facts.unitPrice === "unknown") notes.push("the selling price is unknown");
  if (facts.variableCost?.basis === "unknown") notes.push("the per-unit cost is unknown");
  if (facts.variableCost?.basis === "legacy_unspecified") {
    notes.push("the per-unit cost was never stated on this record, so its money is withheld");
  }
  if (facts.evidenceSupported === 0) {
    // Counting the cards would still describe the restricted record's shape.
    notes.push(
      facts.restricted
        ? "no shareable claim is supported by a reviewer"
        : `no claim is supported by a reviewer (${facts.evidenceTotal} evidence cards)`,
    );
  }
  if (facts.unknownGates.length > 0) notes.push(`unresolved gates: ${facts.unknownGates.join(", ")}`);
  if (facts.failedGates.length > 0) notes.push(`failed gates: ${facts.failedGates.join(", ")}`);
  return notes.length
    ? `Open: ${notes.join("; ")}. These are decision limits, not footnotes.`
    : "No unresolved gate on this revision; the synthetic volume is still unmeasured in the field.";
}

/**
 * The register's ordinary case, as a key and a path: no receipt reference, no
 * amount and no verifier leave the register through another page (P1).
 */
function ordinaryCaseFrom(facts: DocumentFacts): string {
  const row = facts.register?.ordinary;
  return row ? `${row.caseKey} · ${row.path} path` : "";
}

/** The register's oldest unresolved case, aged, with no identity or amount. */
function heldCaseFrom(facts: DocumentFacts): string {
  const held = facts.register?.unresolved[0];
  if (!held) return "";
  return `${held.row.caseKey} · ${held.row.outcome}` +
    (held.ageDays === null ? "" : ` for ${held.ageDays} day(s)`);
}

function claimsSection(facts: DocumentFacts): DocumentSection {
  const visible = facts.claims.filter((claim) => claim.visible);
  return {
    heading: "Claims and review decisions",
    body: facts.withheld.includes("claims")
      ? facts.restricted
        ? "Claim titles are withheld: a private source or observation is present and no claim traces to a shareable source. Mark the evidence shareable, or replace it, before exporting a public page."
        : "Claim titles are withheld while their lineage is unresolved."
      : visible.length > 0
        ? visible.map((claim) => `${claim.title} (${claim.review})`).join("; ")
        : "No claim is recorded on this branch yet.",
  };
}

/**
 * One pure selector for both documents. It owns units, period, assumptions and
 * source scope; a model may later suggest which permitted IDs to show, but it
 * cannot write a number here.
 */
/**
 * What the export drawer shows before the authorization envelope for this
 * revision has arrived, or when it cannot be read (R1-3). It names no card, no
 * number and no claim: the preview is composed only from a returned envelope, so
 * until there is one there is nothing it may say.
 */
export function heldDocument(kind: DocumentKind, failed: boolean): DocumentView {
  return {
    kind,
    title: failed ? "Preview withheld" : "Checking the sharing state",
    subtitle: failed
      ? "The sharing state could not be read, so no document text is shown."
      : "The preview appears once the sharing state for this revision has been read.",
    sections: [],
    printPrompt: null,
    wordCount: 0,
    held: true,
  };
}

export function buildDocument(kind: DocumentKind, facts: DocumentFacts): DocumentView {
  const withheld = new Set(facts.withheld);
  const hide = (fact: FactId, text: string) => (withheld.has(fact) ? "withheld" : text);
  // One decision covers every modeled quantity: a single private input in the
  // lineage removes the served count, the money, the minutes and the price
  // together, so no two sections can disagree about what may be shared.
  const numbersHidden = [
    "served",
    "contribution",
    "minutes",
    "price",
    "capacity",
    "rate",
    "requested_units",
  ].some((fact) => withheld.has(fact as FactId));
  const servedText = hide("served", String(facts.served ?? "unknown"));
  const contributionText = hide("contribution", facts.contribution);
  const minutesText = hide("minutes", facts.minutes);
  const priceText = hide("price", facts.unitPrice);
  const capacityText = hide("capacity", facts.capacityMinutes);
  const rateText = hide("rate", facts.ratePerHour);
  const withheldSentence =
    "The modeled quantities are withheld on this page: a private or unproven record is in their " +
    "lineage. Mark the source or observation shareable, or remove the field it produced, before " +
    "exporting a public claim.";
  const lead = numbersHidden
    ? withheldSentence
    : `${servedText} ${facts.servedVerb ?? "served"} of ${facts.requestedUnits} requested · ` +
      `${contributionText} modeled ${facts.currency} contribution · ` +
      `${minutesText} ${facts.minutesLabel}.` +
      (facts.routedNote ? ` ${facts.routedNote}` : "");
  // A buyer deadline can sit in a private contract, so it belongs to the same
  // decision as the other modeled terms rather than escaping beside them.
  const promise = numbersHidden
    ? "The service promise and the buyer deadline are withheld with the other modeled terms."
    : `Promise ${facts.promisedDays ?? "unknown"} days against a buyer deadline of ` +
      `${facts.buyerMaxDays ?? "unknown"} days; the deadline gate is separate from the contribution.`;
  const statusWord = facts.status === "Fits" ? "feasible" : facts.status.toLowerCase();
  const unitPlural = pluralUnit(facts.unitLabel);
  const operatorQuestions = [
    `Which input on ${facts.processTitles[0] ?? "the first step"} is least supported by a document you can show?`,
    `Who can release ${facts.processTitles.at(-1) ?? "the finished work"}, and what exact evidence do they need?`,
    "What observation would change this decision, and who would have to agree before it could be used?",
  ];
  const revisionLine = `revision ${facts.revision}${facts.draft ? " · LOCAL DRAFT (not saved)" : ""}`;
  const stamp =
    `${facts.date} · ${facts.branch} · ${revisionLine} · ${facts.currency} · ` +
    `${facts.timeBasis} · evidence to ${facts.evidenceCutoff} · engine ${facts.engineVersion}`;
  // W7b: one reviewed selection, sliced for its audience. The buyer sees the
  // reviewed claims and not the operator's questions; the product page carries
  // only the reviewed facts; the interview keeps its claims and its questions.
  const selectionSections = (forKind: DocumentKind): DocumentSection[] => {
    const selection = facts.selection;
    if (!selection) return [];
    if (forKind === "interview") {
      if (!selection.claims.length && !selection.questions.length) return [];
      return [
        {
          heading: "Selected evidence and questions",
          body: withheld.has("selection")
            ? "Withheld: the selected claims and the questions they would answer are derived from " +
              "evidence this branch may not share."
            : `Claims: ${selection.claims.join("; ") || "none"}. ` +
              `Questions: ${selection.questions.join("; ") || "none"}.`,
        },
      ];
    }
    if (forKind === "pilot" || forKind === "product") {
      if (!selection.claims.length) return [];
      return [
        {
          heading:
            forKind === "pilot"
              ? "Reviewed facts for this buyer"
              : "Reviewed facts this template carries",
          body: withheld.has("selection")
            ? "Withheld: the reviewed facts are drawn from evidence this branch may not share."
            : `${selection.claims.join("; ")}. ` +
              "These are the reviewed facts for this page; the operator's questions are kept off it.",
        },
      ];
    }
    return [];
  };
  const pilot = facts.pilot;
  const briefs = facts.briefs;
  const pilotFee = facts.feeCents === null ? "Fee to agree" : formatMoney(facts.feeCents, facts.currency);
  const bottlenecks =
    facts.bottlenecks.length > 0
      ? facts.bottlenecks.join("; ")
      : "No overloaded or measured pool on this revision.";

  let sections: DocumentSection[];
  let title: string;
  if (kind === "disposition") {
    const register = facts.register;
    const money = (minor: number, currency: string) =>
      formatMoney(minor, currency === "USD" ? "USD" : "CAD");
    // Handbook 5 step 8: a shareable quote does not authorize the other columns
    // of its row. The register is one of those columns — invoice value, the
    // verifier and the receipt reference — so a restricted branch that hides
    // the modeled figures must hide these too. The case keys stay, because the
    // memo is about which case was decided, not how much it was worth.
    const amountText = (minor: number | null, currency: string) =>
      numbersHidden ? "amount withheld" : minor === null ? "amount unrecorded" : money(minor, currency);
    const totalsText =
      register && register.totals.length > 0
        ? numbersHidden
          ? "withheld with the rest of the restricted record"
          : register.totals.map((entry) => money(entry.amountMinor, entry.currency)).join(" · ")
        : "no amount is recorded";
    // A receipt reference and the name of the person who verified it are as
    // identifying as the amount: handbook 5 step 8 says a shareable quote does
    // not authorize the other columns of its row, so a restricted branch hides
    // all three together rather than printing two of them.
    const rowText = (row: NonNullable<RegisterSummary["ordinary"]>) =>
      `${row.caseKey} · ${row.path} path · ` +
      `receipt ${numbersHidden ? "withheld" : row.receiptReference || "unrecorded"} · ` +
      `${amountText(row.amountMinor, row.currency)} · ` +
      `verified by ${numbersHidden ? "withheld" : row.verifier || "nobody named"} on ` +
      `${row.decidedAt || "an unrecorded date"} · ` +
      `${row.outcome}${row.duplicateCandidate ? " (duplicate candidate)" : ""}`;
    title = `Disposition memo — ${facts.title}`;
    sections = [
      {
        heading: "The decision",
        body:
          `${facts.decisionOwner} decides whether one invoice exception is released or held. ` +
          `Outcome counted: ${facts.outcome}. ` +
          (numbersHidden
            ? "The modeled quantities are withheld with the rest of the restricted record."
            : `The route is ${statusWord} at ${servedText} of ${facts.requestedUnits} requested.` +
              (facts.routedNote ? ` ${facts.routedNote}` : "")),
      },
      {
        heading: "The register",
        body: register
          ? `${register.rows.length} case(s): ${register.released} released, ${register.held} held, ` +
            `${register.escalated} escalated. ${register.duplicates} duplicate candidate(s). ` +
            `Value on record: ${totalsText}. ` +
            (register.oldestUnresolvedDays === null
              ? "No unresolved case has a decision date."
              : `The oldest unresolved case is ${register.oldestUnresolvedDays} day(s) old.`)
          : "No exception register is recorded on this branch yet. The memo cannot invent one.",
      },
      {
        heading: "An ordinary case",
        body: register?.ordinary
          ? rowText(register.ordinary)
          : "No released, non-duplicate case is on the register, so there is no ordinary example to show.",
      },
      {
        heading: "An ambiguous pair",
        body: register?.ambiguousPair
          ? register.ambiguousPair
              .map(
              (row) =>
                `${row.caseKey} (${row.outcome}, receipt ${numbersHidden ? "withheld" : row.receiptReference})`,
            )
              .join(" and ") +
            " share one receipt reference. Explain which invoice the receipt actually matches " +
            "before releasing either."
          : "No two cases share a receipt reference, so no ambiguous pair is recorded.",
      },
      {
        heading: "Stop conditions",
        body: register
          ? register.inappropriateReleases.length > 0
            ? `STOP: ${register.inappropriateReleases.length} case(s) flagged as a duplicate were ` +
              `released (${register.inappropriateReleases.map((row) => row.caseKey).join(", ")}). ` +
              "A confirmed duplicate must never be released; reopen each one."
            : "No duplicate candidate was released. A confirmed duplicate must never be released, " +
              "and an unresolved case must keep its age visible."
          : "The stop conditions cannot be checked without a register.",
      },
      {
        heading: "What remains unverified",
        body:
          register && register.unverified.length > 0
            ? register.unverified.join("; ") + "."
            : register
              ? "Every case names its receipt, amount, verifier, decision date and outcome."
              : "The register itself is missing.",
      },
    ];
  } else if (kind === "pilot") {
    title = `Paid pilot proposal — ${facts.title}`;
    sections = [
      {
        heading: "Buyer and problem",
        body:
          `${facts.decisionOwner} decides whether “${facts.title}” is worth a bounded test. ` +
          `The purchased outcome is ${facts.outcome}. The test asks whether enough recent, ` +
          `compatible, approved ${unitPlural} could accept the same promise. ` +
          `Baseline exclusions: ${briefs.pilot.exclusions || "none stated, so the baseline is not defined yet"}.`,
      },
      {
        heading: "Scope and price",
        body:
          `Deliverable: ${pilot?.deliverable || "one two-hour remote replay on the owner's own redacted records"}. ` +
          `Duration: ${pilot?.duration || "one session, one week of replay"}. ` +
          `Owner inputs: ${pilot?.ownerInputs || "redacted records, decision rules and the current promise"}. ` +
          `Buyer: ${pilot?.buyer || "not named"} (alternative: ${pilot?.buyerAlternative || "not stated"}; ` +
          `switching cost: ${pilot?.switchingCost || "not stated"}). ` +
          `Purchase authority: ${pilot?.purchaseAuthority || "not named"}. ` +
          `Quoted scope: ${pilot?.quotedScope || "not stated"}. ` +
          `Question that would kill it: ${pilot?.killQuestion || "not stated"}. ` +
          `Fee: ${withheld.has("fee") || withheld.has("money_summary") ? "withheld" : pilotFee}. ` +
          `Payment trigger: ${pilot?.paymentTrigger || "not agreed"}. ` +
          "The fee is a proposed price for time; buyer acceptance is unknown. " +
          "The fee adds zero to recorded collections; only the actual cash is money received.",
      },
      {
        heading: "An ordinary case and a held case",
        body:
          `Ordinary case: ${briefs.pilot.ordinaryCase || ordinaryCaseFrom(facts) || "not named; name one before the pilot starts"}.` +
          ` Held case: ${briefs.pilot.heldCase || heldCaseFrom(facts) || "not named; a pilot that shows only clean cases proves nothing"}.` +
          " The buyer names both, or the replay shows a rehearsed example and says so.",
      },
      {
        heading: "Responsible approver and time bound",
        body:
          (briefs.pilot.approver
            ? `Responsible approver: ${briefs.pilot.approver}. `
            : `No separate approver is named; the board's decision owner is ${facts.decisionOwner}. `) +
          `Paid pilot: ${briefs.pilot.timeBound || "no time bound is stated, so the offer is not a time-bounded pilot yet"}.` +
          ` Decline path: ${briefs.pilot.declineAsk || "ask for a dated yes or no, in writing, and close the offer if it lapses"}.` +
          " Ask for a time-bounded paid pilot or a clear decline; a silence is not an acceptance.",
      },
      {
        heading: "Baseline and candidate",
        body:
          `${lead} At this revision the ${facts.route} route is ${statusWord}. ` +
          "The difference matters only if the buyers accept the same promise and the same quality floor.",
      },
      {
        heading: "Measurement and minimum success",
        body:
          `Count every sampled unit and record which fail approval, price or deadline. ` +
          `Minimum success rule: ${pilot?.successRule || "not agreed"}. ` +
          "Record occupied minutes including setup and exception handling.",
      },
      {
        heading: "Stop and handback",
        body:
          `Stop if the necessary approvals or timestamps are missing (${pilot?.stopRule || "define the stop rule before the run"}). ` +
          `Rollback: ${pilot?.rollback || "restore ordinary scheduling"}. This replay changes zero live decisions.`,
      },
      {
        heading: "Money in separate fields",
        body:
          withheld.has("money_summary") || withheld.has("fee")
            ? "Every money figure is withheld together: the modeled contribution, the assumed " +
              "benefit, the proposed fee, the measured result and the actual cash all depend on " +
              "the same restricted record. Only a permission decision that clears that record can " +
              "release them, and only the actual cash is ever money received."
            : `Modeled result: ${contributionText}. ` +
              (facts.variableCost?.basis === "known"
                ? `The per-unit charge is ${formatMoney(facts.variableCost.cents, facts.currency)} per served ${facts.unitLabel}; `
                : facts.variableCost?.basis === "unknown"
                  ? "The per-unit charge is unknown, so no contribution is claimed; "
                  : facts.variableCost?.basis === "legacy_unspecified"
                    ? "This record never stated a per-unit charge, so no contribution is claimed; "
                    : "") +
              `Assumed benefit: ${formatMoney(facts.assumedBenefitCents, facts.currency)}. ` +
              `Fee: ${pilotFee}. ` +
              `Measured result: ${formatMoney(facts.measuredResultCents, facts.currency)}. ` +
              `Actual cash: ${formatMoney(facts.actualCashCents, facts.currency)}. ` +
              "Only the actual cash is money received; the rest are estimates or proposals.",
      },
      {
        heading: "Next decision requiring real evidence",
        body:
          "Only a buyer's answer establishes uptake at this price and promise. Record the answer, " +
          "the one objection that could not be resolved, and the next change it would justify.",
      },
      claimsSection(facts),
      { heading: "Open conditions", body: gaps(facts) },
    ];
  } else if (kind === "product") {
    title = `Vertical product template — ${facts.title}`;
    const missing: string[] = [];
    if (!briefs.product.version) missing.push("template version");
    if (!briefs.product.reviewedBy) missing.push("who reviewed the template");
    if (!briefs.product.applicability) missing.push("the applicability envelope");
    if (!briefs.product.operatorRole) missing.push("the operator role");
    if (!briefs.product.localMeasurements) missing.push("the local measurements");
    if (!briefs.product.unsupportedCases) missing.push("the unsupported cases");
    if (!briefs.product.setupEffort) missing.push("the setup effort");
    if (!briefs.product.failureModes) missing.push("the failure modes");
    const review = facts.permissionReview;
    const deploymentLine =
      `${FORK_RULE} ` +
      (briefs.product.overrides
        ? `Local overrides pinned to this version: ${briefs.product.overrides}. `
        : "No local override is recorded for this version. ") +
      "Independent deployments, acceptance and retention after the agreed window live in the " +
      "post-artifact log; this page does not substitute a fork or a demo for one.";
    sections = [
      {
        heading: "Template, version and permission review",
        body:
          `${briefs.product.version ? `Template version ${briefs.product.version}.` : "No template version is stated, so this copy cannot be pinned to another buyer's deployment."} ` +
          `${briefs.product.reviewedBy ? `Reviewed by ${briefs.product.reviewedBy}` : "No reviewer is named"}` +
          `${briefs.product.reviewedOn ? ` on ${briefs.product.reviewedOn}.` : ".`" } ` +
          (review
            ? `Permission review: policy ${review.policy}, generation ${review.generation}, permitted-fact fingerprint ${review.fingerprint.slice(0, 12)}.`
            : "No outward permission review is attached to this copy; compose it again from the sharing check."),
      },
      {
        heading: "Applicability envelope",
        body: briefs.product.applicability
          ? `${briefs.product.applicability} Outside this envelope the template is unsupported; a local override is a new version, not a quiet exception.`
          : "The applicability envelope is not written. Until it is, the template applies only to this case and is not a repeatable product.",
      },
      {
        heading: "Operator role",
        body: briefs.product.operatorRole
          ? briefs.product.operatorRole
          : "No operator role is named. Without an owner who can refuse an unsupported case, the envelope is a suggestion.",
      },
      {
        heading: "Local measurements",
        body: briefs.product.localMeasurements
          ? briefs.product.localMeasurements
          : "No local measurement is named. Every number stays this branch's model, not the next buyer's result.",
      },
      {
        heading: "Unsupported cases",
        body: briefs.product.unsupportedCases
          ? briefs.product.unsupportedCases
          : "No unsupported case is listed. A template that refuses nothing will be sold outside its envelope.",
      },
      {
        heading: "Setup effort",
        body: briefs.product.setupEffort
          ? briefs.product.setupEffort
          : "Setup effort is not measured, so any installation estimate is an assumption.",
      },
      {
        heading: "Failure modes",
        body: briefs.product.failureModes
          ? briefs.product.failureModes
          : "No failure mode is named. Name what breaks, how the operator sees it and what stops the deployment.",
      },
      {
        heading: "Deployments and paying accounts",
        body: deploymentLine,
      },
      {
        heading: "Model, not a deployment result",
        body: numbersHidden
          ? withheldSentence
          : `${lead} That is this branch's modeled contribution. It is not a measured deployment result and it is not another buyer's outcome.`,
      },
      {
        heading: "What is assumed",
        body:
          `${TEMPLATE_ASSUMPTION_RULE} ` +
          (missing.length > 0
            ? `Assumed or missing on this copy: ${missing.join(", ")}. `
            : "The template's envelope, role, local measurements, unsupported cases, setup effort and failure modes are stated; its price and minutes are still this branch's model. ") +
          (facts.assumptions.length > 0
            ? `Branch assumptions: ${withheld.has("assumptions") ? "withheld with the modeled result" : facts.assumptions.join("; ")}.`
            : "Every numeric branch input is present."),
      },
      claimsSection(facts),
      { heading: "Open conditions", body: gaps(facts) },
    ];
  } else {
    title = `Interview card — ${facts.title}`;
    sections = [
      {
        heading: "Decision",
        body: withheld.has("requested_units")
          ? `Can this route keep the requested volume of compatible ${unitPlural} this week on the ` +
            `${facts.route} route, without promising a date it cannot keep? The volume, the price ` +
            "and the modeled result are withheld here."
          : `Can this route quote ${facts.requestedUnits} compatible ${unitPlural} this week at ` +
            `${priceText} each, on the ${facts.route} route, without promising a date it cannot keep?`,
      },
      {
        heading: "Employer and role",
        body:
          `Decision owner: ${facts.decisionOwner}. Steps: ${facts.processTitles.join(" → ") || "no process step saved"}. ` +
          `The route produces ${facts.outcome}.`,
      },
      {
        heading: "What the job produces",
        body:
          `The route turns the saved steps into ${facts.outcome}. ` +
          "The owner checks the specification and flags price, delivery or availability problems before release.",
      },
      {
        heading: "Handoffs",
        body:
          facts.processTitles.length > 0
            ? facts.processTitles.join(" → ")
            : "No process step has been saved yet; the route is still a hypothesis.",
      },
      { heading: "What I found", body: `${lead} ${promise}` },
      {
        heading: "Payer and purchased outcome",
        body:
          facts.unitPrice === "unknown"
            ? `${facts.payer} is the payer. The price is unknown, so the paid outcome is not established.`
            : `${facts.payer} pays for ${facts.outcome}.`,
      },
      {
        heading: "Bottlenecks",
        body: withheld.has("bottlenecks")
          ? "Withheld: the pool loads and their contributors are part of the modeled result."
          : bottlenecks,
      },
      {
        heading: "One improvement and trade-off",
        body: facts.improvement ?? "No candidate proposal is recorded on this branch yet.",
      },
      {
        heading: "Three questions for the operator",
        body: operatorQuestions.join(" "),
      },
      {
        heading: "Work sample",
        body:
          "I can walk through this route and change one operational constraint live. " +
          "The numbers and source limits above are the scope of what I can defend.",
      },
      {
        heading: "The dated posting and the sample",
        body:
          `${postingLine(briefs.interview)} ` +
          (briefs.interview.sample
            ? `Anonymized sample: ${briefs.interview.sample}.`
            : "No anonymized work sample is described; nothing leaves until it is redacted."),
      },
      {
        heading: "Unaided three-minute explanation",
        body: briefs.interview.explanation
          ? `Unaided, three minutes: ${briefs.interview.explanation}. No notes and no hints.`
          : "No unaided explanation is recorded; the page cannot show that I explained it myself.",
      },
      {
        heading: "An adverse case",
        body: briefs.interview.adverseCase
          ? `${briefs.interview.adverseCase}. A recommendation that has not met one is untested.`
          : "No adverse case is recorded; name the first contrary case.",
      },
      {
        heading: "One question for the employer",
        body: briefs.interview.employerQuestion || "No question is recorded; ask one whose answer would change the recommendation.",
      },
      {
        heading: "Simulated recommendation and prior achievement",
        body:
          `${CLAIM_CLASSES.simulated}: the recommendation on this page is built from the model; it is not work I delivered. ` +
          `${CLAIM_CLASSES.prior}: ` +
          (briefs.interview.priorAchievement
            ? `${briefs.interview.priorAchievement}. I did that before this case; the app did not produce it.`
            : "none recorded here."),
      },
      {
        heading: "What this page does not claim",
        body:
          "Never attribute a job outcome to this app: submission, invitation, interview and offer are " +
          "separate dated events, and their order is not evidence of cause. No response and " +
          "unobserved outcomes stay on the record and support no claim.",
      },
      claimsSection(facts),
      {
        heading: "Assumption and source",
        body:
          withheld.has("assumptions")
            ? "Withheld: the capacity, the rate and the list of open numeric inputs belong to the " +
              "modeled result. A source saying approval is required still does not establish paid demand."
            : `${capacityText} available ${facts.minutesLabel}; ${rateText}; ` +
              `${facts.assumptions.length > 0 ? facts.assumptions.join("; ") : "every numeric input is present"}. ` +
              "A source saying approval is required does not establish paid demand.",
      },
      { heading: "Open conditions", body: gaps(facts) },
    ];
  }

  const sensitivity = comparisonSection(facts, numbersHidden);
  if (sensitivity) {
    // Next to the open conditions when the document has them, else at the end.
    const at = sections.findIndex((section) => section.heading === "Open conditions");
    if (at >= 0) sections.splice(at, 0, sensitivity);
    else sections.push(sensitivity);
  }
  // The reviewed selection is inserted here, once, for the audience it belongs
  // to: a page composed before this point cannot have carried another audience's
  // selection.
  const atSelection = sections.findIndex((section) => section.heading === "Open conditions");
  const selected = selectionSections(kind);
  if (selected.length > 0) {
    if (atSelection >= 0) sections.splice(atSelection + 1, 0, ...selected);
    else sections.push(...selected);
  }

  const wordCount = [title, stamp, ...sections.map((section) => `${section.heading} ${section.body}`)]
    .join(" ")
    .split(/\s+/)
    .filter(Boolean).length;
  const prompts: string[] = [];
  if (facts.titleTooLong) prompts.push("shorten the branch title to 60 characters or fewer");
  if (wordCount > WORD_BUDGET) {
    prompts.push(`shorten the page from ${wordCount} to about ${WORD_BUDGET} words`);
  }
  return {
    kind,
    title,
    // The label leads the subtitle: the preview, the print sheet and the Markdown all
    // print the subtitle, so no destination can drop it.
    subtitle: facts.synthetic ? `${SYNTHETIC_LABEL} · ${stamp}` : stamp,
    ...(facts.synthetic ? { synthetic: true as const } : {}),
    sections,
    printPrompt:
      prompts.length > 0
        ? `Before printing: ${prompts.join("; ")}. The drawer keeps the long text; the page does not.`
        : null,
    wordCount,
  };
}

export function documentMarkdown(doc: DocumentView): string {
  return [
    `# ${doc.title}`,
    "",
    ...(doc.synthetic ? [`> **${SYNTHETIC_LABEL}.** ${SYNTHETIC_NOTE}`, ""] : []),
    `_${doc.subtitle}_`,
    "",
    ...doc.sections.flatMap((section) => [`## ${section.heading}`, "", section.body, ""]),
  ].join("\n");
}