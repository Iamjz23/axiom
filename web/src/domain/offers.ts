import type { OfferShape, PilotOffer } from "./types";

/**
 * Commercial offers (handbook M4.3).
 *
 * Three offer shapes can be compared only under the same payer and the same paid
 * outcome. A different payer or paid unit is a separate buyer experiment, not a
 * row in the same table. An offer names the buyer, their alternative, the
 * switching cost, the purchase authority, the quoted scope and the question whose
 * answer would kill it. A proposed fee is a proposal: it adds nothing to the
 * collections the model records.
 */
export const OFFER_SHAPES: Array<{
  id: OfferShape;
  label: string;
  deliverable: string;
  feeCents: number | null;
}> = [
  {
    id: "diagnostic",
    label: "Fixed diagnostic engagement",
    deliverable: "A dated diagnosis of the release queue and its binding constraint.",
    feeCents: 250_000,
  },
  {
    id: "workflow_fix",
    label: "Paid workflow fix",
    deliverable: "A changed release route with its gate, owner and rollback recorded.",
    feeCents: 600_000,
  },
  {
    id: "recurring",
    label: "Recurring product",
    deliverable: "A weekly refreshed comparison and release decision, paid monthly.",
    feeCents: 90_000,
  },
];

export type OfferBranch = {
  payer: string;
  paidOutcome: string;
};

export type OfferComparison = {
  comparable: Array<{ shape: OfferShape; offer: PilotOffer }>;
  separate: Array<{ shape: OfferShape; offer: PilotOffer; reason: string }>;
  problems: Array<{ shape: OfferShape; problems: string[] }>;
};

/** A term states something: a name of two characters, or a sentence of twelve. */
const MIN_TERM_CHARS = 12;
const MIN_NAME_CHARS = 2;
const PLACEHOLDERS = new Set(["tbd", "tba", "n/a", "na", "none", "unknown", "todo", "xxx", "???", "-", "..."]);

const REQUIRED: Array<[keyof PilotOffer, string, number]> = [
  ["buyer", "who pays", MIN_NAME_CHARS],
  ["buyerAlternative", "what the buyer would otherwise do", MIN_TERM_CHARS],
  ["switchingCost", "what switching costs them", MIN_TERM_CHARS],
  ["purchaseAuthority", "who can authorize the purchase", MIN_TERM_CHARS],
  ["quotedScope", "the quoted scope", MIN_TERM_CHARS],
  ["killQuestion", "the question whose answer would kill the offer", MIN_TERM_CHARS],
];

function statesTerm(value: unknown, minChars: number): boolean {
  if (typeof value !== "string") return false;
  const text = value.trim().replace(/\s+/g, " ");
  return text.length >= minChars && !PLACEHOLDERS.has(text.toLowerCase());
}

export function offerProblems(offer: PilotOffer): string[] {
  const problems: string[] = [];
  for (const [field, label, minChars] of REQUIRED) {
    const value = offer[field];
    if (!statesTerm(value, minChars)) problems.push("Name " + label + ".");
  }
  if (typeof offer.killQuestion === "string" && statesTerm(offer.killQuestion, MIN_TERM_CHARS) && !offer.killQuestion.includes("?")) {
    problems.push("Phrase the kill question as a question.");
  }
  if (offer.feeCents !== null && (!Number.isInteger(offer.feeCents) || offer.feeCents < 0)) {
    problems.push("A fee must be a whole, non-negative number or left to agree.");
  }
  return problems;
}

export function branchOfferContext(nodes: Array<{ data: { family: string; actor?: string; outcomeDefinition?: string; unitOfWork?: string } }>): OfferBranch {
  const demand = nodes.find((node) => node.data.family === "demand");
  return {
    payer: demand?.data.actor?.trim() || "the buyer",
    paidOutcome:
      demand?.data.outcomeDefinition?.trim() ||
      demand?.data.unitOfWork?.trim() ||
      "the recorded unit of work",
  };
}

export function compareOffers(branch: OfferBranch, offers: PilotOffer[]): OfferComparison {
  const comparable: OfferComparison["comparable"] = [];
  const separate: OfferComparison["separate"] = [];
  const problems: OfferComparison["problems"] = [];
  for (const offer of offers) {
    const shape = offer.shape ?? "workflow_fix";
    const issues = offerProblems(offer);
    if (issues.length > 0) problems.push({ shape, problems: issues });
    const payer = offer.payer?.trim() || branch.payer;
    const outcome = offer.paidOutcome?.trim() || branch.paidOutcome;
    if (payer !== branch.payer) {
      separate.push({
        shape,
        offer,
        reason: "a different payer (" + payer + ") needs a separate buyer experiment",
      });
      continue;
    }
    if (outcome !== branch.paidOutcome) {
      separate.push({
        shape,
        offer,
        reason: "a different paid outcome (" + outcome + ") needs a separate buyer experiment",
      });
      continue;
    }
    comparable.push({ shape, offer });
  }
  return { comparable, separate, problems };
}

/** The three shapes seeded from the branch's own offer, never another project's. */
export function seedOfferOptions(base: PilotOffer): PilotOffer[] {
  return OFFER_SHAPES.map((shape) => ({
    ...base,
    shape: shape.id,
    deliverable: base.deliverable || shape.deliverable,
    feeCents: base.feeCents ?? shape.feeCents,
    buyer: base.buyer ?? "",
    buyerAlternative: base.buyerAlternative ?? "",
    switchingCost: base.switchingCost ?? "",
    purchaseAuthority: base.purchaseAuthority ?? "",
    quotedScope: base.quotedScope ?? shape.deliverable,
    killQuestion: base.killQuestion ?? "",
  }));
}

export function offerSummary(offer: PilotOffer): string {
  const shape = OFFER_SHAPES.find((entry) => entry.id === offer.shape);
  const fee = offer.feeCents === null ? "fee to agree" : (offer.feeCents / 100).toFixed(0) + " quoted";
  return (shape?.label ?? "Offer") + " · " + fee + " · " + (offer.quotedScope || "scope unstated");
}
