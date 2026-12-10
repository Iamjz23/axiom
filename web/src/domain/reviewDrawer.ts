/**
 * The review drawer (handbook PROOF-2), client side.
 *
 * Five actions on an item an outward figure rests on: open the source, compare
 * definitions, record a rival, accept for this scope, withdraw. This module holds
 * the pure parts: the types the server returns, the diff of two definition
 * versions, and the per-destination line. It performs no reads or writes.
 */

export const DESTINATIONS = ["markdown", "print", "provider", "clipboard"] as const;
export type Destination = (typeof DESTINATIONS)[number];

export type SubjectKind =
  | "claim"
  | "source"
  | "field_log"
  | "trial_measurement"
  | "trial_observation"
  | "commercial_artifact"
  | "outcome_pattern";

export type DrawerDefinition = {
  id: string;
  definition_key: string;
  version: number;
  kind: string;
  unit: string;
  direction: string;
  eligible_population: string;
  aggregation: string;
  inclusion: string;
  exclusion: string;
  time_window: string;
  missing_data: string;
};

export type DrawerWithdrawal = {
  id: string;
  subject_kind: string;
  subject_id: string;
  action: "withdraw" | "reinstate";
  reason: string;
  actor: string;
  prior_scope: string | null;
  supersedes_withdrawal_id: string | null;
  recorded_at: string;
};

export type DrawerRival = {
  id: string;
  rival: string;
  distinguishing_observation: string;
  recorded_by: string;
  recorded_at: string;
};

export type DrawerReview = {
  id: string;
  decision: string;
  reviewer: string;
  signed_off_scope: string;
  rationale: string;
  current: boolean;
  recorded_at: string;
};

export type ReviewDrawerView = {
  blueprint_id: string;
  subject: { kind: SubjectKind; id: string; label: string } & Record<string, unknown>;
  state: "standing" | "withdrawn";
  source: { id: string; title: string; version: number; scope: string } | null;
  reasons: Record<string, string[]>;
  destinations: Record<Destination, { permitted: boolean; reason: string }>;
  policy_revision: string;
  reviews: DrawerReview[];
  rivals: DrawerRival[];
  definitions: DrawerDefinition[];
  withdrawals: DrawerWithdrawal[];
  actions: {
    open_source: boolean;
    compare_definitions: boolean;
    record_rival: boolean;
    accept_for_scope: boolean;
    withdraw: boolean;
    reinstate: boolean;
  };
  note: string;
};

const COMPARED: Array<[keyof DrawerDefinition, string]> = [
  ["kind", "Kind"],
  ["unit", "Unit"],
  ["direction", "Direction"],
  ["eligible_population", "Eligible population"],
  ["aggregation", "Aggregation"],
  ["inclusion", "Inclusion"],
  ["exclusion", "Exclusion"],
  ["time_window", "Time window"],
  ["missing_data", "Missing data"],
];

export type DefinitionChange = { field: string; label: string; before: string; after: string };

/** What changed between two versions of one definition. Nothing changed: an empty list. */
export function compareDefinitions(before: DrawerDefinition, after: DrawerDefinition): DefinitionChange[] {
  const changes: DefinitionChange[] = [];
  for (const [field, label] of COMPARED) {
    const a = String(before[field] ?? "");
    const b = String(after[field] ?? "");
    if (a !== b) changes.push({ field, label, before: a, after: b });
  }
  return changes;
}

/** "Print: carried" / "Provider: withheld, withdrawn". One short line per destination. */
export function destinationLine(destination: Destination, state: { permitted: boolean; reason: string }): string {
  const name = destination.charAt(0).toUpperCase() + destination.slice(1);
  return state.permitted ? `${name}: carried` : `${name}: withheld, ${state.reason}`;
}

/** Why an action cannot be taken yet, or null. */
export function withdrawalProblem(reason: string, actor: string): string | null {
  if (!actor.trim()) return "Say who is withdrawing it.";
  if (!reason.trim()) return "Say why it is withdrawn.";
  return null;
}
