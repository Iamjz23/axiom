import { useEffect, useState } from "react";
import { api, type DecisionRun } from "../api/client";
import { projectGraph } from "../domain/project";
import { useBlueprint } from "../state/blueprint";

/**
 * AI-1 Stress, Audit and Teach/defend: the three skills a person runs on a frozen board,
 * each with the inputs its contract names. Nothing here changes the branch; a result is
 * read, and what it points at is fixed on the board by the person.
 */
export type RunScrutiny = (
  action: "audit" | "stress" | "teach-defend",
  args: Record<string, unknown>,
  targetId: string | null,
) => void;

type Props = {
  busy: boolean;
  run: RunScrutiny;
  payload: Record<string, unknown> | undefined;
  /** The one passage the request carries, cited as excerpt `ex_1`. */
  hasPassage: boolean;
  /** The selected process card, or null. */
  target: () => string | null;
};

const CLAIM_TOPICS = ["wait_time", "cash", "capacity", "demand", "quality", "other"] as const;
const SCENARIO_KINDS = ["spike", "skeptical_buyer", "slow_handoff", "price_cut"] as const;
const SCENARIO_LABELS: Record<(typeof SCENARIO_KINDS)[number], string> = {
  spike: "Demand spike",
  skeptical_buyer: "Skeptical buyer",
  slow_handoff: "Slow handoff",
  price_cut: "Price cut",
};

type Row = Record<string, unknown>;
const rows = (value: unknown): Row[] => (Array.isArray(value) ? (value as Row[]) : []);
const text = (value: unknown): string => (typeof value === "string" ? value : "");

function Abstained({ payload }: { payload: Record<string, unknown> }) {
  if (!payload.abstained) return null;
  return (
    <p className="banner" role="status" id="scrutiny-abstained">
      Abstained: {text(payload.abstention_reason) || "no reason was recorded."}
    </p>
  );
}

