/**
 * DiscoveryInbox — the questions the frontier cannot pursue, and why.
 *
 * This screen exists because a parked question is the one thing a frontier can
 * silently lose. M5.2 refuses to drop a blocked proposal, and M5.3's runner
 * routes an unresolvable question to `inbox` rather than back into the queue;
 * without a visible surface for it, "we recorded it" and "we threw it away" look
 * identical from the outside.
 *
 * Four things it refuses to hide:
 *
 * 1. **The reason, in the server's own words.** Every parked question carries
 *    `reason` and `detail` from `frontier_questions.inbox_reason` and
 *    `inbox_detail`. The screen renders those strings and invents none.
 * 2. **The difference between no-evidence and no-permission.** Those are
 *    different blockages with different remedies, and they are separate rows
 *    because they are separate states — not one "blocked" badge.
 * 3. **What is still queued.** The ranking is shown beside the inbox with the
 *    score breakdown that produced it, so a reader can see the frontier is not
 *    merely stuck: it has an order and an explanation.
 * 4. **The trace, including the stop reason.** Every row says `decision` and
 *    `stop_reason` and, when there is one, the question still open. A screen
 *    that showed only "stopped" would be the exact artefact the ticket calls
 *    out.
 *
 * It is reachable from the notebook's own toolbar as a panel, and from the
 * primary navigation at `/frontier`, so it is not an orphan component.
 */
import { useCallback, useEffect, useState } from "react";
import { ApiError } from "../api/client";
import type { AppState } from "../routes/app";
import { errorText } from "../routes/app";

type Score = {
  name: string;
  raw: number;
  weight: number;
  contribution: number;
  because: string;
};

type Ranked = {
  frontier_id: string;
  question: string;
  score: number;
  stakes: string;
  decision: string;
  effort_hours: number;
  cheapest_first_step: string;
  components: Score[];
};

type Parked = {
  frontier_id: string;
  question: string;
  state: string;
  reason: string;
  detail: Record<string, unknown>;
  since: string;
};

type Decision = {
  trace_id: string;
  decision: string;
  mode: string;
  stop_reason: string | null;
  remaining_question: string | null;
  frontier_id: string | null;
  run_id: string | null;
  explanation: string | null;
  score: number | null;
  detail: Record<string, unknown>;
  at: string;
};

export type FrontierReport = {
  schema_version: number;
  notebook_id: string;
  ranked: Ranked[];
  inbox: Parked[];
  trace: Decision[];
  counts: { open: number; inbox: number; decisions: number };
  weights: Record<string, number>;
};

const MODES = [
  { value: "manual", label: "Manual", note: "ranks and explains; never dispatches" },
  {
    value: "collaborative",
    label: "Collaborative",
    note: "proposes one question and waits for your approval",
  },
  {
    value: "bounded_autonomous",
    label: "Bounded autonomous",
    note: "dispatches inside a declared budget and stops at the edge",
  },
] as const;

/** A one-line label for a stop reason, so the trace scans. */
const STOP_LABELS: Record<string, string> = {
  mode_manual: "Manual: nothing dispatched",
  awaiting_approval: "Waiting for approval",
  budget_exhausted: "Budget exhausted",
  no_eligible_question: "Nothing eligible",
  cancelled: "Cancelled",
  unresolvable: "Unresolvable",
  answered: "Answered",
  already_dispatched: "Already dispatched",
  claimed_by_another_worker: "Claimed elsewhere",
};

const stopLabel = (reason: string | null): string =>
  reason === null ? "—" : (STOP_LABELS[reason] ?? reason);

