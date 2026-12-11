/**
 * UX-09 / handbook "one-day protocol": what the field protocol records about the
 * session itself, beside the answers and the rubric marks.
 *
 * Since schema 36 the API holds this as typed fields (observer, start time, active
 * time, assistance, evidence links to sources of the same notebook), covered by the
 * score digest and frozen with a finalized assessment. A row written before that
 * stored the same record as JSON inside one reserved answers key (`__practice`); the
 * server still reads it (flagged `typed: false`) and this module only has to hide
 * that key from the answers a person sees.
 */

import type {
  ProtocolAssessment,
  ProtocolPracticeRecord,
  ProtocolSession,
} from "../api/client";

/** The legacy reserved answers key; it is not a protocol step. */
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
};

export function emptyPractice(): PracticeMeta {
  return { startedAt: null, activeMs: 0, assistance: [], observer: "", evidence: [] };
}

/** The server's practice record as the panel's working copy. */
export function practiceFromServer(
  record: ProtocolPracticeRecord | undefined | null,
): PracticeMeta {
  if (!record) return emptyPractice();
  return {
    startedAt: record.started_at ?? null,
    activeMs: record.active_ms ?? 0,
    assistance: [...(record.assistance ?? [])],
    observer: record.observer ?? "",
    evidence: (record.evidence ?? []).map((item) => {
      const link: EvidenceLink = { id: item.source_id, title: item.title };
      if (typeof item.version === "number") link.version = item.version;
      return link;
    }),
  };
}

/** The practice a session or assessment carries, whichever shape the server sent. */
export function practiceOf(
  holder: Pick<ProtocolSession | ProtocolAssessment, "practice"> | null | undefined,
): PracticeMeta {
  return practiceFromServer(holder?.practice);
}

/** Hide the legacy reserved key from the answers a person sees and edits. */
export function visibleAnswers(
  stored: Record<string, string> | undefined | null,
): Record<string, string> {
  const { [PRACTICE_KEY]: _legacy, ...answers } = stored ?? {};
  void _legacy;
  return answers;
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

/** The scored content of a draft, as the panel holds it. */
export type DraftContent = {
  answers: Record<string, string>;
  marks: Record<string, boolean>;
  notes: Record<string, string>;
  unanswered: string;
  nextEvidence: string;
  outcome: string;
  practice: PracticeMeta;
};

function sortedIds(links: EvidenceLink[]): string[] {
  return links.map((link) => link.id).sort();
}

/** Marks and notes with nothing in them are the same as none (an unchecked box). */
function present<T extends string | boolean>(record: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== "" && value !== false)) as Record<string, T>;
}

function contentKey(content: DraftContent): string {
  return stable({
    answers: present(visibleAnswers(content.answers)),
    marks: present(content.marks),
    notes: present(content.notes),
    unanswered: content.unanswered.trim(),
    nextEvidence: content.nextEvidence.trim(),
    outcome: content.outcome,
    observer: content.practice.observer.trim(),
    assistance: content.practice.assistance,
    evidence: sortedIds(content.practice.evidence),
  });
}

/** What the finalized assessment recorded, in the same shape. */
export function assessmentContent(assessment: ProtocolAssessment): DraftContent {
  return {
    answers: assessment.answers,
    marks: assessment.marks,
    notes: assessment.notes,
    unanswered: assessment.unanswered,
    nextEvidence: assessment.next_evidence,
    outcome: assessment.outcome,
    practice: practiceOf(assessment),
  };
}

/**
 * True when the draft says what the finalized assessment says. A draft that differs
 * (and is not empty) is an amendment in progress, which is how a reload finds its
 * way back to one without any stored flag.
 */
export function draftMatchesAssessment(draft: DraftContent, assessment: ProtocolAssessment): boolean {
  return contentKey(draft) === contentKey(assessmentContent(assessment));
}

/** A draft with nothing in it: a fresh or discarded one. */
export function isBlankDraft(draft: DraftContent): boolean {
  const empty = emptyPractice();
  return (
    contentKey(draft) ===
    contentKey({
      answers: {},
      marks: {},
      notes: {},
      unanswered: "",
      nextEvidence: "",
      outcome: "not yet observed",
      practice: empty,
    })
  );
}

/**
 * True when a stored draft holds exactly what a save carried. It lets a retry
 * after a lost first response adopt the stored version instead of failing, while
 * a draft written by another tab (different content) stays a conflict.
 */
export function sameDraftContent(
  session: Pick<
    ProtocolSession,
    "answers" | "marks" | "notes" | "unanswered" | "next_evidence" | "outcome" | "practice"
  >,
  payload: {
    answers: Record<string, string>;
    marks: Record<string, boolean>;
    notes: Record<string, string>;
    unanswered: string;
    next_evidence: string;
    outcome: string;
    observer?: string | null;
    assistance?: string[];
    evidence_source_ids?: string[];
  },
): boolean {
  const stored = practiceOf(session);
  return (
    stable(session.answers) === stable(payload.answers) &&
    stable(session.marks) === stable(payload.marks) &&
    stable(session.notes) === stable(payload.notes) &&
    session.unanswered === payload.unanswered &&
    session.next_evidence === payload.next_evidence &&
    session.outcome === payload.outcome &&
    stored.observer === (payload.observer ?? "") &&
    stable(stored.assistance) === stable(payload.assistance ?? []) &&
    stable(sortedIds(stored.evidence)) === stable([...(payload.evidence_source_ids ?? [])].sort())
  );
}
