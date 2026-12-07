import { useEffect, useState } from "react";
import { api, type FieldLog } from "../api/client";
import { convertQuantity, isQuantity, logConversion, unitOptions } from "../domain/fieldlog";
import type { CardData } from "../domain/types";
import type { Currency } from "../domain/units";
import { useBlueprint } from "../state/blueprint";

const INPUTS: Array<{ key: keyof CardData; label: string; unit: string }> = [
  { key: "activeSeconds", label: "Active time", unit: "seconds / order" },
  { key: "setupSeconds", label: "Setup time", unit: "seconds / batch" },
  { key: "availableSeconds", label: "Pool availability", unit: "seconds / week" },
  { key: "unitPriceCents", label: "Price", unit: "cents / order" },
  { key: "fixedWeeklyCents", label: "Fixed weekly cost", unit: "cents" },
  { key: "requestedUnits", label: "Requested volume", unit: "orders / week" },
  // Elapsed time has its own field: a calendar day is not occupied work.
  { key: "elapsedDays", label: "Elapsed time", unit: "days / case" },
];

/**
 * The Field Log keeps observations apart from the graph and from evidence
 * review. Saving a log changes nothing; "Use this input" is a second, explicit
 * act with an old→new preview. A contradiction can be stored without erasing
 * the observation it disagrees with.
 */
