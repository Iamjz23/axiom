import { ENGINE_VERSION } from "../engine/simulate.mjs";
import { formatMinutes, formatMoney, statusLabel } from "./format";
import type { Projection } from "./project";
import type { BoardNode } from "./types";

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
  failedGates: string[];
  unknownGates: string[];
  feeCents: number | null;
  date: string;
  engineVersion: string;
};

export type DocumentSection = { heading: string; body: string };
export type DocumentView = {
  kind: DocumentKind;
  title: string;
  subtitle: string;
  sections: DocumentSection[];
};

export function factsFrom(input: {
  title: string;
  route: string;
  requestedUnits: number;
  nodes: BoardNode[];
  projection: Projection;
  feeCents: number | null;
  date?: string;
}): DocumentFacts {
  const result = input.projection.result;
  const feasible = result?.feasible ?? null;
  const demand = input.nodes.find((node) => node.data.family === "demand");
  const evidence = input.nodes.filter((node) => node.data.family === "evidence");
  return {
    title: input.title,
    route: input.route,
    requestedUnits: input.requestedUnits,
    unitPrice: formatMoney(demand?.data.unitPriceCents ?? null, "CAD"),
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
    failedGates: result?.requested.failedGates ?? [],
    unknownGates: result?.requested.unknownGates ?? [],
    feeCents: input.feeCents,
    engineVersion: ENGINE_VERSION,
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

/**
 * One pure selector for both documents. It owns units, period, assumptions and
 * source scope; a model may later suggest which permitted IDs to show, but it
 * cannot write a number here.
 */
export function buildDocument(kind: DocumentKind, facts: DocumentFacts): DocumentView {
  const lead =
    `${facts.served ?? "unknown"} served of ${facts.requestedUnits} requested · ` +
    `${facts.contribution} modeled ${facts.currency} contribution · ` +
    `${facts.minutes} operator minutes.`;
  const promise =
    `Promise ${facts.promisedDays ?? "unknown"} days against a buyer deadline of ` +
    `${facts.buyerMaxDays ?? "unknown"} days; the deadline gate is separate from the contribution.`;

  if (kind === "pilot") {
    return {
      kind,
      title: `Paid pilot proposal — ${facts.title}`,
      subtitle: `${facts.date} · fixed-fee remote replay · illustrative draft · engine ${facts.engineVersion}`,
      sections: [
        {
          heading: "Buyer and decision",
          body:
            "For the shop owner deciding whether to reserve a weekly pooled production slot. " +
            "The test asks whether enough recent, compatible, approved orders could wait for the pooled cutoff.",
        },
        {
          heading: "Scope and price",
          body:
            `One two-hour remote diagnostic, replaying both routes on the owner's own redacted orders. ` +
            `Fee: ${facts.feeCents === null ? "Fee to agree" : formatMoney(facts.feeCents, facts.currency)}. ` +
            "The fee is a proposed price for time; buyer acceptance is unknown.",
        },
        {
          heading: "Why test",
          body:
            `${lead} At this revision the ${facts.route} route is ${facts.status.toLowerCase()}. ` +
            "The difference matters only if the buyers accept the same promise and the same quality floor.",
        },
        {
          heading: "Measurement and decision",
          body:
            "Count every sampled request and record which fail stock, approval, price or deadline. " +
            "Record operator minutes including setup and exception handling. Advance only if measured " +
            "eligible volume within a common cutoff supports a positive incremental contribution and proof approval remains intact.",
        },
        {
          heading: "Stop and handback",
          body:
            "Stop if the necessary approvals or timestamps are missing. Return the evidence gaps and restore " +
            "ordinary scheduling. This replay changes zero live orders.",
        },
        { heading: "Open conditions", body: gaps(facts) },
      ],
    };
  }

  return {
    kind: "interview",
    title: `Interview card — ${facts.title}`,
    subtitle: `${facts.date} · independent practice case · synthetic weekly shop contribution before unmodeled overhead · engine ${facts.engineVersion}`,
    sections: [
      {
        heading: "Decision",
        body:
          `Can the shop quote ${facts.requestedUnits} compatible shelf-label orders this week at ` +
          `${facts.unitPrice} each, on the ${facts.route} route, without promising a date it cannot keep?`,
      },
      {
        heading: "What the job produces",
        body:
          "A quote a buyer can accept and a production team can fulfill. The estimator checks the " +
          "specification and flags price, delivery and minimum-order problems before release.",
      },
      {
        heading: "Handoffs",
        body:
          "Buyer supplies quantity, stock, deadline and artwork → intake checks the brief → buyer " +
          "approves a proof revision → production reserves a slot and prints → packer releases the order.",
      },
      { heading: "What I found", body: `${lead} ${promise}` },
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
      {
        heading: "Assumption and source",
        body:
          "100 spare operator minutes; CAD 45/hour; materials per the training fixture. All inputs " +
          "are synthetic. A source saying approval is required does not establish paid volume.",
      },
      { heading: "Open conditions", body: gaps(facts) },
    ],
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
