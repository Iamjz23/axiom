import type { IntentPath } from "./intent";
import type { ScenarioPack } from "./packs/manifest";

/**
 * Three entry points (handbook section 3, UX-01).
 *
 * A newcomer arrives with one of three things: a role they want to understand,
 * an operation that is going wrong, or a business they are considering. Each
 * route asks for a different first input, writes its own intent path and offers
 * the catalogue that fits it, so "profit" never becomes the default purpose.
 */

export type EntryRoute = "role" | "operation" | "business";

export type EntryRouteSpec = {
  id: EntryRoute;
  /** The wording on the route button, shared with the intent path label. */
  label: string;
  /** The intent path this route writes (UX-01): role, workflow or offer. */
  intentPath: IntentPath;
  /** One line: what a reader gets from choosing this route. */
  promise: string;
  /** What the route asks for first. */
  prompt: string;
  /** The example of a good first answer. */
  hint: string;
};

export const ENTRY_ROUTES: EntryRouteSpec[] = [
  {
    id: "role",
    label: "Understand a role",
    intentPath: "role",
    promise: "You will describe the decision this role owns and the artifact it hands over.",
    prompt: "Start with a dated posting and one sample artifact.",
    hint: "Ask what this person decides, what they hand over, and who accepts it. A posted responsibility can justify a role on the map; a local time or defect rate needs its own evidence.",
  },
  {
    id: "operation",
    label: "Fix a workflow",
    intentPath: "workflow",
    promise: "You will name the release condition this workflow fails and the record that shows it.",
    prompt: "Start with a delayed, rejected or reworked case.",
    hint: "Ask for its release condition, first observed failure, relevant timestamps and owner. These are internal services: the unit is completed cases, not revenue.",
  },
  {
    id: "business",
    label: "Test an offer",
    intentPath: "offer",
    promise: "You will find the buyer, the transaction unit and the cost that moves with volume.",
    prompt: "Start with a paying party, an offer and one transaction unit.",
    hint: "Ask who incurs cost, when someone gets paid, which costs move with volume, and what would make the buyer decline. A workflow that saves labor still needs an accountable buyer.",
  },
];

export function routeSpec(route: EntryRoute): EntryRouteSpec {
  return ENTRY_ROUTES.find((entry) => entry.id === route) ?? ENTRY_ROUTES[0];
}

/**
 * The catalogue for a route.
 *
 * A route decides what leads, not what exists: section 3 asks the start screen to
 * surface both a fixed-fee service and an internal workflow near the top, so
 * hiding one half of the catalogue would defeat the point. An operation puts the
 * internal services first, a business puts the priced cases first, and a role
 * keeps the catalogue in its own order and puts the source form above it.
 */
export function packsForRoute(route: EntryRoute, packs: ScenarioPack[]): ScenarioPack[] {
  if (route === "role") return packs;
  const internal = (pack: ScenarioPack) => pack.mainMetric.kind !== "contribution";
  const first = packs.filter((pack) => (route === "operation" ? internal(pack) : !internal(pack)));
  const rest = packs.filter((pack) => (route === "operation" ? !internal(pack) : internal(pack)));
  return [...first, ...rest];
}