export function FieldLogDrawer({ onClose }: { onClose: () => void }) {
  const nodes = useBlueprint((state) => state.nodes);
  const sources = useBlueprint((state) => state.sources);
  const logs = useBlueprint((state) => state.logs);
  const addLog = useBlueprint((state) => state.addLog);
  const applyLogInput = useBlueprint((state) => state.applyLogInput);
  const refreshLogs = useBlueprint((state) => state.refreshLogs);
  const updateNodeData = useBlueprint((state) => state.updateNodeData);

  const currency: Currency =
    nodes.find((node) => node.data.family === "economics")?.data.currency === "USD"
      ? "USD"
      : "CAD";
  const [nodeId, setNodeId] = useState("print");
  const [inputKey, setInputKey] = useState<string>("activeSeconds");
  const [sourceId, setSourceId] = useState("");
  const [observedAt, setObservedAt] = useState(new Date().toISOString().slice(0, 10));
  const [role, setRole] = useState("");
  const [questionId, setQuestionId] = useState("");
  const [sourceType, setSourceType] = useState("operator_report");
  const [scope, setScope] = useState("one timed run");
  const [observation, setObservation] = useState("");
  const [value, setValue] = useState("");
  const [unit, setUnit] = useState("seconds");
  const [numerator, setNumerator] = useState("");
  const [denominator, setDenominator] = useState("");
  const [verdict, setVerdict] = useState<"supported" | "contradicted" | "unresolved">("unresolved");
  const [share, setShare] = useState<"private" | "shareable">("private");
  const quantity = isQuantity(inputKey) ? inputKey : "activeSeconds";
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<FieldLog | null>(null);
  const [busy, setBusy] = useState(false);

  // Keep the unit selector honest: a value is meaningless without its unit, and
  // only the units that fit this field are offered.
  useEffect(() => {
    const options = unitOptions(quantity, currency);
    setUnit(options[0]?.unit ?? "seconds");
  }, [quantity, currency]);

  const save = async () => {
    setError(null);
    if (!observation.trim() || !scope.trim()) {
      setError("An observation needs a sample scope and a sentence.");
      return;
    }
    setBusy(true);
    try {
      await addLog({
        node_id: nodeId,
        input_key: inputKey || null,
        source_id: sourceId || null,
        observed_at: observedAt,
        contact_role: role.trim() || null,
        question_id: questionId.trim() || null,
        source_type: sourceType,
        sample_scope: scope,
        observation: observation.trim(),
        value_text: value.trim() || null,
        unit: value.trim() ? unit : null,
        numerator: numerator.trim() ? Number(numerator) : null,
        denominator: denominator.trim() ? Number(denominator) : null,
        verdict,
        share_scope: share,
      });
      setObservation("");
      setValue("");
      setNumerator("");
      setDenominator("");
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Could not save the observation.");
    } finally {
      setBusy(false);
    }
  };

  const conversion = convertQuantity({
    key: quantity,
    text: value,
    unit,
    currency,
  });

  const oldValue = (log: FieldLog): string => {
    const node = nodes.find((candidate) => candidate.id === log.node_id);
    if (!node || !log.input_key) return "unknown";
    const current = node.data[log.input_key as keyof CardData];
    return typeof current === "number" ? String(current) : "unknown";
  };

  const setVerdictFor = async (
    log: FieldLog,
    next: "supported" | "contradicted" | "unresolved",
  ) => {
    try {
      await api.setLogVerdict(log.id, next);
      if (next === "contradicted") {
        // A contradiction reopens the claim it points at, not just the log.
        const node = nodes.find((candidate) => candidate.id === log.node_id);
        if (node?.data.family === "evidence") {
          updateNodeData(node.id, { review: "contradicted" });
        }
      }
      await refreshLogs();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Could not change the verdict.");
    }
  };

  const deleteRow = async (log: FieldLog) => {
    try {
      await api.deleteLog(log.id);
      await refreshLogs();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Could not delete the observation.");
    }
  };

  return (
    <div className="drawer" role="dialog" aria-modal="true" aria-label="Field log">
      <header className="drawer__head">
        <h2>Field log</h2>
        <button type="button" className="quiet small" onClick={onClose}>
          Close
        </button>
      </header>

      <section className="drawer__body">
        <h3>Record an observation</h3>
        <div className="two-up">
          <label className="mini-field" htmlFor="log-date">
            <span>Observed</span>
            <input id="log-date" type="date" value={observedAt} onChange={(event) => setObservedAt(event.target.value)} />
          </label>
          <label className="mini-field" htmlFor="log-role">
            <span>Contact role</span>
            <input id="log-role" type="text" value={role} placeholder="role (optional)" onChange={(event) => setRole(event.target.value)} />
          </label>
        </div>
        <label className="mini-field" htmlFor="log-question">
          <span>Question ID (optional)</span>
          <input id="log-question" type="text" value={questionId} onChange={(event) => setQuestionId(event.target.value)} />
        </label>
        <div className="two-up">
          <label className="mini-field" htmlFor="log-node">
            <span>Card</span>
            <select id="log-node" value={nodeId} onChange={(event) => setNodeId(event.target.value)}>
              {nodes.map((node) => (
                <option key={node.id} value={node.id}>
                  {node.data.title}
                </option>
              ))}
            </select>
          </label>
          <label className="mini-field" htmlFor="log-input">
            <span>Bears on</span>
            <select id="log-input" value={inputKey} onChange={(event) => setInputKey(event.target.value)}>
              {INPUTS.map((entry) => (
                <option key={String(entry.key)} value={String(entry.key)}>
                  {entry.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="two-up">
          <label className="mini-field" htmlFor="log-value">
            <span>Value in “{unit || "native unit"}”</span>
            <input id="log-value" type="text" inputMode="numeric" value={value} onChange={(event) => setValue(event.target.value)} />
          </label>
          <label className="mini-field" htmlFor="log-unit">
            <span>Unit</span>
            <input
              id="log-unit"
              type="text"
              list="log-unit-options"
              value={unit}
              onChange={(event) => setUnit(event.target.value)}
            />
            <datalist id="log-unit-options">
              {unitOptions(quantity, currency).map((option) => (
                <option key={option.id} value={option.unit}>
                  {option.label}
                </option>
              ))}
            </datalist>
          </label>
        </div>
        {conversion.status === "ok" ? (
          <p className="hint" id="log-conversion">
            Stored as {conversion.value} {conversion.canonical}
            {conversion.note ? ` (${conversion.note})` : ""}.
          </p>
        ) : (
          <p className="hint warn-text" id="log-conversion">
            {conversion.reason} The observation is kept; Apply stays disabled until the unit resolves.
          </p>
        )}
        <div className="two-up">
          <label className="mini-field" htmlFor="log-numerator">
            <span>Numerator (optional)</span>
            <input id="log-numerator" type="number" min={0} value={numerator} onChange={(event) => setNumerator(event.target.value)} />
          </label>
          <label className="mini-field" htmlFor="log-denominator">
            <span>Denominator (optional)</span>
            <input id="log-denominator" type="number" min={1} value={denominator} onChange={(event) => setDenominator(event.target.value)} />
          </label>
        </div>
        <div className="two-up">
          <label className="mini-field" htmlFor="log-source">
            <span>Source</span>
            <select id="log-source" value={sourceId} onChange={(event) => setSourceId(event.target.value)}>
              <option value="">none</option>
              {sources.map((source) => (
                <option key={source.id} value={source.id}>
                  {source.title}
                </option>
              ))}
            </select>
          </label>
          <label className="mini-field" htmlFor="log-source-type">
            <span>Basis</span>
            <select id="log-source-type" value={sourceType} onChange={(event) => setSourceType(event.target.value)}>
              <option value="synthetic">synthetic</option>
              <option value="public_document">public document</option>
              <option value="operator_report">operator report</option>
              <option value="observed_record">observed record</option>
            </select>
          </label>
        </div>
        <label className="mini-field" htmlFor="log-scope">
          <span>Sample scope</span>
          <input id="log-scope" type="text" value={scope} onChange={(event) => setScope(event.target.value)} />
        </label>
        <label className="mini-field" htmlFor="log-observation">
          <span>Observation</span>
          <textarea id="log-observation" rows={3} value={observation} onChange={(event) => setObservation(event.target.value)} />
        </label>
        <div className="two-up">
          <label className="mini-field" htmlFor="log-verdict">
            <span>Verdict</span>
            <select id="log-verdict" value={verdict} onChange={(event) => setVerdict(event.target.value as typeof verdict)}>
              <option value="unresolved">unresolved</option>
              <option value="supported">supported</option>
              <option value="contradicted">contradicted</option>
            </select>
          </label>
          <label className="mini-field" htmlFor="log-share">
            <span>Share</span>
            <select id="log-share" value={share} onChange={(event) => setShare(event.target.value as typeof share)}>
              <option value="private">private</option>
              <option value="shareable">shareable</option>
            </select>
          </label>
        </div>
        <button id="save-log" type="button" className="button" disabled={busy} onClick={() => void save()}>
          Save observation
        </button>
        {error && (
          <p id="log-error" role="alert" className="error-text">
            {error}
          </p>
        )}

        <h3>Observations</h3>
        <ul className="log-list" id="log-list">
          {logs.map((log) => (
            <li key={log.id} className={`log log--${log.verdict}`}>
              <div className="log__meta">
                <span>{log.observed_at}</span>
                <span className={`badge badge--${log.verdict}`}>{log.verdict}</span>
                <span className="small muted">{log.source_type}</span>
              </div>
              <p>{log.observation}</p>
              <p className="small muted">
                {log.node_id}
                {log.input_key ? ` · ${log.input_key}` : ""}
                {log.value_text ? ` · ${log.value_text} ${log.unit ?? ""}` : ""} · {log.sample_scope}
                {log.contact_role ? ` · ${log.contact_role}` : ""}
                {log.question_id ? ` · ${log.question_id}` : ""}
                {log.numerator !== null && log.denominator !== null
                  ? ` · ${log.numerator}/${log.denominator}`
                  : ""}
              </p>
              <div className="row">
                <button
                  id={`toggle-log-share-${log.id}`}
                  type="button"
                  className="button button--quiet"
                  onClick={async () => {
                    try {
                      await api.setLogShare(
                        log.id,
                        log.share_scope === "shareable" ? "private" : "shareable",
                      );
                      await refreshLogs();
                    } catch (problem) {
                      setError(
                        problem instanceof Error
                          ? problem.message
                          : "Could not change the observation scope.",
                      );
                    }
                  }}
                >
                  {log.share_scope === "shareable" ? "Make private" : "Make shareable"}
                </button>
                <button
                  id={`log-supports-${log.id}`}
                  type="button"
                  className="button button--quiet"
                  aria-pressed={log.verdict === "supported"}
                  onClick={() => void setVerdictFor(log, "supported")}
                >
                  Supports
                </button>
                <button
                  id={`log-contradicts-${log.id}`}
                  type="button"
                  className="button button--quiet"
                  aria-pressed={log.verdict === "contradicted"}
                  onClick={() => void setVerdictFor(log, "contradicted")}
                >
                  Contradicts
                </button>
                <button
                  id={`log-context-${log.id}`}
                  type="button"
                  className="button button--quiet"
                  aria-pressed={log.verdict === "unresolved"}
                  onClick={() => void setVerdictFor(log, "unresolved")}
                >
                  Keep as context
                </button>
                <button
                  id={`delete-log-${log.id}`}
                  type="button"
                  className="button button--quiet danger"
                  onClick={() => void deleteRow(log)}
                >
                  Delete
                </button>
                {log.input_key && log.value_text && (
                  <button
                    id={`use-log-${log.id}`}
                    type="button"
                    className="button button--quiet"
                    onClick={() => setPreview(log)}
                  >
                    Use this input
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
        {logs.length === 0 && <p className="hint">No observations yet.</p>}

        {preview && (
          <div className="input-preview" id="input-preview" role="dialog" aria-label="Input preview">
            <h3>Preview the change</h3>
            {(() => {
              const previewConversion = logConversion(preview, currency);
              return previewConversion.status === "ok" ? (
                <p>
                  <code>{preview.input_key}</code> on <strong>{preview.node_id}</strong>:{" "}
                  <span className="old">{oldValue(preview)}</span> →{" "}
                  <span className="new">
                    {previewConversion.value} {previewConversion.canonical}
                  </span>
                </p>
              ) : (
                <p className="warn-text" id="input-preview-reason">
                  {previewConversion.reason} Nothing is applied; the observation stays as recorded
                  context.
                </p>
              );
            })()}
            <p className="small muted">
              This writes a new branch revision. The observation stays in the log, and the field
              records which observation produced it.
            </p>
            <div className="row">
              <button
                id="apply-input"
                type="button"
                className="button"
                disabled={logConversion(preview, currency).status !== "ok"}
                onClick={() => {
                  applyLogInput(preview);
                  setPreview(null);
                }}
              >
                Use this input
              </button>
              <button id="cancel-input" type="button" className="button button--quiet" onClick={() => setPreview(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
