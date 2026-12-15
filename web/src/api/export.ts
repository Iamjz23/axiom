import { classifyPair } from "../domain/comparisonBoundary";
import type { GraphPayload } from "../domain/snapshot";
import type { StudioMeta } from "../domain/studio";
import { ApiError } from "./client";

export type WalkBoard = { graph: GraphPayload; meta: StudioMeta | null };
export type WalkSnapshot = {
  version: 1 | 2;
  current: WalkBoard;
  before: WalkBoard | null;
  comparison: "matched" | "unpaired" | "stale";
  synthetic: boolean;
};
export type WalkFormat = "battle_card" | "simulator" | "bundle";
export type PreparedWalk = {
  base_rev: number;
  format: WalkFormat;
  token: string;
  generation_id: string;
  expires_at: string;
  snapshot: WalkSnapshot;
};
type ReleasedWalk = { base_rev: number; format: WalkFormat; released: true };

const owners = new WeakMap<PreparedWalk, string>();
const invalid = () => new ApiError(409, "export_stale", "Export changed. Prepare a fresh copy.");
const expired = () => new ApiError(409, "export_expired", "Export expired. Prepare a fresh copy.");

function freeze(value: unknown): void {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) freeze(nested);
    Object.freeze(value);
  }
}

export function checkWalk(snapshot: WalkSnapshot) {
  const versions = snapshot?.version === 2 ? [3, 4] : [1, 2];
  const board = (b: WalkBoard | null) => b && versions.includes(b.graph?.schema_version) &&
    Array.isArray(b.graph.nodes) && b.graph.nodes.length && Array.isArray(b.graph.edges);
  if (![1, 2].includes(snapshot?.version) || !board(snapshot.current) || typeof snapshot.synthetic !== "boolean" ||
    !["matched", "unpaired", "stale"].includes(snapshot.comparison) ||
    (snapshot.version === 2 && snapshot.before &&
      snapshot.before.graph?.schema_version !== snapshot.current.graph.schema_version) ||
    (snapshot.comparison === "matched" ? !board(snapshot.before) : snapshot.before !== null)) throw invalid();
  // The issuer checks the original terms before anonymizing. Never trust a
  // "matched" flag over a visible mismatch, or pair by re-aliased ordinals.
  if (snapshot.before &&
      classifyPair(snapshot.before.graph, snapshot.current.graph, "portable").level !== "matched") throw invalid();
}

async function request(branch: string, rev: number, format: WalkFormat, version: 1 | 2, ticket?: PreparedWalk) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(branch) || !Number.isSafeInteger(rev) || rev < 0 ||
      ![1, 2].includes(version) || !["battle_card", "simulator", "bundle"].includes(format)) throw invalid();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const path = "/api/branches/" + branch + "/studio-export/" + (ticket ? "release" : "prepare");
    const response = await fetch(path, {
      method: "POST", cache: "no-store", credentials: "same-origin", redirect: "error", signal: controller.signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        base_rev: rev, format, ...(version === 2 ? { snapshot_version: 2 } : {}),
        ...(ticket ? { token: ticket.token, generation_id: ticket.generation_id } : {}),
      }),
    });
    const data = await response.json();
    if (controller.signal.aborted) throw invalid();
    if (!response.ok) {
      const code = ["export_blocked", "export_stale", "export_expired", "revision_conflict"].includes(data?.code)
        ? data.code : "export_failed";
      const targets = ["sources", "field", "claims", "review"].filter((t) =>
        Array.isArray(data?.details?.targets) && data.details.targets.includes(t));
      throw new ApiError(response.status, code, "The export could not be authorized.", { details: { targets } });
    }
    if (data?.base_rev !== rev || data?.format !== format) throw invalid();
    return data;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(0, "export_failed", "Cannot verify export permission. Try again.");
  } finally {
    clearTimeout(timer);
  }
}

/** Only this server projection reaches either compiler. Never build from a live store,
 * or let one compiler alter the packet the other one sees in a bundle. */
export async function prepareWalk(branch: string, rev: number, format: WalkFormat, version: 1 | 2 = 1): Promise<PreparedWalk> {
  const ticket: PreparedWalk = await request(branch, rev, format, version);
  checkWalk(ticket.snapshot);
  if (ticket.snapshot.version !== version) throw invalid();
  if (![ticket.generation_id, ticket.token].every((s) => typeof s === "string" && s.trim() && s.length <= 1024) ||
    typeof ticket.expires_at !== "string" || !ticket.expires_at.endsWith("Z") ||
    !Number.isFinite(Date.parse(ticket.expires_at))) throw invalid();
  if (Date.parse(ticket.expires_at) <= Date.now()) throw expired();
  freeze(ticket);
  owners.set(ticket, branch);
  return ticket;
}

/** Consume once before awaiting the network. The server rechecks the generation
 * and all privacy decisions; even a lost response requires a new preparation. */
export async function releaseWalk(
  branch: string, rev: number, format: WalkFormat, ticket: PreparedWalk,
): Promise<ReleasedWalk> {
  if (owners.get(ticket) !== branch || ticket.base_rev !== rev || ticket.format !== format) throw invalid();
  owners.delete(ticket);
  if (Date.parse(ticket.expires_at) <= Date.now()) throw expired();
  const data = await request(branch, rev, format, ticket.snapshot.version, ticket);
  if (data.released !== true) throw invalid();
  return { base_rev: rev, format, released: true };
}
