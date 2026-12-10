import { useEffect, useMemo, useState } from "react";
import { api, ApiError } from "../api/client";
import {
  DESTINATIONS,
  compareDefinitions,
  destinationLine,
  withdrawalProblem,
  type ReviewDrawerView,
  type SubjectKind,
} from "../domain/reviewDrawer";
import { useBlueprint } from "../state/blueprint";

const KINDS: Array<{ value: SubjectKind; label: string }> = [
  { value: "claim", label: "Claim card" },
  { value: "source", label: "Source" },
  { value: "field_log", label: "Field observation" },
  { value: "trial_measurement", label: "Trial measurement" },
  { value: "trial_observation", label: "Trial observation" },
  { value: "commercial_artifact", label: "Commercial record" },
  { value: "outcome_pattern", label: "Outcome pattern" },
];

type ReviewedKind = "trial_measurement" | "trial_observation" | "commercial_artifact";

/**
 * Handbook PROOF-2: one drawer for an item an outward figure rests on. Open its
 * source, compare the definitions it was counted under, record a rival, accept it
 * for the scope you reviewed, or withdraw it. Withdrawal is appended to a record
 * that names what it withdrew and why; it controls what AXIOM produces from now
 * on and does not recall a copy that was already downloaded.
 */
export function ReviewDrawer({ onClose }: { onClose: () => void }) {
  const blueprintId = useBlueprint((state) => state.blueprintId);
  const nodes = useBlueprint((state) => state.nodes);
  const sources = useBlueprint((state) => state.sources);
  const logs = useBlueprint((state) => state.logs);
  const [kind, setKind] = useState<SubjectKind>("claim");
  const [subjectId, setSubjectId] = useState("");
  const [view, setView] = useState<ReviewDrawerView | null>(null);
  const [sourceText, setSourceText] = useState<string | null>(null);
  const [actor, setActor] = useState("");
  const [reason, setReason] = useState("");
  const [rival, setRival] = useState("");
  const [distinguishing, setDistinguishing] = useState("");
  const [scope, setScope] = useState("");
  const [rationale, setRationale] = useState("");
  const [decision, setDecision] = useState<"accepted" | "rejected" | "inconclusive">("accepted");
  /** PROOF-2 / F-06: an independent review is a different person, named as such. */
  const [reviewerRole, setReviewerRole] = useState<"operator" | "independent">("operator");
  const [reviewerRef, setReviewerRef] = useState("");
  /** F-01: the figure the reviewer got, and evidence that cuts against it. */
  const [reproduced, setReproduced] = useState("");
  const [contrary, setContrary] = useState("");
  const [compare, setCompare] = useState<[number, number]>([0, 1]);
  const [showCompare, setShowCompare] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const options = useMemo(() => {
    if (kind === "claim") {
      return nodes
        .filter((node) => node.data.family === "evidence")
        .map((node) => ({ id: node.id, label: node.data.title || node.id }));
    }
    if (kind === "source") {
      return sources.map((source) => ({ id: source.id, label: `${source.title} v${source.version}` }));
    }
    if (kind === "field_log") {
      return logs.map((log) => ({ id: log.id, label: log.observation.slice(0, 60) }));
    }
    return null;
  }, [kind, nodes, sources, logs]);

  const fail = (problem: unknown) =>
    setError(
      problem instanceof ApiError || problem instanceof Error ? problem.message : "That did not work.",
    );

  const load = async (nextKind: SubjectKind = kind, nextId: string = subjectId) => {
    if (!blueprintId || !nextId.trim()) return;
    setError(null);
    try {
      setView(await api.reviewDrawer(blueprintId, nextKind, nextId.trim()));
    } catch (problem) {
      setView(null);
      fail(problem);
    }
  };

  useEffect(() => {
    setView(null);
    setSourceText(null);
    setShowCompare(false);
    setNotice(null);
    if (subjectId) void load(kind, subjectId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, subjectId, blueprintId]);

  const run = async (action: () => Promise<unknown>, message: string) => {
    setError(null);
    try {
      await action();
      setNotice(message);
      await load();
    } catch (problem) {
      fail(problem);
    }
  };

  const openSource = async () => {
    if (!view?.source) return;
    try {
      const detail = await api.readSource(view.source.id);
      setSourceText(detail.text);
    } catch (problem) {
      fail(problem);
    }
  };

  const withdrawn = view?.state === "withdrawn";
  const standing = view?.withdrawals.filter((entry) => entry.action === "withdraw").at(-1) ?? null;
  const [first, second] = compare;
  const left = view?.definitions[first];
  const right = view?.definitions[second];
  const changes = left && right ? compareDefinitions(left, right) : [];
  const reviewable =
    kind === "trial_measurement" || kind === "trial_observation" || kind === "commercial_artifact";

  return (
    <div className="drawer" role="dialog" aria-modal="true" aria-label="Review drawer" id="review-drawer">
      <header className="drawer__head">
        <h2>Review</h2>
        <button type="button" className="quiet small" onClick={onClose}>
          Close
        </button>
      </header>
      <section className="drawer__body">
        <div className="two-up">
          <label className="mini-field" htmlFor="drawer-kind">
            <span>What to review</span>
            <select
              id="drawer-kind"
              value={kind}
              onChange={(event) => {
                setKind(event.target.value as SubjectKind);
                setSubjectId("");
              }}
            >
              {KINDS.map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {entry.label}
                </option>
              ))}
            </select>
          </label>
          {options ? (
            <label className="mini-field" htmlFor="drawer-subject">
              <span>Item</span>
              <select
                id="drawer-subject"
                value={subjectId}
                onChange={(event) => setSubjectId(event.target.value)}
              >
                <option value="">choose one</option>
                {options.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <label className="mini-field" htmlFor="drawer-subject-id">
              <span>Item id</span>
              <input
                id="drawer-subject-id"
                value={subjectId}
                onChange={(event) => setSubjectId(event.target.value)}
              />
            </label>
          )}
        </div>

        {error && (
          <p id="drawer-error" role="alert" className="error-text">
            {error}
          </p>
        )}
        {notice && (
          <p id="drawer-notice" role="status" className="small">
            {notice}
          </p>
        )}
        {!view && !error && <p className="hint">Choose an item to see where it can go and why.</p>}

        {view && (
          <>
            <h3 id="drawer-subject-label">{view.subject.label}</h3>
            <p id="drawer-state" data-state={view.state} className="small">
              {withdrawn && standing
                ? `Withdrawn by ${standing.actor}: ${standing.reason}`
                : "Standing: nothing has withdrawn it."}
            </p>
            <ul id="drawer-destinations" className="log-list">
              {DESTINATIONS.map((destination) => (
                <li
                  key={destination}
                  data-destination={destination}
                  data-permitted={view.destinations[destination].permitted ? "yes" : "no"}
                >
                  {destinationLine(destination, view.destinations[destination])}
                </li>
              ))}
            </ul>
            {Object.entries(view.reasons).map(([key, why]) => (
              <p key={key} className="small muted" data-reason={key}>
                {why[0]}
              </p>
            ))}

            <div className="row" id="drawer-actions">
              <button
                id="drawer-open-source"
                type="button"
                className="button button--quiet"
                disabled={!view.actions.open_source}
                onClick={() => void openSource()}
              >
                Open source
              </button>
              <button
                id="drawer-compare-definitions"
                type="button"
                className="button button--quiet"
                disabled={!view.actions.compare_definitions}
                onClick={() => {
                  setCompare([Math.max(0, view.definitions.length - 2), view.definitions.length - 1]);
                  setShowCompare((current) => !current);
                }}
              >
                Compare definitions
              </button>
            </div>
            {view.source && (
              <p className="small muted" id="drawer-source-line">
                Source: {view.source.title} v{view.source.version} ({view.source.scope})
              </p>
            )}
            {sourceText !== null && (
              <pre id="drawer-source-text" className="small">
                {sourceText}
              </pre>
            )}
            {showCompare && left && right && (
              <div id="drawer-definition-compare">
                <p className="small">
                  {left.definition_key}: version {left.version} against version {right.version}
                </p>
                {view.definitions.length > 2 && (
                  <div className="two-up">
                    <select
                      id="drawer-compare-a"
                      aria-label="First version"
                      value={first}
                      onChange={(event) => setCompare([Number(event.target.value), second])}
                    >
                      {view.definitions.map((definition, index) => (
                        <option key={definition.id} value={index}>
                          version {definition.version}
                        </option>
                      ))}
                    </select>
                    <select
                      id="drawer-compare-b"
                      aria-label="Second version"
                      value={second}
                      onChange={(event) => setCompare([first, Number(event.target.value)])}
                    >
                      {view.definitions.map((definition, index) => (
                        <option key={definition.id} value={index}>
                          version {definition.version}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                {changes.length === 0 ? (
                  <p className="small">The two versions say the same thing.</p>
                ) : (
                  <ul>
                    {changes.map((change) => (
                      <li key={change.field} data-changed={change.field}>
                        {change.label}: “{change.before}” → “{change.after}”
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            <label className="mini-field" htmlFor="drawer-actor">
              <span>Your name</span>
              <input id="drawer-actor" value={actor} onChange={(event) => setActor(event.target.value)} />
            </label>

            <h3>Rivals</h3>
            <ul id="drawer-rivals" className="log-list">
              {view.rivals.map((entry) => (
                <li key={entry.id}>
                  {entry.rival}{" "}
                  <span className="small muted">
                    Would tell them apart: {entry.distinguishing_observation} ({entry.recorded_by})
                  </span>
                </li>
              ))}
              {view.rivals.length === 0 && <li className="hint">No rival recorded.</li>}
            </ul>
            {view.actions.record_rival && (
              <>
                <label className="mini-field" htmlFor="drawer-rival">
                  <span>A competing explanation</span>
                  <textarea
                    id="drawer-rival"
                    rows={2}
                    value={rival}
                    onChange={(event) => setRival(event.target.value)}
                  />
                </label>
                <label className="mini-field" htmlFor="drawer-distinguishing">
                  <span>What would tell the two apart</span>
                  <textarea
                    id="drawer-distinguishing"
                    rows={2}
                    value={distinguishing}
                    onChange={(event) => setDistinguishing(event.target.value)}
                  />
                </label>
                <button
                  id="drawer-record-rival"
                  type="button"
                  className="button button--quiet"
                  disabled={!actor.trim() || !rival.trim() || !distinguishing.trim()}
                  onClick={() =>
                    void run(async () => {
                      await api.recordRival(blueprintId!, {
                        subject_kind: kind,
                        subject_id: subjectId,
                        rival: rival.trim(),
                        distinguishing_observation: distinguishing.trim(),
                        recorded_by: actor.trim(),
                      });
                      setRival("");
                      setDistinguishing("");
                    }, "Rival recorded.")
                  }
                >
                  Record rival
                </button>
              </>
            )}

            {reviewable && (
              <section id="drawer-accept">
                <h3>Accept for this scope</h3>
                <ul className="log-list">
                  {view.reviews.map((review) => (
                    <li key={review.id}>
                      {review.decision} by {review.reviewer} for “{review.signed_off_scope}”{" "}
                      {review.current ? "" : "(superseded)"}
                    </li>
                  ))}
                  {view.reviews.length === 0 && <li className="hint">No review recorded yet.</li>}
                </ul>
                <label className="mini-field" htmlFor="drawer-scope">
                  <span>The scope you reviewed</span>
                  <input id="drawer-scope" value={scope} onChange={(event) => setScope(event.target.value)} />
                </label>
                <label className="mini-field" htmlFor="drawer-rationale">
                  <span>Why</span>
                  <textarea
                    id="drawer-rationale"
                    rows={2}
                    value={rationale}
                    onChange={(event) => setRationale(event.target.value)}
                  />
                </label>
                <label className="mini-field" htmlFor="drawer-decision">
                  <span>Decision</span>
                  <select
                    id="drawer-decision"
                    value={decision}
                    onChange={(event) => setDecision(event.target.value as typeof decision)}
                  >
                    <option value="accepted">accepted</option>
                    <option value="rejected">rejected</option>
                    <option value="inconclusive">inconclusive</option>
                  </select>
                </label>
                <label className="mini-field" htmlFor="drawer-reviewer-role">
                  <span>Reviewing as</span>
                  <select
                    id="drawer-reviewer-role"
                    value={reviewerRole}
                    onChange={(event) =>
                      setReviewerRole(event.target.value as "operator" | "independent")
                    }
                  >
                    <option value="operator">operator (not independent)</option>
                    <option value="independent">independent (somebody else)</option>
                  </select>
                </label>
                <label className="mini-field" htmlFor="drawer-reviewer-ref">
                  <span>Reviewer reference (optional)</span>
                  <input
                    id="drawer-reviewer-ref"
                    value={reviewerRef}
                    onChange={(event) => setReviewerRef(event.target.value)}
                  />
                </label>
                <label className="mini-field" htmlFor="drawer-reproduced">
                  <span>Reproduced value (the figure you got)</span>
                  <input
                    id="drawer-reproduced"
                    value={reproduced}
                    onChange={(event) => setReproduced(event.target.value)}
                  />
                </label>
                <label className="mini-field" htmlFor="drawer-contrary">
                  <span>Contrary evidence</span>
                  <textarea
                    id="drawer-contrary"
                    rows={2}
                    value={contrary}
                    onChange={(event) => setContrary(event.target.value)}
                  />
                </label>
                <p className="small muted">
                  A measured figure is accepted with the figure you reproduced: the server compares
                  it with the original and keeps both. Nothing is filled in for you.
                </p>
                <button
                  id="drawer-accept-scope"
                  type="button"
                  className="button"
                  disabled={!view.actions.accept_for_scope || !actor.trim() || !scope.trim() || !rationale.trim()}
                  onClick={() =>
                    void run(
                      () =>
                        api.acceptForScope(blueprintId!, {
                          subject_type: kind as ReviewedKind,
                          subject_id: subjectId,
                          proposed_verdict: scope.trim(),
                          reviewer_role: reviewerRole,
                          reviewer: actor.trim(),
                          // A blank reference or figure is left out, never defaulted.
                          ...(reviewerRef.trim() ? { reviewer_ref: reviewerRef.trim() } : {}),
                          signed_off_scope: scope.trim(),
                          rationale: rationale.trim(),
                          ...(reproduced.trim()
                            ? { reproduced_quantity: reproduced.trim() }
                            : {}),
                          ...(contrary.trim() ? { contrary_evidence: contrary.trim() } : {}),
                          decision,
                        }),
                      "Review recorded for that scope.",
                    )
                  }
                >
                  Accept for this scope
                </button>
              </section>
            )}

            <section id="drawer-withdraw-section">
              <h3>{withdrawn ? "Reinstate" : "Withdraw"}</h3>
              <p className="small muted" id="drawer-withdraw-note">
                {view.note}
              </p>
              <label className="mini-field" htmlFor="drawer-reason">
                <span>Reason</span>
                <textarea
                  id="drawer-reason"
                  rows={2}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                />
              </label>
              {view.actions.withdraw && (
                <button
                  id="drawer-withdraw"
                  type="button"
                  className="button"
                  disabled={withdrawalProblem(reason, actor) !== null}
                  onClick={() =>
                    void run(async () => {
                      await api.withdraw(blueprintId!, {
                        subject_kind: kind,
                        subject_id: subjectId,
                        reason: reason.trim(),
                        actor: actor.trim(),
                      });
                      setReason("");
                    }, "Withdrawn. It no longer leaves the app in an export, a print or a provider packet.")
                  }
                >
                  Withdraw
                </button>
              )}
              {view.actions.reinstate && standing && (
                <button
                  id="drawer-reinstate"
                  type="button"
                  className="button button--quiet"
                  disabled={withdrawalProblem(reason, actor) !== null}
                  onClick={() =>
                    void run(async () => {
                      await api.reinstate(blueprintId!, standing.id, {
                        reason: reason.trim(),
                        actor: actor.trim(),
                      });
                      setReason("");
                    }, "Reinstated. Sharing it again is a separate decision.")
                  }
                >
                  Reinstate
                </button>
              )}
              <ul id="drawer-history" className="log-list">
                {view.withdrawals.map((entry) => (
                  <li key={entry.id} data-action={entry.action}>
                    {entry.action} by {entry.actor} on {entry.recorded_at.slice(0, 10)}: {entry.reason}
                  </li>
                ))}
              </ul>
            </section>
          </>
        )}
      </section>
    </div>
  );
}
