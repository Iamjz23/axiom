import { ENGINE_VERSION } from "../engine/simulate.mjs";
import { formatMinutes, formatMoney, statusLabel } from "./format";
import type { Projection } from "./project";
import type { BoardNode, PilotOffer } from "./types";

export type DocumentKind = "interview" | "pilot";

export type DocumentFacts = {
  title: string;
  route: string;
  requestedUnits: number;
  unitPrice: string;
  status: string;
  served: number | null;
  contribution: string;
  minutes: string;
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
  outcome: string;
  bottlenecks: string[];
  improvement: string | null;
  pilot: PilotOffer | null;
  claims: Array<{ title: string; review: string }>;
  assumptions: string[];
  titleTooLong: boolean;
  actualCashCents: number | null;
  assumedBenefitCents: number | null;
  measuredResultCents: number | null;
};

export type DocumentSection = { heading: string; body: string };
export type DocumentView = {
  kind: DocumentKind;
  title: string;
  subtitle: string;
  sections: DocumentSection[];
  /** A pre-print edit prompt, shown in the drawer and never printed. */
  printPrompt: string | null;
  wordCount: number;
};

const TITLE_LIMIT = 60;
const WORD_BUDGET = 325;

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
  revision?: number;
  draft?: boolean;
  selection?: { claims: string[]; questions: string[] } | null;
  branch?: string;
  timeBasis?: string;
  evidenceCutoff?: string;
}): DocumentFacts {
  const result = input.projection.result;
  const feasible = result?.feasible ?? null;
  const demand = input.nodes.find((node) => node.data.family === "demand");
  const evidence = input.nodes.filter((node) => node.data.family === "evidence");
  const processes = input.nodes.filter((node) => node.data.family === "process");
  const pool = input.nodes.find((node) => node.data.family === "constraint");
  const economics = input.nodes.find((node) => node.data.family === "economics");
  const currency = economics?.data.currency === "USD" ? "USD" : "CAD";
  const privateSources = input.privateSources ?? 0;
  const privateLogs = input.privateLogs ?? 0;
  const pilot = economics?.data.pilotOffer ?? null;
  const claims = evidence.map((node) => ({
    title: node.data.title,
    review: node.data.review ?? "assumed",
  }));
  const assumptions: string[] = [];
  if (typeof demand?.data.unitPriceCents !== "number") assumptions.push("selling price unknown");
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
    unitPrice: formatMoney(demand?.data.unitPriceCents ?? null, currency),
    status: result ? statusLabel(result.requested.status) : "not computed",
    served: feasible?.units ?? null,
    contribution: formatMoney(feasible?.profitCents ?? null, result?.currency ?? "CAD"),
    minutes: formatMinutes(feasible?.pools[0]?.usedTicks),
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
    engineVersion: ENGINE_VERSION,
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
    restricted: privateSources > 0 || privateLogs > 0,
    revision: input.revision ?? 0,
    draft: input.draft ?? false,
    selection: input.selection ?? null,
    branch: input.branch ?? "this branch",
    timeBasis: input.timeBasis ?? "one week",
    evidenceCutoff: input.evidenceCutoff ?? "no source yet",
    payer: demand?.data.actor ?? "unknown",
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
    date:
      input.date ??
      new Date().toLocaleDateString("en-CA", {
        year: "numeric",
        month: "long",
        day: "numeric",
      }),
  };
}

function gaps(facts: DocumentFacts): string {
  const notes: string[] = [];
  if (facts.restricted) {
    notes.push(
      `the numeric result is withheld because ${facts.privateSources} private source(s) and ${facts.privateLogs} private observation(s) exist; export a shareable version first`,
    );
  }
  if (facts.evidenceContradicted > 0) {
    notes.push(
      `${facts.evidenceContradicted} claim(s) are contradicted by a recorded observation; the recommendation reopens until the claim is resolved`,
    );
  }
  if (facts.unitPrice === "unknown") notes.push("the selling price is unknown");
  if (facts.evidenceSupported === 0) {
    notes.push(`no claim is supported by a reviewer (${facts.evidenceTotal} evidence cards)`);
  }
  if (facts.unknownGates.length > 0) notes.push(`unresolved gates: ${facts.unknownGates.join(", ")}`);
  if (facts.failedGates.length > 0) notes.push(`failed gates: ${facts.failedGates.join(", ")}`);
  return notes.length
    ? `Open: ${notes.join("; ")}. These are decision limits, not footnotes.`
    : "No unresolved gate on this revision; the synthetic volume is still unmeasured in the field.";
}

function claimsSection(facts: DocumentFacts): DocumentSection {
  return {
    heading: "Claims and review decisions",
    body:
      facts.claims.length > 0
        ? facts.claims.map((claim) => `${claim.title} (${claim.review})`).join("; ")
        : "No claim is recorded on this branch yet.",
  };
}

/**
 * One pure selector for both documents. It owns units, period, assumptions and
 * source scope; a model may later suggest which permitted IDs to show, but it
 * cannot write a number here.
 */