export function DiscoveryInbox({
  state,
  notebookId,
  branchId,
  compact = false,
}: {
  state: AppState;
  notebookId: string;
  branchId: string;
  /** True in the notebook panel: fewer columns, same facts. */
  compact?: boolean;
}) {
  const [report, setReport] = useState<FrontierReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<(typeof MODES)[number]["value"]>("manual");
  const [approver, setApprover] = useState("");
  const [dispatches, setDispatches] = useState("1");
  const [lastDecision, setLastDecision] = useState<Decision | null>(null);

  const load = useCallback(async () => {
    if (!state.session) {
      setLoading(false);
      return;
    }
    try {
      const data = (await state.client.frontier(notebookId)) as FrontierReport;
      setReport(data);
      setError(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [notebookId, state]);

  useEffect(() => {
    void load();
  }, [load]);

  const runPass = useCallback(async () => {
    if (!branchId) return;
    setBusy(true);
    setError(null);
    try {
      const result = (await state.client.runFrontier(notebookId, {
        branch_id: branchId,
        mode,
        budget: {
          max_dispatches: Number.parseInt(dispatches, 10) || 0,
          max_cost_microusd: 500_000,
        },
        approver: mode === "collaborative" ? approver.trim() || null : null,
      })) as { trace: Decision };
      setLastDecision(result.trace);
      state.announce(
        result.trace.decision === "dispatch"
          ? "Dispatched one question."
          : `Stopped: ${stopLabel(result.trace.stop_reason)}.`,
      );
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? errorText(err) : String(err));
    } finally {
      setBusy(false);
    }
  }, [approver, branchId, dispatches, load, mode, notebookId, state]);

  if (loading) {
    return (
      <section className="frontier-inbox" aria-busy="true">
        <p className="muted">Reading the frontier…</p>
      </section>
    );
  }

  if (error && !report) {
    return (
      <section className="frontier-inbox">
        <p className="banner danger" role="alert">
          {error}
        </p>
      </section>
    );
  }

  const ranked = report?.ranked ?? [];
  const parked = report?.inbox ?? [];
  const trace = report?.trace ?? [];
  const next = ranked[0] ?? null;

  return (
    <section className="frontier-inbox" aria-label="Frontier and inbox" data-testid="frontier-inbox">
      {error && (
        <p className="banner danger" role="alert">
          {error}
        </p>
      )}

      {/* -- the next choice, and why it matters ------------------------- */}
      <div className="frontier-head">
        <h2>Frontier</h2>
        <p className="small muted" data-testid="frontier-counts">
          {report?.counts.open ?? 0} open · {report?.counts.inbox ?? 0} parked ·{" "}
          {report?.counts.decisions ?? 0} decisions
        </p>
      </div>

      {next ? (
        <div className="frontier-next" data-testid="frontier-next">
          <h3>Next: {next.question}</h3>
          <p className="small muted" data-testid="frontier-stakes">
            {next.stakes}
          </p>
          <p className="small">
            <strong>{next.score.toFixed(3)}</strong> — and here is every point of it:
          </p>
          <table className="frontier-scores">
            <caption className="visually-hidden">
              Score components for the next question
            </caption>
            <thead>
              <tr>
                <th scope="col">Term</th>
                <th scope="col">Value</th>
                <th scope="col">Weight</th>
                <th scope="col">Points</th>
                <th scope="col">Why</th>
              </tr>
            </thead>
            <tbody>
              {next.components.map((component) => (
                <tr key={component.name} data-component={component.name}>
                  <th scope="row">{component.name}</th>
                  <td>{component.raw.toFixed(3)}</td>
                  <td>{component.weight}</td>
                  <td>{component.contribution.toFixed(3)}</td>
                  <td className="small">{component.because}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="small muted">
            It costs {next.effort_hours}h to a first answer: {next.cheapest_first_step}
          </p>
        </div>
      ) : (
        <p className="empty" data-testid="frontier-next-empty">
          No question is open. Every proposal is either answered, parked in the inbox
          below, or was rejected before it became a question.
        </p>
      )}

      {/* -- the mode, and one pass -------------------------------------- */}
      <form
        className="frontier-controls"
        onSubmit={(event) => {
          event.preventDefault();
          void runPass();
        }}
      >
        <fieldset>
          <legend>Mode</legend>
          {MODES.map((option) => (
            <label key={option.value} className="radio">
              <input
                type="radio"
                name="frontier-mode"
                value={option.value}
                checked={mode === option.value}
                onChange={() => setMode(option.value)}
              />
              <span>
                {option.label}
                <span className="small muted"> — {option.note}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {mode === "collaborative" && (
          <label>
            Approver
            <input
              id="frontier-approver"
              value={approver}
              onChange={(event) => setApprover(event.target.value)}
              placeholder="your name"
            />
          </label>
        )}
        {mode === "bounded_autonomous" && (
          <label>
            Dispatch budget
            <input
              id="frontier-dispatches"
              type="number"
              min={0}
              max={20}
              value={dispatches}
              onChange={(event) => setDispatches(event.target.value)}
            />
          </label>
        )}
        <button type="submit" className="primary" disabled={busy || !next}>
          {busy ? "Working…" : mode === "manual" ? "Rank and explain" : "Run one pass"}
        </button>
      </form>

      {lastDecision && (
        <div className="frontier-decision" role="status" data-testid="frontier-decision">
          <p>
            <strong>{lastDecision.decision}</strong> · {stopLabel(lastDecision.stop_reason)}
          </p>
          {lastDecision.remaining_question && (
            <p className="small">
              Still open: <em>{lastDecision.remaining_question}</em>
            </p>
          )}
        </div>
      )}

      {/* -- the inbox: blocked, with the reason ------------------------- */}
      <div className="frontier-parked">
        <h3>Inbox</h3>
        {parked.length === 0 ? (
          <p className="small muted" data-testid="inbox-empty">
            Nothing is parked. A question lands here when its evidence is unobtainable,
            its authority is missing, or a run could not resolve it.
          </p>
        ) : (
          <ul className="parked-list" data-testid="inbox-list">
            {parked.map((entry) => (
              <li key={entry.frontier_id} data-state={entry.state}>
                <p>
                  <strong>{entry.question}</strong>
                </p>
                <p className="small" data-testid="inbox-reason">
                  {entry.reason}
                </p>
                {typeof entry.detail?.blocked_on !== "undefined" && (
                  <ul className="small muted">
                    {(entry.detail.blocked_on as Array<Record<string, string>>).map(
                      (blockage, index) => (
                        <li key={`${entry.frontier_id}-${index}`}>
                          {blockage.failure}: {blockage.detail}
                        </li>
                      ),
                    )}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* -- the trace: why it stopped, and what is still open ----------- */}
      {!compact && (
        <div className="frontier-trace">
          <h3>Decision trace</h3>
          {trace.length === 0 ? (
            <p className="small muted" data-testid="trace-empty">
              No decision has been recorded yet. Every pass writes one, including a hold.
            </p>
          ) : (
            <table className="frontier-trace-table">
              <caption className="visually-hidden">
                Every frontier decision, newest first
              </caption>
              <thead>
                <tr>
                  <th scope="col">Decision</th>
                  <th scope="col">Mode</th>
                  <th scope="col">Stopped because</th>
                  <th scope="col">Still open</th>
                </tr>
              </thead>
              <tbody>
                {trace.map((entry) => (
                  <tr key={entry.trace_id} data-decision={entry.decision}>
                    <td>{entry.decision}</td>
                    <td>{entry.mode.replace(/_/g, " ")}</td>
                    <td data-testid="trace-stop">{stopLabel(entry.stop_reason)}</td>
                    <td className="small">
                      {entry.remaining_question ?? (
                        <span className="muted">nothing eligible</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </section>
  );
}
