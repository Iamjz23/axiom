import type { Diagnostic } from "./project";
import type { BoardNode } from "./types";

/**
 * UX-01: what a board is for, declared before the work starts.
 *
 * The intent is a promise about the work — the decision, its owner, the
 * evidence already held and the artifact needed by the end of the day — plus
 * the return marker that says which branch, revision and frozen run was last
 * seen. The API bounds every field (schema 33); the rules are repeated here so
 * the form can refuse a field before a request is made, and so a test can read
 * the same limits without a server.
 */

export type IntentPath = "role" | "workflow" | "offer";
export type StartMode = "sample" | "private" | "blank";

export const INTENT_PATHS: IntentPath[] = ["role", "workflow", "offer"];

/** The three paths keep one wording with the library's entry routes. */
export const INTENT_PATH_LABEL: Record<IntentPath, string> = {
  role: "Understand a role",
  workflow: "Fix a workflow",
  offer: "Test an offer",
};

export const START_MODE_LABEL: Record<StartMode, string> = {
  sample: "A sample case",
  private: "My private source",
  blank: "A blank board",
};

/** One line each: what choosing this start costs the reader. */
export const START_MODE_CONSEQUENCE: Record<StartMode, string> = {
  sample: "A catalog case carries the decision; every number in it is synthetic.",
  private: "Your own pasted record starts the board; it stays private on this machine.",
  blank: "The board starts empty, and every card is yours to name.",
};

/**
 * The start action the person actually took. `start_mode` is derived from it,
 * never chosen separately: a free choice let a pasted private source be stored
 * as "sample" (handbook section 6, UX-01).
 */
export type StartAction =
  | { kind: "pack" }
  | { kind: "seed"; seed: "shelf" | "accounting" }
  | { kind: "blank" }
  | { kind: "source" };

export function startModeOf(action: StartAction): StartMode {
  switch (action.kind) {
    case "pack":
    case "seed":
      return "sample";
    case "source":
      // A pasted record is the person's own material whatever scope it is
      // later given; it is never a sample.
      return "private";
    case "blank":
      return "blank";
  }
}

/**
 * For a board that began before intents existed: read how it began from what it
 * holds. A catalog pack is a sample, any non-synthetic source is the reader's
 * own, anything else is a blank board.
 */
export function startModeOfBoard(input: {
  hasPack: boolean;
  sourceTypes: string[];
}): StartMode {
  if (input.sourceTypes.some((type) => type !== "synthetic")) return "private";
  if (input.hasPack) return "sample";
  return "blank";
}

export const INTENT_LIMITS = {
  decision: 500,
  decision_owner: 120,
  evidence: 8,
  evidenceItem: 500,
  day_end_artifact: 300,
} as const;

/** The writable declaration, exactly the wire shape the API accepts. */
export type IntentFields = {
  path: IntentPath;
  decision: string;
  decision_owner: string;
  evidence: string[];
  day_end_artifact: string;
  start_mode: StartMode;
  pack_id: string | null;
  source_id: string | null;
};

/** A stored intent: the declaration plus its revision timestamps and marker. */
export type Intent = IntentFields & {
  created_at: string;
  updated_at: string;
  seen_branch_id: string | null;
  seen_rev: number | null;
  seen_run_id: string | null;
  seen_at: string | null;
};

/** What a save or a start reports back to the form. */
export type IntentSaveResult = {
  ok: boolean;
  message: string;
  /** A 409 intent_conflict: the caller read a revision the server has moved past. */
  conflict?: boolean;
  /** The revision the server holds now, when it said so. */
  current?: number | null;
};

/** The form's own state: evidence stays one textarea, one item per line. */
export type IntentDraft = {
  path: IntentPath;
  decision: string;
  decision_owner: string;
  evidenceText: string;
  day_end_artifact: string;
  start_mode: StartMode;
};

export function emptyIntentDraft(path: IntentPath, start_mode: StartMode = "sample"): IntentDraft {
  return {
    path,
    decision: "",
    decision_owner: "",
    evidenceText: "",
    day_end_artifact: "",
    start_mode,
  };
}

/** A stored intent, or a blank draft for the path the board should start on. */
export function intentDraftOf(intent: Intent | null, path: IntentPath = "workflow"): IntentDraft {
  if (!intent) return emptyIntentDraft(path);
  return {
    path: intent.path,
    decision: intent.decision,
    decision_owner: intent.decision_owner,
    evidenceText: intent.evidence.join("\n"),
    day_end_artifact: intent.day_end_artifact,
    start_mode: intent.start_mode,
  };
}

/**
 * One evidence item per line. Blank lines are not values, so they are dropped;
 * an item over the limit or a ninth line is KEPT and reported by the validator,
 * never silently truncated or dropped.
 */