export function buildDocument(kind: DocumentKind, facts: DocumentFacts): DocumentView {
  const servedText = facts.restricted ? "withheld" : String(facts.served ?? "unknown");
  const contributionText = facts.restricted ? "withheld" : facts.contribution;
  const minutesText = facts.restricted ? "withheld" : facts.minutes;
  const priceText = facts.restricted ? "withheld" : facts.unitPrice;
  const capacityText = facts.restricted ? "withheld" : facts.capacityMinutes;
  const rateText = facts.restricted ? "withheld" : facts.ratePerHour;
  const lead =
    `${servedText} served of ${facts.requestedUnits} requested · ` +
    `${contributionText} modeled ${facts.currency} contribution · ` +
    `${minutesText} operator minutes.`;
  const promise =
    `Promise ${facts.promisedDays ?? "unknown"} days against a buyer deadline of ` +
    `${facts.buyerMaxDays ?? "unknown"} days; the deadline gate is separate from the contribution.`;
  const revisionLine = `revision ${facts.revision}${facts.draft ? " · LOCAL DRAFT (not saved)" : ""}`;
  const stamp =
    `${facts.date} · ${facts.branch} · ${revisionLine} · ${facts.currency} · ` +
    `${facts.timeBasis} · evidence to ${facts.evidenceCutoff} · engine ${facts.engineVersion}`;
  const selectionSection = facts.selection &&
  (facts.selection.claims.length > 0 || facts.selection.questions.length > 0)
    ? [
        {
          heading: "Selected evidence and questions",
          body:
            `Claims: ${facts.selection.claims.join("; ") || "none"}. ` +
            `Questions: ${facts.selection.questions.join("; ") || "none"}.`,
        },
      ]
    : [];
  const pilot = facts.pilot;
  const pilotFee = facts.feeCents === null ? "Fee to agree" : formatMoney(facts.feeCents, facts.currency);
  const bottlenecks =
    facts.bottlenecks.length > 0
      ? facts.bottlenecks.join("; ")
      : "No overloaded or measured pool on this revision.";

  let sections: DocumentSection[];
  let title: string;
  if (kind === "pilot") {
    title = `Paid pilot proposal — ${facts.title}`;
    sections = [
      {
        heading: "Buyer and problem",
        body:
          `${facts.payer} decides whether “${facts.title}” is worth a bounded test. ` +
          `The purchased outcome is ${facts.outcome}. The test asks whether enough recent, ` +
          "compatible, approved requests could accept the same promise.",
      },
      {
        heading: "Scope and price",
        body:
          `Deliverable: ${pilot?.deliverable || "one two-hour remote diagnostic replaying both routes on the owner's own redacted orders"}. ` +
          `Duration: ${pilot?.duration || "one session, one week of replay"}. ` +
          `Owner inputs: ${pilot?.ownerInputs || "redacted orders, approval rules and the current promise"}. ` +
          `Fee: ${pilotFee}. Payment trigger: ${pilot?.paymentTrigger || "not agreed"}. ` +
          "The fee is a proposed price for time; buyer acceptance is unknown.",
      },
      {
        heading: "Baseline and candidate",
        body:
          `${lead} At this revision the ${facts.route} route is ${facts.status.toLowerCase()}. ` +
          "The difference matters only if the buyers accept the same promise and the same quality floor.",
      },
      {
        heading: "Measurement and minimum success",
        body:
          `Count every sampled request and record which fail stock, approval, price or deadline. ` +
          `Minimum success rule: ${pilot?.successRule || "not agreed"}. ` +
          "Record operator minutes including setup and exception handling.",
      },
      {
        heading: "Stop and handback",
        body:
          `Stop if the necessary approvals or timestamps are missing (${pilot?.stopRule || "define the stop rule before the run"}). ` +
          `Rollback: ${pilot?.rollback || "restore ordinary scheduling"}. This replay changes zero live orders.`,
      },
      {
        heading: "Money in separate fields",
        body:
          `Modeled result: ${contributionText}. ` +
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
      ...selectionSection,
    ];
  } else {
    title = `Interview card — ${facts.title}`;
    sections = [
      {
        heading: "Decision",
        body:
          `Can this route quote ${facts.requestedUnits} compatible requests this week at ` +
          `${priceText} each, on the ${facts.route} route, without promising a date it cannot keep?`,
      },
      {
        heading: "Employer and role",
        body:
          `Decision owner: ${facts.payer}. Steps: ${facts.processTitles.join(" → ") || "no process step saved"}. ` +
          `The route produces ${facts.outcome}.`,
      },
      {
        heading: "What the job produces",
        body:
          "An output a buyer can accept and a team can deliver. The owner checks the specification " +
          "and flags price, delivery and availability problems before release.",
      },
      {
        heading: "Handoffs",
        body:
          facts.processTitles.length > 0
            ? facts.processTitles.join(" → ")
            : "No process step has been saved yet; the route is still a hypothesis.",
      },
      { heading: "What I found", body: `${lead} ${promise}` },
      { heading: "Payer and purchased outcome", body: `${facts.payer} pays for ${facts.outcome}.` },
      { heading: "Bottlenecks", body: bottlenecks },
      {
        heading: "One improvement and trade-off",
        body: facts.improvement ?? "No candidate proposal is recorded on this branch yet.",
      },
      {
        heading: "Three questions for the operator",
        body:
          "Which missing specification most often forces a requote? Who can release a changed proof " +
          "after the cutoff? When a small job is refused, can you see whether the buyer paid elsewhere or abandoned it?",
      },
      {
        heading: "Work sample",
        body:
          "Three fictional quote decisions, two modeled volumes and a rush request held pending stock " +
          "confirmation. I can walk through one and change a constraint live.",
      },
      claimsSection(facts),
      {
        heading: "Assumption and source",
        body:
          `${capacityText} available operator minutes; ${rateText}; ` +
          `${facts.assumptions.length > 0 ? facts.assumptions.join("; ") : "every numeric input is present"}. ` +
          "A source saying approval is required does not establish paid volume.",
      },
      { heading: "Open conditions", body: gaps(facts) },
      ...selectionSection,
    ];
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
    subtitle: stamp,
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
    `_${doc.subtitle}_`,
    "",
    ...doc.sections.flatMap((section) => [`## ${section.heading}`, "", section.body, ""]),
  ].join("\n");
}
