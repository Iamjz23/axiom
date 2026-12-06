import { useState } from "react";
import { projectGraph } from "../domain/project";
import type { Candidate, ScenarioCard } from "../domain/types";
import { useBlueprint } from "../state/blueprint";

type Status = "ready" | "check_first" | "parked";

const STATUS_LABEL: Record<Status, string> = {
  ready: "Ready for a bounded test",
  check_first: "Check first",
  parked: "Parked",
};

const ORDER: Record<Status, number> = { ready: 0, check_first: 1, parked: 2 };

const EMPTY_SCENARIO: ScenarioCard = {
  signal: "",
  comparator: "",
  threshold: "",
  action: "",
  revisit: "",
  evidenceRefs: "",
};

function numeric(value: string | null | undefined): number | null {
  if (value === null || value === undefined || value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * T11's shortlist. It is deliberately a small, pure ordering: a failed
 * condition parks a candidate; missing sample access keeps it in check-first;
 * only an available sample with a discriminating test is ready. Forking is a
 * manual button, never automatic.
 */
export function OpportunityPanel({ onClose }: { onClose: () => void }) {
  const nodes = useBlueprint((state) => state.nodes);
  const edges = useBlueprint((state) => state.edges);
  const requestedUnits = useBlueprint((state) => state.requestedUnits);
  const updateNodeData = useBlueprint((state) => state.updateNodeData);
  const branches = useBlueprint((state) => state.branches);
  const forkFrom = useBlueprint((state) => state.forkFrom);

  const economics = nodes.find((node) => node.data.family === "economics");
  const candidates = economics?.data.candidates ?? [];
  const projection = projectGraph(nodes, edges, requestedUnits);
  const baseline = branches.find((branch) => branch.parent_id === null) ?? null;
  const processNodes = nodes.filter((node) => node.data.family === "process");

  const [mechanism, setMechanism] = useState("");
  const [rival, setRival] = useState("");
  const [nextTest, setNextTest] = useState("");
  const [stopIf, setStopIf] = useState("");
  const [sample, setSample] = useState<Candidate["sampleAccess"]>("unknown");
  const [condition, setCondition] = useState("none");
  const [metric, setMetric] = useState<Candidate["metric"]>("weekly_contribution_delta");
  const [minutes, setMinutes] = useState("");
  const [owner, setOwner] = useState("");
  const [caseLow, setCaseLow] = useState("");
  const [caseBase, setCaseBase] = useState("");
  const [caseHigh, setCaseHigh] = useState("");
  const [payer, setPayer] = useState("");
  const [discriminating, setDiscriminating] = useState(true);
  const [burdenOwner, setBurdenOwner] = useState("");
  const [newBurden, setNewBurden] = useState("");
  const [kind, setKind] = useState<"workflow" | "business">("workflow");
  const [nodeId, setNodeId] = useState("");
  const [caseUnit, setCaseUnit] = useState("contribution");
  const [busy, setBusy] = useState(false);

  const conditionState = (id: string | null): "pass" | "fail" | "unknown" => {
    if (!id) return "pass";
    const result = projection.result;
    if (!result) return "unknown";
    if (result.requested.failedGates.includes(id)) return "fail";
    if (result.requested.unknownGates.includes(id)) return "unknown";
    return "pass";
  };

  const statusOf = (candidate: Candidate): Status => {
    const required = candidate.requiredConditions?.length
      ? candidate.requiredConditions
      : candidate.conditionId
        ? [candidate.conditionId]
        : [];
    const states = required.map(conditionState);
    if (states.includes("fail")) return "parked";
    const cases = [
      numeric(candidate.cases?.low),
      numeric(candidate.cases?.base),
      numeric(candidate.cases?.high),
    ];
    // Handbook 706-710: a non-positive outcome parks the candidate; a missing
    // or unknown outcome keeps it in check-first; only all three positive and
    // an obtainable, decision-changing observation make it Ready.
    if (cases.some((value) => value !== null && value <= 0)) return "parked";
    if (states.includes("unknown") || cases.some((value) => value === null)) return "check_first";
    if (
      candidate.sampleAccess !== "available" ||
      !candidate.owner ||
      !candidate.stopIf ||
      candidate.discriminatingTest === false
    ) {
      return "check_first";
    }
    return "ready";
  };

  const sorted = [...candidates].sort((left, right) => {
    const group = ORDER[statusOf(left)] - ORDER[statusOf(right)];
    if (group !== 0) return group;
    const time =
      (left.estimatedTestMinutes ?? Number.MAX_SAFE_INTEGER) -
      (right.estimatedTestMinutes ?? Number.MAX_SAFE_INTEGER);
    if (time !== 0) return time;
    return left.id.localeCompare(right.id);
  });

  const add = () => {
    if (!economics || !mechanism.trim() || !nextTest.trim()) return;
    const candidate: Candidate = {
      id: `cand-${Date.now().toString(36)}`,
      mechanism: mechanism.trim(),
      rival: rival.trim(),
      nextTest: nextTest.trim(),
      stopIf: stopIf.trim(),
      sampleAccess: sample,
      conditionId: condition === "none" ? null : condition,
      metric,
      estimatedTestMinutes: minutes.trim() === "" ? null : Math.round(Number(minutes)),
      proposedBranchId: null,
      owner: owner.trim(),
      payer: payer.trim(),
      discriminatingTest: discriminating,
      burdenOwner: burdenOwner.trim(),
      newBurden: newBurden.trim(),
      evidenceClaimIds: [],
      cases: {
        low: caseLow.trim() || null,
        base: caseBase.trim() || null,
        high: caseHigh.trim() || null,
      },
      requiredConditions: condition === "none" ? [] : [condition],
      nodeId: nodeId || processNodes[0]?.id || null,
      baselineBranchId: baseline?.id ?? null,
      caseUnit,
      kind,
    };
    updateNodeData(economics.id, { candidates: [...candidates, candidate] });
    setMechanism("");
    setRival("");
    setNextTest("");
    setStopIf("");
    setMinutes("");
    setOwner("");
    setCaseLow("");
    setCaseBase("");
    setCaseHigh("");
    setPayer("");
    setBurdenOwner("");
    setNewBurden("");
    setDiscriminating(true);
  };

  const remove = (id: string) => {
    if (!economics) return;
    updateNodeData(economics.id, { candidates: candidates.filter((candidate) => candidate.id !== id) });
  };

  const fork = async (candidate: Candidate) => {
    setBusy(true);
    try {
      const state = useBlueprint.getState();
      const base = candidate.baselineBranchId ?? state.branchId;
      if (!base) return;
      // A candidate forks its recorded baseline, so two candidates are
      // siblings of one route rather than a chain of edits.
      const child = await forkFrom(base, `Opportunity: ${candidate.mechanism}`);
      if (!child) return;
      const current = useBlueprint.getState();
      const currentEconomics = current.nodes.find((node) => node.data.family === "economics");
      if (!currentEconomics) return;
      const currentCandidates = currentEconomics.data.candidates ?? [];
      updateNodeData(currentEconomics.id, {
        candidates: currentCandidates.map((item) =>
          item.id === candidate.id ? { ...item, proposedBranchId: child } : item,
        ),
      });
    } finally {
      setBusy(false);
    }
  };

  const scenarios = economics?.data.scenarios ?? [];
  const scenarioAt = (index: number): ScenarioCard => scenarios[index] ?? EMPTY_SCENARIO;
  const setScenario = (index: number, patch: Partial<ScenarioCard>) => {
    if (!economics) return;
    const list = [0, 1].map((position) =>
      position === index ? { ...scenarioAt(position), ...patch } : scenarioAt(position),
    );
    updateNodeData(economics.id, { scenarios: list });
  };

  return (
    <div className="drawer" role="dialog" aria-modal="true" aria-label="Opportunities" id="opportunity-panel">
      <header className="drawer__head">
        <h2>Opportunities</h2>
        <button type="button" className="quiet small" onClick={onClose}>
          Close
        </button>
      </header>
      <section className="drawer__body">
        {!economics && <p>Add an economics card before listing opportunities.</p>}
        {economics && (
          <>
            <h3>Add a candidate change</h3>
            <label className="mini-field" htmlFor="opp-mechanism">
              <span>Mechanism</span>
              <input id="opp-mechanism" type="text" value={mechanism} onChange={(event) => setMechanism(event.target.value)} />
            </label>
            <label className="mini-field" htmlFor="opp-rival">
              <span>Rival cause</span>
              <input id="opp-rival" type="text" value={rival} onChange={(event) => setRival(event.target.value)} />
            </label>
            <label className="mini-field" htmlFor="opp-next">
              <span>Next test</span>
              <input id="opp-next" type="text" value={nextTest} onChange={(event) => setNextTest(event.target.value)} />
            </label>
            <label className="mini-field" htmlFor="opp-stop">
              <span>Stop if</span>
              <input id="opp-stop" type="text" value={stopIf} onChange={(event) => setStopIf(event.target.value)} />
            </label>
            <label className="mini-field" htmlFor="opp-sample">
              <span>Sample access</span>
              <select id="opp-sample" value={sample} onChange={(event) => setSample(event.target.value as Candidate["sampleAccess"])}>
                <option value="unknown">unknown</option>
                <option value="requested">requested</option>
                <option value="available">available</option>
              </select>
            </label>
            <div className="two-up">
              <label className="mini-field" htmlFor="opp-metric">
                <span>Metric</span>
                <select id="opp-metric" value={metric} onChange={(event) => setMetric(event.target.value as Candidate["metric"])}>
                  <option value="weekly_contribution_delta">weekly contribution delta</option>
                  <option value="review_minutes_released">review minutes released</option>
                </select>
              </label>
              <label className="mini-field" htmlFor="opp-condition">
                <span>Required condition</span>
                <select id="opp-condition" value={condition} onChange={(event) => setCondition(event.target.value)}>
                  <option value="none">none</option>
                  <option value="authorized_reviewer">authorized reviewer</option>
                  <option value="proof_approved">proof approval</option>
                  <option value="delivery_window">buyer deadline</option>
                </select>
              </label>
            </div>
            <div className="two-up">
              <label className="mini-field" htmlFor="opp-payer">
                <span>Payer</span>
                <input id="opp-payer" type="text" value={payer} onChange={(event) => setPayer(event.target.value)} />
              </label>
              <label className="mini-field" htmlFor="opp-owner">
                <span>Decision owner</span>
                <input id="opp-owner" type="text" value={owner} onChange={(event) => setOwner(event.target.value)} />
              </label>
            </div>
            <div className="two-up">
              <label className="mini-field" htmlFor="opp-burden-owner">
                <span>New burden owner</span>
                <input id="opp-burden-owner" type="text" value={burdenOwner} onChange={(event) => setBurdenOwner(event.target.value)} />
              </label>
              <label className="mini-field" htmlFor="opp-burden">
                <span>New burden</span>
                <input id="opp-burden" type="text" value={newBurden} onChange={(event) => setNewBurden(event.target.value)} />
              </label>
            </div>
            <label className="row" htmlFor="opp-discriminating">
              <input
                id="opp-discriminating"
                type="checkbox"
                checked={discriminating}
                onChange={(event) => setDiscriminating(event.target.checked)}
              />
              <span className="small">The proposed observation distinguishes the rival cause</span>
            </label>
            <div className="two-up">
              <label className="mini-field" htmlFor="opp-kind">
                <span>Change kind</span>
                <select id="opp-kind" value={kind} onChange={(event) => setKind(event.target.value as typeof kind)}>
                  <option value="workflow">workflow</option>
                  <option value="business">business</option>
                </select>
              </label>
              <label className="mini-field" htmlFor="opp-node">
                <span>Target step</span>
                <select id="opp-node" value={nodeId} onChange={(event) => setNodeId(event.target.value)}>
                  <option value="">first process</option>
                  {processNodes.map((node) => (
                    <option key={node.id} value={node.id}>
                      {node.data.title}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="two-up">
              <label className="mini-field" htmlFor="opp-minutes">
                <span>Test minutes</span>
                <input id="opp-minutes" type="number" min={0} value={minutes} onChange={(event) => setMinutes(event.target.value)} />
              </label>
              <label className="mini-field" htmlFor="opp-case-unit">
                <span>Case unit</span>
                <input id="opp-case-unit" type="text" value={caseUnit} onChange={(event) => setCaseUnit(event.target.value)} />
              </label>
            </div>
            <div className="three-up">
              <label className="mini-field" htmlFor="opp-case-low">
                <span>Low case</span>
                <input id="opp-case-low" type="text" value={caseLow} onChange={(event) => setCaseLow(event.target.value)} />
              </label>
              <label className="mini-field" htmlFor="opp-case-base">
                <span>Base case</span>
                <input id="opp-case-base" type="text" value={caseBase} onChange={(event) => setCaseBase(event.target.value)} />
              </label>
              <label className="mini-field" htmlFor="opp-case-high">
                <span>High case</span>
                <input id="opp-case-high" type="text" value={caseHigh} onChange={(event) => setCaseHigh(event.target.value)} />
              </label>
            </div>
            <button id="opp-add" type="button" className="button" onClick={add}>
              Add candidate
            </button>

            <h3>Analogy and two dated scenarios</h3>
            <label className="mini-field" htmlFor="opp-analogy">
              <span>Analogy from another field</span>
              <textarea
                id="opp-analogy"
                rows={2}
                value={economics.data.analogy ?? ""}
                onChange={(event) => updateNodeData(economics.id, { analogy: event.target.value })}
              />
            </label>
            {[0, 1].map((index) => {
              const scenario = scenarioAt(index);
              return (
                <div key={index} className="scenario-card" data-scenario={index}>
                  <h4>Scenario {index + 1}</h4>
                  <label className="mini-field" htmlFor={`scenario-${index}-signal`}>
                    <span>Signal</span>
                    <input
                      id={`scenario-${index}-signal`}
                      type="text"
                      value={scenario.signal}
                      onChange={(event) => setScenario(index, { signal: event.target.value })}
                    />
                  </label>
                  <div className="two-up">
                    <label className="mini-field" htmlFor={`scenario-${index}-comparator`}>
                      <span>Comparator</span>
                      <input
                        id={`scenario-${index}-comparator`}
                        type="text"
                        value={scenario.comparator}
                        onChange={(event) => setScenario(index, { comparator: event.target.value })}
                      />
                    </label>
                    <label className="mini-field" htmlFor={`scenario-${index}-threshold`}>
                      <span>Threshold</span>
                      <input
                        id={`scenario-${index}-threshold`}
                        type="text"
                        value={scenario.threshold}
                        onChange={(event) => setScenario(index, { threshold: event.target.value })}
                      />
                    </label>
                  </div>
                  <label className="mini-field" htmlFor={`scenario-${index}-action`}>
                    <span>If/then action</span>
                    <input
                      id={`scenario-${index}-action`}
                      type="text"
                      value={scenario.action}
                      onChange={(event) => setScenario(index, { action: event.target.value })}
                    />
                  </label>
                  <div className="two-up">
                    <label className="mini-field" htmlFor={`scenario-${index}-revisit`}>
                      <span>Revisit date</span>
                      <input
                        id={`scenario-${index}-revisit`}
                        type="date"
                        value={scenario.revisit}
                        onChange={(event) => setScenario(index, { revisit: event.target.value })}
                      />
                    </label>
                    <label className="mini-field" htmlFor={`scenario-${index}-evidence`}>
                      <span>Evidence references</span>
                      <input
                        id={`scenario-${index}-evidence`}
                        type="text"
                        value={scenario.evidenceRefs}
                        onChange={(event) => setScenario(index, { evidenceRefs: event.target.value })}
                      />
                    </label>
                  </div>
                </div>
              );
            })}

            <h3>Shortlist</h3>
            <ul className="opportunity-list" id="opportunity-list">
              {sorted.map((candidate) => {
                const status = statusOf(candidate);
                return (
                  <li key={candidate.id} data-candidate={candidate.id} data-status={status}>
                    <div className="opp__head">
                      <strong>{candidate.mechanism}</strong>
                      <span className={`badge badge--opp-${status}`}>{STATUS_LABEL[status]}</span>
                    </div>
                    {candidate.rival && <p>Rival: {candidate.rival}</p>}
                    <p className="small muted">
                      Payer: {candidate.payer || "unknown"} · Owner: {candidate.owner || "unassigned"} ·
                      Burden: {candidate.burdenOwner || "unassigned"}
                    </p>
                    <p className="small muted">Next test: {candidate.nextTest}</p>
                    {candidate.stopIf && <p className="small muted">Stop if: {candidate.stopIf}</p>}
                    <p className="small muted">
                      Sample: {candidate.sampleAccess} · {candidate.estimatedTestMinutes ?? "?"} min ·{" "}
                      {candidate.proposedBranchId ? `fork ${candidate.proposedBranchId}` : "no fork yet"}
                    </p>
                    <p className="small muted">
                      {candidate.kind ?? "workflow"} · step {candidate.nodeId ?? "unassigned"} · baseline{" "}
                      {candidate.baselineBranchId ? "recorded" : "current"} · conditions{" "}
                      {(candidate.requiredConditions?.length
                        ? candidate.requiredConditions
                        : candidate.conditionId
                          ? [candidate.conditionId]
                          : []
                      ).join(", ") || "none"}
                    </p>
                    <p className="small muted">
                      Cases ({candidate.caseUnit || "unit"}): {candidate.cases?.low ?? "?"} /{" "}
                      {candidate.cases?.base ?? "?"} / {candidate.cases?.high ?? "?"}
                    </p>
                    <div className="row">
                      <button
                        id={`fork-opp-${candidate.id}`}
                        type="button"
                        className="button button--quiet"
                        disabled={busy}
                        onClick={() => void fork(candidate)}
                      >
                        Fork this design
                      </button>
                      <button
                        id={`remove-opp-${candidate.id}`}
                        type="button"
                        className="quiet small"
                        onClick={() => remove(candidate.id)}
                      >
                        Remove
                      </button>
                    </div>
                  </li>
                );
              })}
              {sorted.length === 0 && <li className="hint">No candidates yet.</li>}
            </ul>
            <p className="hint">
              A failed condition parks a candidate; an unavailable sample keeps it in check-first.
              This order authorizes a test, never a live offer.
            </p>
          </>
        )}
      </section>
    </div>
  );
}
