/**
 * UX-09 / handbook "one-day protocol": what the field protocol records about the
 * session itself, beside the answers and the rubric marks.
 *
 * The API stores a draft's answers as text, and a finalized assessment copies the
 * draft's answers verbatim. There is no dedicated column for the observer, the
 * linked evidence, the start time or the active time, and adding one is a schema
 * change. So the practice record travels as ONE reserved answers key holding a
 * JSON document. It is therefore (a) frozen in the finalized assessment with the
 * answers it describes and (b) covered by the digest that binds a scored record
 * to its answers: changing the assistance or the evidence after scoring makes the
 * score stale, which is correct, because help changes what "unaided" means.
 *
 * Assistance is also sent as the assessment's `prompts`, the field the API already
 * dedicates to "prompts and hints".
 */

import type { ProtocolAssessment, ProtocolSession } from "../api/client";

/** The reserved key in `answers`; it is not a protocol step. */
export const PRACTICE_KEY = "__practice";

/** A gap in activity longer than this is idle time, not study time. */
export const IDLE_CAP_MS = 60_000;

export type EvidenceLink = { id: string; title: string; version?: number };

export type PracticeMeta = {
  /** When the first answer was entered; stable for the life of the draft. */
  startedAt: string | null;
  /** Study time: gaps between interactions, each capped at IDLE_CAP_MS. */
  activeMs: number;
  /** Hints, prompts or help the learner received, one entry per item. */
  assistance: string[];
  /** Who watched the explanation. Empty is "not recorded", not "nobody". */
  observer: string;
  evidence: EvidenceLink[];
  /** The id of the assessment this draft amends, when it is an amendment. */
  amends: string | null;
};

export function emptyPractice(): PracticeMeta {
  return { startedAt: null, activeMs: 0, assistance: [], observer: "", evidence: [], amends: null };
}

