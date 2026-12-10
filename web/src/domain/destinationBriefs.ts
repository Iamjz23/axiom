import type {
  BoardNode,
  DestinationBriefs,
  InterviewBrief,
  PilotBrief,
  ProductBrief,
} from "./types";

/**
 * W7b / D-69: the destination briefs and the claim-class wording every page
 * carries. A brief is edited once, on the demand card, and the same reviewed text
 * feeds the page for its audience; an empty field is printed as a named gap.
 *
 * The wording is the point, not decoration:
 *  - a vertical product is a template with an envelope, not a demo that pretends
 *    to be a paying account;
 *  - an interview page shows a *simulated recommendation*, separate from a prior
 *    achievement, and never turns an offer into evidence that the app caused it;
 *  - a pilot page asks for a time-bounded paid pilot or a clear decline, and a
 *    decline or silence is an answer, not a missing success.
 */

export const EMPTY_PILOT_BRIEF: PilotBrief = {
  exclusions: "",
  ordinaryCase: "",
  heldCase: "",
  approver: "",
  timeBound: "",
  declineAsk: "",
};

export const EMPTY_PRODUCT_BRIEF: ProductBrief = {
  version: "",
  reviewedBy: "",
  reviewedOn: "",
  applicability: "",
  operatorRole: "",
  localMeasurements: "",
  unsupportedCases: "",
  setupEffort: "",
  failureModes: "",
  overrides: "",
};

export const EMPTY_INTERVIEW_BRIEF: InterviewBrief = {
  postingTitle: "",
  postingDated: "",
  publication: "",
  sample: "",
  explanation: "",
  adverseCase: "",
  employerQuestion: "",
  priorAchievement: "",
};

export const EMPTY_BRIEFS: DestinationBriefs = {
  pilot: EMPTY_PILOT_BRIEF,
  product: EMPTY_PRODUCT_BRIEF,
  interview: EMPTY_INTERVIEW_BRIEF,
};

/** The three claim classes a destination page is allowed to use. */
export const CLAIM_CLASSES = {
  simulated: "Simulated recommendation",
  prior: "Prior achievement",
  observed: "Observed record",
  declined: "Declined",
  noResponse: "No response",
  unobserved: "Unobserved",
} as const;

export const FORK_RULE =
  "A fork, demo or rehearsal is not a paying account. Only an independent deployment " +
  "with the buyer's own receipt counts; a rehearsal is listed apart and counted nowhere.";

export const TEMPLATE_ASSUMPTION_RULE =
  "Assumptions are named as assumptions: every price, minute and contribution on this page comes " +
  "from this branch's model, and it stays an assumption for another buyer until that deployment " +
  "measures it locally.";

export const NO_ATTRIBUTION_RULE =
  "Never attribute a job outcome to this app. A submission, invitation, interview and offer " +
  "are logged as separate events; their order is not evidence that this page caused any of " +
  "them. Only the interviewer's own feedback can say what the artifact contributed.";

export const DECLINE_IS_AN_ANSWER =
  "A decline or a silence is an answer, not a missing success. It is logged with its own date " +
  "and is never reported as a pilot that started.";

function text(value: unknown, limit = 1000): string {
  return typeof value === "string" ? value.trim().slice(0, limit) : "";
}

function keep<T extends Record<string, string>>(base: T, raw: unknown): T {
  const source = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const next: Record<string, string> = {};
  for (const key of Object.keys(base)) next[key] = text(source[key]);
  return next as T;
}

/**
 * The briefs for this board. A saved graph from before W7b has none, and that is
 * a set of named gaps, not an error.
 */
export function briefsFrom(nodes: BoardNode[]): DestinationBriefs {
  const demand = nodes.find((node) => node.data.family === "demand");
  const raw = (demand?.data.destinationBriefs ?? {}) as Partial<DestinationBriefs>;
  return {
    pilot: keep(EMPTY_PILOT_BRIEF, raw.pilot),
    product: keep(EMPTY_PRODUCT_BRIEF, raw.product),
    interview: keep(EMPTY_INTERVIEW_BRIEF, raw.interview),
  };
}

/** The dated posting is the one thing an interview page cannot infer. */
export function postingLine(brief: InterviewBrief): string {
  if (!brief.postingTitle) {
    return "No dated posting is recorded. A role in general is not a posting: save the title and the date it was published.";
  }
  const date = brief.postingDated || "undated";
  const publication = brief.publication ? ` (${brief.publication})` : "";
  return `${brief.postingTitle}${publication} · dated ${date}.`;
}