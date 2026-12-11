import type { DecisionRun } from "../api/client";

/**
 * Handbook M1.3 / drift D-23: "Unavailable historical version -> show the
 * signed-off historical display with its replay status, without rewriting
 * history."
 *
 * A recorded run is rebuilt as a read-only comparison from what was STORED when
 * it was frozen: the rows, the sweep summary and limits, the revision pair, the
 * verification status and the engine and policy versions. Nothing here reads the
 * current branches, so a later edit cannot change what a recorded run shows, and
 * opening a run never recomputes or rewrites it.
 */

export type RecordedRow = { label: string; left: string; right: string; delta: string | null };

export type HistoricalRunView = {
  runId: string;
  /** Always "Historical": the screen must never pass as the current comparison. */
  heading: string;
  /** One sentence saying the values are recorded, not recomputed. */
  notice: string;
  recordedAt: string | null;
  baselineName: string;
  candidateName: string;
  baselineRev: number;
  candidateRev: number;
  revisionPair: string;
  verification: {
    status: "verified" | "historical_unverified" | "mismatch";
    label: string;
    reason: string | null;
    digestsAgree: boolean | null;
    /** "unchecked" when the freeze skipped the stale check; null when never recorded. */
    staleCheck: "checked" | "unchecked" | null;
  };
  engineVersion: string;
  policyVersion: string | null;
  metric: string;
  comparable: boolean;
  reasons: string[];
  verdict: string | null;
  verdictReason: string | null;
  rows: RecordedRow[];
  sweep: {
    summary: string | null;
    coverage: string | null;
    omitted: number | null;
    limits: string[];
    /**
     * R2-1: whether the replay recomputed this sweep and the verified digest
     * covers it ("replayed"), or it is only what the screen showed when the run
     * was frozen ("recorded, not replayed").
     */
    provenance: "replayed" | "recorded_not_replayed";
    provenanceLabel: string;
  } | null;
  /** Parts a record from an older version never stored, said rather than hidden. */
  missing: string[];
};

/**
 * R1-5: a run frozen without the displayed fingerprint (`stale_check:
 * "unchecked"`) never had its inputs checked against what the screen showed, so
 * every label that says "verified" also says that.
 */
export function verificationLabel(
  status: string | undefined | null,
  staleCheck?: string | null,
): string {
  const skipped = staleCheck === "unchecked" ? " · stale check skipped" : "";
  if (status === "verified") return `verified by local replay${skipped}`;
  if (status === "mismatch") return `MISMATCH: replay disagreed${skipped}`;
  return `historical: not replayed${skipped}`;
}

/** Runs frozen under `axiom-run-policy/4` or later digest their sweep (R2-1). */
export function policyDigestsSweep(policy: string | null | undefined): boolean {
  const match = /\/(\d+)$/.exec(policy ?? "");
  return match !== null && Number(match[1]) >= 4;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function rowsOf(value: unknown): RecordedRow[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((row): row is Record<string, unknown> => !!row && typeof row === "object")
    .map((row) => ({
      label: String(row.label ?? ""),
      left: String(row.left ?? "unknown"),
      right: String(row.right ?? "unknown"),
      delta: typeof row.delta === "string" ? row.delta : null,
    }))
    .filter((row) => row.label !== "");
}

function wholeNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function historicalRunView(run: DecisionRun): HistoricalRunView {
  const output = (run.output ?? {}) as Record<string, unknown>;
  const baseline = (output.baseline ?? {}) as Record<string, unknown>;
  const candidate = (output.candidate ?? {}) as Record<string, unknown>;
  const status = run.verification_status ?? "historical_unverified";
  const missing: string[] = [];

  const rows = rowsOf(output.rows);
  if (rows.length === 0) missing.push("This record stored no comparison rows.");

  let sweep: HistoricalRunView["sweep"] = null;
  const recorded = output.sweep;
  if (recorded && typeof recorded === "object") {
    const record = recorded as Record<string, unknown>;
    const from = wholeNumber(record.from);
    const to = wholeNumber(record.to);
    const requestedFrom = wholeNumber(record.requestedFrom);
    const requestedTo = wholeNumber(record.requestedTo);
    const unit = text(record.unit) ?? "values";
    let coverage: string | null = null;
    let omitted: number | null = null;
    if (from !== null && to !== null && requestedFrom !== null && requestedTo !== null) {
      const requested = Math.abs(requestedTo - requestedFrom) + 1;
      omitted = Math.max(0, requested - (to - from + 1));
      const counts = (["usable", "unknown", "ineligible"] as const)
        .map((key) => [key, wholeNumber(record[key])] as const)
        .filter(([, count]) => count !== null);
      const tail = counts
        .map(([key, count]) => `${count} ${key === "usable" ? "comparable" : key}`)
        .join(", ");
      coverage =
        `Tested ${from}–${to} of ${requestedFrom}–${requestedTo} ${unit}` +
        `${tail ? `; ${tail}` : ""}; ${omitted} requested value(s) omitted.`;
    }
    const replayed =
      status === "verified" &&
      run.engine_version === "serial-week/1" &&
      policyDigestsSweep(run.policy_version);
    sweep = {
      summary: text(record.summary),
      coverage,
      omitted,
      limits: Array.isArray(record.limits) ? record.limits.map(String) : [],
      provenance: replayed ? "replayed" : "recorded_not_replayed",
      provenanceLabel: replayed
        ? "Sweep recomputed by the local replay from the stored snapshots."
        : "Sweep recorded, not replayed: it is what the screen showed when the run was frozen.",
    };
    if (!coverage) missing.push("The recorded sweep did not store its tested interval.");
  } else {
    missing.push("This record stored no sensitivity sweep.");
  }

  const verification = run.verification ?? null;
  const digestsAgree =
    verification?.output_digest && verification?.replay_digest
      ? verification.output_digest === verification.replay_digest
      : null;

  const staleCheck =
    verification?.stale_check === "unchecked"
      ? "unchecked"
      : verification?.stale_check === "checked"
        ? "checked"
        : null;

  return {
    runId: run.id,
    heading: "Historical run",
    notice:
      "These are the values recorded when this run was frozen. They are not recomputed from the " +
      "branches as they stand now, and opening the run does not change it.",
    recordedAt: text(run.created_at),
    baselineName: text(baseline.name) ?? "Baseline",
    candidateName: text(candidate.name) ?? "Candidate",
    baselineRev: run.baseline_rev,
    candidateRev: run.candidate_rev,
    revisionPair: `revision ${run.baseline_rev} → revision ${run.candidate_rev}`,
    verification: {
      status,
      label: verificationLabel(status, staleCheck),
      reason: text(verification?.reason),
      digestsAgree,
      staleCheck,
    },
    engineVersion: run.engine_version,
    policyVersion: run.policy_version ?? null,
    metric: run.metric,
    comparable: output.comparable !== false,
    reasons: Array.isArray(output.reasons) ? output.reasons.map(String) : [],
    verdict: text(output.verdict),
    verdictReason: text(output.verdict_reason),
    rows,
    sweep,
    missing,
  };
}