export function AuditForm({ busy, run, payload, hasPassage }: Props) {
  const blueprintId = useBlueprint((state) => state.blueprintId);
  const [scope, setScope] = useState<"evidence" | "gates" | "ownership">("evidence");
  const [statements, setStatements] = useState<Array<{ topic: string; text: string }>>([]);
  const [runs, setRuns] = useState<DecisionRun[]>([]);
  const [checked, setChecked] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!blueprintId) return;
    let live = true;
    api
      .listDecisionRuns(blueprintId)
      .then((listing) => {
        if (live) setRuns(listing.items);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [blueprintId]);

  const submit = () =>
    run(
      "audit",
      {
        scope,
        statements: statements
          .filter((statement) => statement.text.trim())
          .slice(0, 8)
          .map((statement, index) => ({
            id: `s${index + 1}`,
            claim_topic: statement.topic,
            text: statement.text.trim().slice(0, 300),
            excerpt_id: "ex_1",
          })),
        decisions: runs
          .filter((item) => checked[item.id])
          .slice(0, 8)
          .map((item) => ({
            id: item.id,
            decided_rev: item.candidate_rev,
            text: item.metric.slice(0, 300),
          })),
      },
      null,
    );

  return (
    <>
      <p className="hint">
        Audit reads this branch&apos;s evidence cards and gates, the statements you list and the
        frozen decisions you tick. A statement is supported only by the attached passage, and only
        when that passage is about the claim&apos;s own subject.
      </p>
      <label className="mini-field" htmlFor="audit-scope">
        <span>Scope</span>
        <select
          id="audit-scope"
          value={scope}
          onChange={(event) => setScope(event.target.value as typeof scope)}
        >
          <option value="evidence">evidence</option>
          <option value="gates">gates</option>
          <option value="ownership">ownership</option>
        </select>
      </label>
      <fieldset className="mini-field" id="audit-statements">
        <legend>Statements to check against the attached passage (ex_1)</legend>
        {!hasPassage && (
          <p className="hint" id="audit-no-passage">
            Attach a bookmarked passage or a shareable source above; a statement with no passage
            cannot be supported.
          </p>
        )}
        {statements.map((statement, index) => (
          <div className="row" key={index}>
            <select
              aria-label={`Statement ${index + 1} subject`}
              value={statement.topic}
              onChange={(event) =>
                setStatements((current) =>
                  current.map((item, at) => (at === index ? { ...item, topic: event.target.value } : item)),
                )
              }
            >
              {CLAIM_TOPICS.map((topic) => (
                <option key={topic} value={topic}>
                  {topic.replace("_", " ")}
                </option>
              ))}
            </select>
            <input
              type="text"
              aria-label={`Statement ${index + 1} text`}
              maxLength={300}
              value={statement.text}
              onChange={(event) =>
                setStatements((current) =>
                  current.map((item, at) => (at === index ? { ...item, text: event.target.value } : item)),
                )
              }
            />
            <button
              type="button"
              className="quiet small"
              onClick={() => setStatements((current) => current.filter((_, at) => at !== index))}
            >
              Remove
            </button>
          </div>
        ))}
        <button
          type="button"
          id="audit-add-statement"
          className="button button--quiet"
          disabled={statements.length >= 8}
          onClick={() => setStatements((current) => [...current, { topic: "demand", text: "" }])}
        >
          Add a statement
        </button>
      </fieldset>
      {runs.length > 0 && (
        <fieldset className="mini-field" id="audit-decisions">
          <legend>Frozen decisions to check for staleness</legend>
          {runs.slice(0, 8).map((item) => (
            <label className="row" key={item.id} htmlFor={`audit-run-${item.id}`}>
              <input
                id={`audit-run-${item.id}`}
                type="checkbox"
                checked={Boolean(checked[item.id])}
                onChange={(event) => setChecked((current) => ({ ...current, [item.id]: event.target.checked }))}
              />
              <span className="small">
                {item.id} · {item.metric} · revision {item.candidate_rev}
              </span>
            </label>
          ))}
        </fieldset>
      )}
      <button id="run-audit" type="button" className="button" disabled={busy} onClick={submit}>
        Run Audit
      </button>
      {payload && payload.scope !== undefined && (
        <div id="audit-result" className="action-preview">
          <Abstained payload={payload} />
          <p>
            <strong>Holds:</strong> {String(payload.hold_count ?? 0)} · <strong>Releases:</strong>{" "}
            {String(payload.release_count ?? 0)}
          </p>
          <ul id="audit-findings">
            {rows(payload.findings).map((finding) => (
              <li key={text(finding.node_id)}>
                {text(finding.decision)}: {text(finding.finding)}
                {text(finding.missing_fact) ? ` Missing: ${text(finding.missing_fact)}` : ""}
              </li>
            ))}
          </ul>
          <p>
            <strong>Unsupported statements:</strong>{" "}
            {rows(payload.unsupported_statements).length === 0 ? "none" : ""}
          </p>
          <ul id="audit-unsupported">
            {rows(payload.unsupported_statements).map((item) => (
              <li key={text(item.statement_id)} data-statement={text(item.statement_id)}>
                {text(item.statement_id)} ({text(item.claim_topic)}): {text(item.reason)}
              </li>
            ))}
          </ul>
          {rows(payload.missing_checks).length > 0 && (
            <>
              <p>
                <strong>Missing checks:</strong>
              </p>
              <ul id="audit-missing">
                {rows(payload.missing_checks).map((item) => (
                  <li key={`${text(item.node_id)}-${text(item.check)}`}>
                    {text(item.node_id)}: {text(item.check)}
                  </li>
                ))}
              </ul>
            </>
          )}
          {rows(payload.stale_decisions).length > 0 && (
            <>
              <p>
                <strong>Stale decisions:</strong>
              </p>
              <ul id="audit-stale">
                {rows(payload.stale_decisions).map((item) => (
                  <li key={text(item.decision_id)}>
                    {text(item.decision_id)}: decided at revision {String(item.decided_rev)}, branch is at{" "}
                    {String(item.current_rev)}
                  </li>
                ))}
              </ul>
            </>
          )}
          {rows(payload.corrections).length > 0 && (
            <>
              <p>
                <strong>Corrections:</strong>
              </p>
              <ul id="audit-corrections">
                {rows(payload.corrections).map((item) => (
                  <li key={`${text(item.target_id)}-${text(item.kind)}`}>
                    {text(item.kind)} {text(item.target_id)}: {text(item.correction)}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </>
  );
}

export function StressForm({ busy, run, payload, hasPassage, target }: Props) {
  const nodes = useBlueprint((state) => state.nodes);
  const edges = useBlueprint((state) => state.edges);
  const requestedUnits = useBlueprint((state) => state.requestedUnits);
  const boardCapacity = projectGraph(nodes, edges, requestedUnits).result?.feasible?.units ?? null;

  const [lever, setLever] = useState<"capacity" | "demand" | "handoff" | "price">("capacity");
  const [magnitude, setMagnitude] = useState("2000");
  const [demand, setDemand] = useState("");
  const [capacity, setCapacity] = useState("");
  const [patch, setPatch] = useState("0");
  const [budget, setBudget] = useState("4");
  const [kinds, setKinds] = useState<Record<string, boolean>>({ spike: true, skeptical_buyer: true });
  const [sourced, setSourced] = useState(false);

  const demandUnits = demand === "" ? requestedUnits : Number(demand);
  const capacityUnits = capacity === "" ? boardCapacity : Number(capacity);
  const valid =
    Number.isInteger(demandUnits) &&
    demandUnits >= 0 &&
    capacityUnits !== null &&
    Number.isInteger(capacityUnits) &&
    capacityUnits >= 0 &&
    Number.isInteger(Number(magnitude)) &&
    Number(magnitude) >= 500 &&
    Number(magnitude) <= 10_000;

  const submit = () => {
    const scenarios = SCENARIO_KINDS.filter((kind) => kinds[kind]).map((kind) => ({
      id: kind.replace("_", "-"),
      kind,
      magnitude_bps: kind === "spike" ? Number(magnitude) : 0,
    }));
    run(
      "stress",
      {
        lever,
        magnitude_bps: Number(magnitude),
        contract: { demand_units: demandUnits, capacity_units: capacityUnits },
        candidate_patch: { capacity_delta_bps: Number(patch) || 0 },
        scenarios,
        budget: { max_scenarios: Math.max(0, Math.min(20, Number(budget) || 0)) },
        ...(sourced && hasPassage ? { willingness_to_buy: { excerpt_id: "ex_1" } } : {}),
      },
      target(),
    );
  };

  return (
    <>
      <p className="hint">
        Stress reads the frozen contract below (this board&apos;s weekly demand and served capacity
        unless you change them), the candidate patch, the scenario suite and the budget. Each
        scenario gets a deterministic result; what the contract cannot model stays an open question.
        Select a process card first.
      </p>
      <div className="row">
        <label className="mini-field" htmlFor="stress-lever">
          <span>Lever</span>
          <select id="stress-lever" value={lever} onChange={(event) => setLever(event.target.value as typeof lever)}>
            <option value="capacity">capacity</option>
            <option value="demand">demand</option>
            <option value="handoff">handoff</option>
            <option value="price">price</option>
          </select>
        </label>
        <label className="mini-field" htmlFor="stress-magnitude">
          <span>Spike size (basis points, 500 to 10000)</span>
          <input id="stress-magnitude" type="number" value={magnitude} onChange={(event) => setMagnitude(event.target.value)} />
        </label>
      </div>
      <div className="row">
        <label className="mini-field" htmlFor="stress-demand">
          <span>Frozen weekly demand (units)</span>
          <input
            id="stress-demand"
            type="number"
            min={0}
            placeholder={String(requestedUnits)}
            value={demand}
            onChange={(event) => setDemand(event.target.value)}
          />
        </label>
        <label className="mini-field" htmlFor="stress-capacity">
          <span>Frozen weekly capacity (units)</span>
          <input
            id="stress-capacity"
            type="number"
            min={0}
            placeholder={boardCapacity === null ? "unknown" : String(boardCapacity)}
            value={capacity}
            onChange={(event) => setCapacity(event.target.value)}
          />
        </label>
      </div>
      <div className="row">
        <label className="mini-field" htmlFor="stress-patch">
          <span>Candidate capacity change (basis points)</span>
          <input id="stress-patch" type="number" value={patch} onChange={(event) => setPatch(event.target.value)} />
        </label>
        <label className="mini-field" htmlFor="stress-budget">
          <span>Budget (scenarios, 0 to 20)</span>
          <input id="stress-budget" type="number" min={0} max={20} value={budget} onChange={(event) => setBudget(event.target.value)} />
        </label>
      </div>
      <fieldset className="mini-field" id="stress-suite">
        <legend>Scenario suite</legend>
        {SCENARIO_KINDS.map((kind) => (
          <label className="row" key={kind} htmlFor={`stress-kind-${kind}`}>
            <input
              id={`stress-kind-${kind}`}
              type="checkbox"
              checked={Boolean(kinds[kind])}
              onChange={(event) => setKinds((current) => ({ ...current, [kind]: event.target.checked }))}
            />
            <span className="small">{SCENARIO_LABELS[kind]}</span>
          </label>
        ))}
      </fieldset>
      <label className="row" htmlFor="stress-sourced">
        <input
          id="stress-sourced"
          type="checkbox"
          checked={sourced}
          disabled={!hasPassage}
          onChange={(event) => setSourced(event.target.checked)}
        />
        <span className="small">
          The attached passage states what a buyer would pay (a sourced willingness-to-buy)
        </span>
      </label>
      {capacityUnits === null && (
        <p className="hint" id="stress-no-capacity">
          This board has no served capacity yet (a capacity or gate input is unknown). Enter the
          frozen capacity yourself.
        </p>
      )}
      <button id="run-stress" type="button" className="button" disabled={busy || !valid} onClick={submit}>
        Run Stress
      </button>
      {payload && payload.condition !== undefined && (
        <div id="stress-result" className="action-preview">
          <Abstained payload={payload} />
          <p>
            <strong>First to collapse:</strong> {text(payload.collapse)}
          </p>
          <p>
            <strong>Prediction:</strong> {text(payload.prediction)}
          </p>
          <p>
            <strong>Check:</strong> {text(payload.check)}
          </p>
          <p>
            <strong>Reversal:</strong> {text(payload.reversal)}
          </p>
          <table id="stress-scenarios" className="compare-table">
            <thead>
              <tr>
                <th>Scenario</th>
                <th>Result</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {rows(payload.scenario_results).map((item) => (
                <tr key={text(item.scenario_id)} data-outcome={text(item.outcome)}>
                  <td>{text(item.kind).replace("_", " ")}</td>
                  <td>{text(item.outcome).replace(/_/g, " ")}</td>
                  <td>{text(item.detail)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows(payload.unmodeled_obstacles).length > 0 && (
            <>
              <p>
                <strong>Not modeled, evidence needed:</strong>
              </p>
              <ul id="stress-obstacles">
                {rows(payload.unmodeled_obstacles).map((item) => (
                  <li key={text(item.obstacle_id)}>
                    {text(item.text)} Needs: {text(item.evidence_needed)}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </>
  );
}

export function TeachForm({ busy, run, payload, hasPassage, target }: Props) {
  const [mode, setMode] = useState<"teach" | "defend">("teach");
  return (
    <>
      <p className="hint">
        Teach/defend turns the selected process card into a blind case for the audience that may
        see your approved facts (the attached passage, if it is shareable). It gives a practice
        prompt, a model answer, a rival and what would change it; marking the answer stays yours.
      </p>
      <label className="mini-field" htmlFor="teach-mode">
        <span>Mode</span>
        <select id="teach-mode" value={mode} onChange={(event) => setMode(event.target.value as typeof mode)}>
          <option value="teach">teach it to someone</option>
          <option value="defend">defend it against a rival</option>
        </select>
      </label>
      <p className="hint" id="teach-audience">
        {hasPassage
          ? "Audience sees: the attached passage and the selected card."
          : "Audience sees: the selected card only (no passage attached)."}
      </p>
      <button id="run-teach" type="button" className="button" disabled={busy} onClick={() => run("teach-defend", { mode }, target())}>
        Run Teach/defend
      </button>
      {payload && payload.model_answer !== undefined && (
        <div id="teach-result" className="action-preview">
          <Abstained payload={payload} />
          <p id="teach-prompt">
            <strong>Blind case:</strong> {text(payload.prompt)}
          </p>
          <p>
            <strong>Model answer:</strong> {text(payload.model_answer)}
          </p>
          <p>
            <strong>Rival:</strong> {text(payload.rival)}
          </p>
          <p>
            <strong>What would change it:</strong> {text(payload.evidence_that_would_change_it)}
          </p>
          <p>
            <strong>Self-mark:</strong> {text(payload.self_mark)}
          </p>
        </div>
      )}
    </>
  );
}