export function encodePractice(meta: PracticeMeta): string {
  return JSON.stringify({
    started_at: meta.startedAt,
    active_ms: Math.max(0, Math.round(meta.activeMs)),
    assistance: meta.assistance,
    observer: meta.observer,
    evidence: meta.evidence,
    amends: meta.amends,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Tolerant on purpose: an older or hand-written draft must never crash the panel. */
export function decodePractice(text: string | undefined | null): PracticeMeta {
  const meta = emptyPractice();
  if (!text) return meta;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return meta;
  }
  if (!isRecord(parsed)) return meta;
  if (typeof parsed.started_at === "string" && !Number.isNaN(Date.parse(parsed.started_at))) {
    meta.startedAt = parsed.started_at;
  }
  if (typeof parsed.active_ms === "number" && Number.isFinite(parsed.active_ms) && parsed.active_ms >= 0) {
    meta.activeMs = parsed.active_ms;
  }
  if (Array.isArray(parsed.assistance)) {
    meta.assistance = parsed.assistance.filter((item): item is string => typeof item === "string");
  }
  if (typeof parsed.observer === "string") meta.observer = parsed.observer;
  if (Array.isArray(parsed.evidence)) {
    meta.evidence = parsed.evidence.flatMap((item) => {
      if (!isRecord(item) || typeof item.id !== "string" || typeof item.title !== "string") return [];
      const link: EvidenceLink = { id: item.id, title: item.title };
      if (typeof item.version === "number") link.version = item.version;
      return [link];
    });
  }
  if (typeof parsed.amends === "string" && parsed.amends) meta.amends = parsed.amends;
  return meta;
}

/** Split a stored answers object into the protocol's answers and its practice record. */
export function splitAnswers(stored: Record<string, string> | undefined | null): {
  answers: Record<string, string>;
  practice: PracticeMeta;
} {
  const { [PRACTICE_KEY]: practice, ...answers } = stored ?? {};
  return { answers, practice: decodePractice(practice) };
}

/** The answers object that is saved: the steps plus the reserved practice key. */
export function joinAnswers(
  answers: Record<string, string>,
  practice: PracticeMeta,
): Record<string, string> {
  return { ...answers, [PRACTICE_KEY]: encodePractice(practice) };
}

/**
 * Credit the gap since the last interaction as study time, capped, and stamp the
 * start on the first one. Pure: the caller supplies both clocks.
 */
export function recordActivity(
  meta: PracticeMeta,
  lastActivityAt: number | null,
  now: number,
): PracticeMeta {
  const gap = lastActivityAt === null ? 0 : Math.max(0, now - lastActivityAt);
  return {
    ...meta,
    startedAt: meta.startedAt ?? new Date(now).toISOString(),
    activeMs: meta.activeMs + Math.min(gap, IDLE_CAP_MS),
  };
}

/** Wall-clock time between two instants; null when either is missing or unreadable. */
export function elapsedMs(startedAt: string | null, endAt: string | number | null): number | null {
  if (!startedAt || endAt === null) return null;
  const start = Date.parse(startedAt);
  const end = typeof endAt === "number" ? endAt : Date.parse(endAt);
  if (Number.isNaN(start) || Number.isNaN(end)) return null;
  return Math.max(0, end - start);
}

export function formatDuration(ms: number | null): string {
  if (ms === null) return "not recorded";
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours} h ${minutes} min`;
  if (minutes > 0) return `${minutes} min ${seconds} s`;
  return `${seconds} s`;
}

export type SaveStatus =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "saved"; at: string }
  | { kind: "failed"; message: string }
  | { kind: "conflict"; message: string };

function clock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

/** The wording the panel shows for the autosave state (UX-09). */
export function saveStatusLabel(status: SaveStatus): string {
  switch (status.kind) {
    case "idle":
      return "Draft not saved yet";
    case "saving":
      return "Saving…";
    case "saved":
      return `Saved draft at ${clock(status.at)}`;
    case "failed":
      return "Save failed — retry";
    case "conflict":
      return "Changed elsewhere — reload";
  }
}

/** ISO instant -> the value a datetime-local input shows (browser local time). */
export function toLocalInput(iso: string | undefined | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

/** The value of a datetime-local input -> an ISO instant; "" when it is not a date. */
export function fromLocalInput(value: string): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

/** The latest assessment of a case: the one nothing supersedes. */
export function currentAssessment(
  items: ProtocolAssessment[],
  caseKey: string,
): ProtocolAssessment | null {
  const forCase = items.filter((item) => item.case_key === caseKey && item.current);
  return forCase.length ? forCase[forCase.length - 1] : null;
}

/** Every assessment of a case that a later one replaced, oldest first. */
export function supersededAssessments(
  items: ProtocolAssessment[],
  caseKey: string,
): ProtocolAssessment[] {
  return items.filter((item) => item.case_key === caseKey && !item.current);
}

export type FinalizeProblem = { code: "not_scored" | "consent_required" | "no_time"; message: string };

/** What must hold before Finalize is offered; the server refuses the same cases. */
export function finalizeProblem(input: {
  scored: boolean;
  consent: string;
  visibility: string;
  observedAt: string;
}): FinalizeProblem | null {
  if (!input.scored) {
    return { code: "not_scored", message: "Score the session before finalizing it." };
  }
  if (!input.observedAt) {
    return { code: "no_time", message: "Enter when the explanation was observed." };
  }
  if (input.visibility === "shareable" && input.consent !== "granted") {
    return {
      code: "consent_required",
      message: "Evidence is shareable only where the participant's consent is granted.",
    };
  }
  return null;
}

/** The case a protocol assessment belongs to: the project plus its branch (M7.1). */
export function protocolCaseKey(blueprintId: string | null, branchId: string | null): string {
  return blueprintId ? `${blueprintId}:${branchId ?? "baseline"}` : "unassigned";
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * True when a stored draft holds exactly what a save carried. It lets a retry
 * after a lost first response adopt the stored version instead of failing, while
 * a draft written by another tab (different content) stays a conflict.
 */
export function sameDraftContent(
  session: Pick<
    ProtocolSession,
    "answers" | "marks" | "notes" | "unanswered" | "next_evidence" | "outcome"
  >,
  payload: {
    answers: Record<string, string>;
    marks: Record<string, boolean>;
    notes: Record<string, string>;
    unanswered: string;
    next_evidence: string;
    outcome: string;
  },
): boolean {
  return (
    stable(session.answers) === stable(payload.answers) &&
    stable(session.marks) === stable(payload.marks) &&
    stable(session.notes) === stable(payload.notes) &&
    session.unanswered === payload.unanswered &&
    session.next_evidence === payload.next_evidence &&
    session.outcome === payload.outcome
  );
}
