import type { GraphPayload } from "./snapshot";

type Role = "Clerk" | "Reviewer" | null;
export type WalkPoolNames = ReadonlyMap<string, { alias: string; role: Role }>;

function uniqueRole(titles: readonly string[], index: number): Role {
  const title = titles[index];
  if (title !== "Clerk time" && title !== "Reviewer time") return null;
  if (titles.indexOf(title) !== titles.lastIndexOf(title)) return null;
  return title === "Clerk time" ? "Clerk" : "Reviewer";
}

/** Current controls own the numbering. The saved baseline uses the same
 * physical pool aliases even if its cards were laid out in another order. */
export function ordinaryWalkPools(current: GraphPayload, before?: GraphPayload): WalkPoolNames {
  const currentPools = current.nodes.filter(n => n.data.family === "constraint");
  const beforePools = before?.nodes.filter(n => n.data.family === "constraint") ?? [];
  const poolKey = (n: GraphPayload["nodes"][number]) => n.data.resourceId ?? n.id;
  // Match the ordinary compilers' resource traversal when adding baseline-only
  // pools: routed orders by identifier, serial uses existing array order.
  if (before?.nodes.some(n => n.data.family === "decision")) {
    beforePools.sort((a, b) => poolKey(a) < poolKey(b) ? -1 : poolKey(a) > poolKey(b) ? 1 : 0);
  }
  const names = new Map<string, { alias: string; role: Role }>();
  const add = (key: string, role: Role) => {
    if (!names.has(key)) names.set(key, { alias: "p" + (names.size + 1), role });
  };
  const titles = currentPools.map(n => n.data.title);
  currentPools.forEach((n, index) => add(poolKey(n), uniqueRole(titles, index)));
  beforePools.forEach(n => add(poolKey(n), null));
  return names;
}