export function parseEvidence(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export type IntentErrors = Partial<
  Record<"decision" | "decision_owner" | "evidence" | "day_end_artifact", string>
>;

export type IntentValidation = {
  ok: boolean;
  errors: IntentErrors;
  /** One sentence for #intent-error, or null when the draft is complete. */
  message: string | null;
};

/** The local check. The server remains the authority; this only saves a round trip. */
export function validateDraft(draft: IntentDraft): IntentValidation {
  const errors: IntentErrors = {};
  const decision = draft.decision.trim();
  if (decision.length === 0) {
    errors.decision = `State the decision (1-${INTENT_LIMITS.decision} characters).`;
  } else if (draft.decision.length > INTENT_LIMITS.decision) {
    errors.decision = `The decision is at most ${INTENT_LIMITS.decision} characters; this one is ${draft.decision.length}.`;
  }
  const owner = draft.decision_owner.trim();
  if (owner.length === 0) {
    errors.decision_owner = `Name the decision owner (1-${INTENT_LIMITS.decision_owner} characters).`;
  } else if (draft.decision_owner.length > INTENT_LIMITS.decision_owner) {
    errors.decision_owner = `The owner is at most ${INTENT_LIMITS.decision_owner} characters; this one is ${draft.decision_owner.length}.`;
  }
  const artifact = draft.day_end_artifact.trim();
  if (artifact.length === 0) {
    errors.day_end_artifact = `Name the artifact needed by day's end (1-${INTENT_LIMITS.day_end_artifact} characters).`;
  } else if (draft.day_end_artifact.length > INTENT_LIMITS.day_end_artifact) {
    errors.day_end_artifact = `The artifact is at most ${INTENT_LIMITS.day_end_artifact} characters; this one is ${draft.day_end_artifact.length}.`;
  }
  const evidence = parseEvidence(draft.evidenceText);
  if (evidence.length > INTENT_LIMITS.evidence) {
    errors.evidence = `Evidence is at most ${INTENT_LIMITS.evidence} lines; this one has ${evidence.length}. Split the case instead of pasting more.`;
  } else {
    const tooLong = evidence.findIndex((item) => item.length > INTENT_LIMITS.evidenceItem);
    if (tooLong >= 0) {
      errors.evidence = `Evidence line ${tooLong + 1} is ${evidence[tooLong].length} characters; each line is at most ${INTENT_LIMITS.evidenceItem}.`;
    }
  }
  const message = Object.values(errors).filter(Boolean).join(" ") || null;
  return { ok: message === null, errors, message };
}

/** Trim only the outer whitespace; every value the reader typed is kept. */
export function intentFieldsOf(
  draft: IntentDraft,
  extras: { pack_id?: string | null; source_id?: string | null } = {},
): IntentFields {
  return {
    path: draft.path,
    decision: draft.decision.trim(),
    decision_owner: draft.decision_owner.trim(),
    evidence: parseEvidence(draft.evidenceText),
    day_end_artifact: draft.day_end_artifact.trim(),
    start_mode: draft.start_mode,
    pack_id: extras.pack_id ?? null,
    source_id: extras.source_id ?? null,
  };
}

/** The case-brief sentence: path, decision, owner, artifact, evidence, start. */
export function intentSummary(intent: Intent | null): string {
  if (!intent) return "No intent yet — state the decision";
  const evidence =
    intent.evidence.length === 1 ? "1 item" : `${intent.evidence.length} items`;
  return [
    INTENT_PATH_LABEL[intent.path],
    intent.decision,
    `Owner: ${intent.decision_owner}`,
    `Artifact: ${intent.day_end_artifact}`,
    `Evidence: ${evidence}`,
    `Start: ${START_MODE_LABEL[intent.start_mode]}`,
  ].join(" · ");
}

/** Just the part of an intent the return marker reads. */
export type ReturnMarker = Pick<
  Intent,
  "seen_at" | "seen_branch_id" | "seen_rev" | "seen_run_id"
>;

export type ReturnDelta = {
  branchChanged: boolean;
  revChanged: boolean;
  runChanged: boolean;
  changed: boolean;
  lines: string[];
};

/**
 * What moved since the last visit. No marker means there is no return state at
 * all: an untouched board never reports a change it cannot know about.
 */
export function returnDelta(input: {
  intent: ReturnMarker | null;
  branchId: string | null;
  rev: number | null;
  runId: string | null;
}): ReturnDelta {
  const seen = input.intent;
  if (!seen || !seen.seen_at) {
    return { branchChanged: false, revChanged: false, runChanged: false, changed: false, lines: [] };
  }
  const branchChanged = seen.seen_branch_id !== input.branchId;
  const revChanged = seen.seen_rev !== input.rev;
  const runChanged = seen.seen_run_id !== input.runId;
  const lines: string[] = [];
  if (branchChanged) {
    lines.push(`Branch changed: ${seen.seen_branch_id ?? "none"} → ${input.branchId ?? "none"}.`);
  }
  if (revChanged) {
    lines.push(`Revision moved: ${seen.seen_rev ?? "none"} → ${input.rev ?? "none"}.`);
  }
  if (runChanged) {
    lines.push(`Frozen run changed: ${seen.seen_run_id ?? "none"} → ${input.runId ?? "none"}.`);
  }
  return { branchChanged, revChanged, runChanged, changed: lines.length > 0, lines };
}

export function returnSummary(delta: ReturnDelta): string {
  return delta.changed ? delta.lines.join(" ") : "Nothing has changed since your last visit";
}

/**
 * One next question, in this order: the first projection diagnostic that names
 * a card, then the first record when no evidence is held, then the fork test.
 */
export function nextQuestion(input: {
  diagnostics: Diagnostic[];
  nodes: BoardNode[];
  evidence: string[];
}): string {
  const titles = input.nodes
    .map((node) => node.data.title)
    .filter((title) => typeof title === "string" && title.trim().length > 0);
  for (const diagnostic of input.diagnostics) {
    if (titles.some((title) => diagnostic.message.includes(title))) return diagnostic.message;
  }
  if (input.evidence.length === 0) return "Which record will you check first?";
  return "Do the numbers survive an edit on a fork?";
}
