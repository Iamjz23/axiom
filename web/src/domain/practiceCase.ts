import type { BoardNode } from "./types";

/**
 * Handbook section 8, "Practice that measures transfer":
 *
 *   "Build a PracticeCase from a frozen branch, concept, seed and one changed
 *    constraint. Capture what facts the learner was allowed to see. Retrieve the
 *    answer key from the engine or a versioned authority rule."
 *
 * A drill key alone cannot say whether a correct answer was earned. The same
 * question is easy with the price visible and hard with it withheld, and the
 * attempt record has to carry which one was shown. This module builds that
 * record from data the app already has: the branch it froze, the one constraint
 * that changed, and the fields the learner could actually see.
 */

/** What the learner was allowed to see when the question was asked. */
export type PermittedFacts = {
  /** Facts the interface revealed for this case. */
  visible: string[];
  /** Facts withheld at this attempt, each with the reason. */
  withheld: Array<{ fact: string; reason: string }>;
};

export type ChangedConstraint = {
  /** The field the case changed, e.g. "reviewer available minutes". */
  field: string;
  from: string | number | null;
  to: string | number | null;
};

export type PracticeCase = {
  /** Stable identity: the frozen branch, the concept and the changed constraint. */
  id: string;
  family: string;
  /** The revision the case was frozen from. */
  branchId: string;
  rev: number;
  /** One changed decision-relevant fact, never several. */
  changedConstraint: ChangedConstraint;
  permittedFacts: PermittedFacts;
  /** The engine answer, and the authority the answer key came from. */
  expected: { a: string; b: string };
  /** "engine" when the key is computed, "rule" when it comes from a versioned rule. */
  keySource: "engine" | "rule";
  /** The rule's own version, when the key came from one. */
  ruleVersion: string | null;
};

/** Everything the drill screen knows when it builds one case. */
export type PracticeCaseInput = {
  family: string;
  branchId: string | null;
  rev: number | null;
  fingerprint: string;
  expectedA: string;
  expectedB: string;
  nodes: BoardNode[];
  changedConstraint?: ChangedConstraint | null;
  /** Facts the caller decided to hide, before the engine answered. */
  withheld?: Array<{ fact: string; reason: string }>;
  /** A versioned authority rule, when the key is not computed from the engine. */
  ruleVersion?: string | null;
};

/** The quantities the practice screen can reveal or withhold. */
const FACT_FIELDS: Array<{ fact: string; family: string; field: string }> = [
  { fact: "selling price", family: "demand", field: "unitPriceCents" },
  { fact: "buyer deadline", family: "demand", field: "buyerMaxDays" },
  { fact: "promised days", family: "demand", field: "promisedDays" },
  { fact: "requested volume", family: "demand", field: "requestedUnits" },
  { fact: "active time", family: "process", field: "activeSeconds" },
  { fact: "available capacity", family: "constraint", field: "availableSeconds" },
  { fact: "hourly rate", family: "process", field: "rateCentsPerHour" },
];

/**
 * What this case showed. A field is visible when the branch holds a number and
 * the caller did not hide it; an absent number is withheld as "not recorded",
 * which is the honest reason and not the same thing as a hidden one.
 */
export function permittedFactsOf(
  nodes: BoardNode[],
  hidden: Array<{ fact: string; reason: string }> = [],
): PermittedFacts {
  const hiddenByFact = new Map(hidden.map((entry) => [entry.fact, entry.reason]));
  const visible: string[] = [];
  const withheld: Array<{ fact: string; reason: string }> = [];
  for (const { fact, family, field } of FACT_FIELDS) {
    const holders = nodes.filter((node) => node.data.family === family);
    if (holders.length === 0) continue;
    const recorded = holders.some(
      (node) => typeof (node.data as Record<string, unknown>)[field] === "number",
    );
    const reason = hiddenByFact.get(fact);
    if (reason) {
      withheld.push({ fact, reason });
    } else if (recorded) {
      visible.push(fact);
    } else {
      withheld.push({ fact, reason: "not recorded on this branch" });
    }
  }
  return { visible, withheld };
}

/**
 * One changed constraint, taken from the two branches. The handbook asks for a
 * single decision-relevant fact, so the first difference in a fixed order wins:
 * it is reproducible, and a case that changed five things is not a near-transfer
 * item at all.
 */
export function changedConstraintOf(
  baseline: BoardNode[],
  candidate: BoardNode[],
): ChangedConstraint | null {
  const byId = new Map(baseline.map((node) => [node.id, node]));
  for (const { fact, family, field } of FACT_FIELDS) {
    const before = baseline.find((node) => node.data.family === family);
    const after = candidate.find((node) => node.data.family === family);
    if (!before || !after) continue;
    const from = (before.data as Record<string, unknown>)[field];
    const to = (after.data as Record<string, unknown>)[field];
    if (from !== to) {
      return {
        field: fact,
        from: typeof from === "number" ? from : null,
        to: typeof to === "number" ? to : null,
      };
    }
  }
  // A gate or an owner can be the one thing that changed, and it is not a number.
  for (const [id, node] of byId) {
    const next = candidate.find((item) => item.id === id);
    if (!next) continue;
    const beforeOwner = node.data.owner ?? node.data.actor ?? null;
    const afterOwner = next.data.owner ?? next.data.actor ?? null;
    if (beforeOwner !== afterOwner) {
      return { field: "accountable owner", from: beforeOwner, to: afterOwner };
    }
    const beforeGates = JSON.stringify(node.data.gates ?? []);
    const afterGates = JSON.stringify(next.data.gates ?? []);
    if (beforeGates !== afterGates) {
      return { field: "required approval", from: beforeGates, to: afterGates };
    }
  }
  return null;
}

export function buildPracticeCase(input: PracticeCaseInput): PracticeCase {
  const permittedFacts = permittedFactsOf(input.nodes, input.withheld ?? []);
  const changedConstraint =
    input.changedConstraint ?? { field: "none", from: null, to: null };
  const keySource: PracticeCase["keySource"] = input.ruleVersion ? "rule" : "engine";
  return {
    // The id is the frozen case: the same branch, concept and changed constraint
    // are the same item, so a later session compares attempts on equal footing.
    // The constraint belongs in it: the same concept with a different fact
    // changed is a different case, not a second try at the first one.
    id: [
      input.branchId ?? "unsaved",
      input.rev ?? "draft",
      input.family,
      `${changedConstraint.field}:${String(changedConstraint.from)}->${String(changedConstraint.to)}`,
      input.fingerprint,
    ].join(":"),
    family: input.family,
    branchId: input.branchId ?? "",
    rev: input.rev ?? 0,
    changedConstraint,
    permittedFacts,
    expected: { a: input.expectedA, b: input.expectedB },
    keySource,
    ruleVersion: input.ruleVersion ?? null,
  };
}
