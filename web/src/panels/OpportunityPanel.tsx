import { useState } from "react";
import { api } from "../api/client";
import { sideOf, verdictFingerprint } from "../domain/compare";
import {
  parseCandidateCases,
  EXACT_ROWS_NOTE,
  INVALID_VOLUME,
  evaluateCandidate,
  type CandidateEvaluation,
} from "../domain/evaluateCandidate";
import { projectGraph } from "../domain/project";
import { fromGraphPayload } from "../domain/snapshot";
import type { BoardNode, Candidate, ScenarioCard } from "../domain/types";
import { useBlueprint } from "../state/blueprint";

type Status = "ready" | "check_first" | "parked";

const STATUS_LABEL: Record<Status, string> = {
  ready: "Ready for a bounded test",
  check_first: "Check first",
  parked: "Parked",
};

const ORDER: Record<Status, number> = { ready: 0, check_first: 1, parked: 2 };

// A cache key, not a proof or permission grant. The old unversioned record
// cannot establish exact amounts or the new scope checks. Do not overwrite it
// merely by opening an old notebook.
const POLICY = "shortlist/1:";
function keyFor(candidate: Candidate, graphKey: string) {
  const terms = JSON.stringify([candidate.id, candidate.proposedBranchId, candidate.baselineBranchId,
    candidate.metric, candidate.owner, candidate.stopIf, candidate.sampleAccess, candidate.poolId ?? null,
    candidate.conditionId, candidate.requiredConditions ?? [], candidate.requiredClaimIds ?? [],
    parseCandidateCases(candidate.cases)]);
  let hash = 0;
  for (let i = 0; i < terms.length; i++) hash = (hash * 31 + terms.charCodeAt(i)) | 0;
  return POLICY + graphKey + "." + (hash >>> 0).toString(36);
}

const EMPTY_SCENARIO: ScenarioCard = {
  signal: "",
  comparator: "",
  threshold: "",
  action: "",
  revisit: "",
  evidenceRefs: "",
};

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
  const currentBranchId = useBlueprint((state) => state.branchId);
  const pack = useBlueprint((state) => state.pack);
  // The sharing state is part of what a verdict rests on (handbook 9 item 5).
  const sources = useBlueprint((state) => state.sources);
  const logs = useBlueprint((state) => state.logs);
  const privateLogCount = useBlueprint((state) => state.privateLogCount);

  const economics = nodes.find((node) => node.data.family === "economics");
  const candidates = economics?.data.candidates ?? [];
  const projection = projectGraph(nodes, edges, requestedUnits);
  const baseline = branches.find((branch) => branch.parent_id === null) ?? null;
  const processNodes = nodes.filter((node) => node.data.family === "process");
  const evidenceNodes = nodes.filter((node) => node.data.family === "evidence");
  // A required condition is a gate this case already declares, so the selector
  // offers the case's own vocabulary instead of one seed's gate ids.
  const conditionIds = Array.from(
    new Set(nodes.flatMap((node) => (node.data.gates ?? []).map((gate) => gate.id))),
  ).sort();

  const [mechanism, setMechanism] = useState("");
  const [rival, setRival] = useState("");
  const [nextTest, setNextTest] = useState("");
  const [stopIf, setStopIf] = useState("");
  const [sample, setSample] = useState<Candidate["sampleAccess"]>("unknown");
  const [condition, setCondition] = useState("none");
  // The case contract chooses the primary metric before the result is seen
  // (handbook 6.2/6.5). An internal-service pack must not be judged on money.
  const [metric, setMetric] = useState<Candidate["metric"]>(() => {
    if (pack?.mainMetric.kind === "throughput") return "throughput";
    if (pack?.mainMetric.kind === "occupied_time") return "review_minutes_released";
    return "weekly_contribution_delta";
  });
  const [claimIds, setClaimIds] = useState<string[]>([]);
  const [poolId, setPoolId] = useState("");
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
  const [error, setError] = useState<string | null>(null);

  const conditionState = (id: string | null): "pass" | "fail" | "unknown" => {
    if (!id) return "pass";
    const scenario = projection.scenario;
    if (!scenario) return "unknown";
    const gate = scenario.gates.find((candidate) => candidate.id === id);
    if (!gate) return "unknown";
    return gate.state;
  };

  /**
   * Handbook 9 item 5: "A revised price or permission invalidates the relevant
   * conclusion." A stored verdict is bound to the revisions it was computed
   * from; once either branch moves, the verdict is history, not a status.
   */
  const evaluationStale = (candidate: Candidate): boolean => {
    const record = candidate.evaluation;
    if (!record) return false;
    if (!record.fingerprint?.startsWith(POLICY) || record.metric !== candidate.metric ||
        record.rows.some(row => [row.baseline, row.candidate, row.delta].some(value =>
          value != null && (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER ||
            (record.metric !== "review_minutes_released" && !Number.isSafeInteger(value)))))) return true;
    const chosen = candidate.proposedBranchId;
    if (!chosen || chosen !== currentBranchId || !candidate.baselineBranchId) return true;

    const current = verdictFingerprint(nodes, edges, {
      sources, logs, privateLogs: privateLogCount,
    });
    if (record.fingerprint !== keyFor(candidate, current)) return true;
    const pinned = parseCandidateCases(candidate.cases);
    if (pinned === null) return true;
    if (pinned.length === 0 && record.units !== requestedUnits) return true;
    const baselineNow = branches.find((branch) => branch.id === candidate.baselineBranchId)?.rev;
    return record.baselineRev == null || baselineNow !== record.baselineRev;
  };

  const statusOf = (candidate: Candidate): Status => {
    if (evaluationStale(candidate)) return "check_first";
    if (candidate.evaluation) return candidate.evaluation.verdict;
    const required = candidate.requiredConditions?.length
      ? candidate.requiredConditions
      : candidate.conditionId
        ? [candidate.conditionId]
        : [];
    if (required.map(conditionState).includes("fail")) return "parked";
    return "check_first";
  };

  const reasonsOf = (candidate: Candidate): string[] => {
    if (evaluationStale(candidate)) {
      return [
        "The saved comparison is stale: the inputs or comparison policy need checking.",
        "Recompute against its baseline before relying on this verdict.",
      ];
    }
    if (candidate.evaluation) return candidate.evaluation.reasons;
    return [
      "No saved baseline and candidate comparison yet. Fork the design, edit the fork, then recompute against its parent.",
    ];
  };

  /** Every quantity the engine reads, with the review state behind it. */
  const inputFieldsOf = (nodes: BoardNode[]): Array<{ label: string; supported: boolean }> => {
    const seen = new Set<string>();
    const fields: Array<{ label: string; supported: boolean }> = [];
    for (const node of nodes) {
      for (const [field, value] of Object.entries(node.data.fieldMeta ?? {})) {
        if (typeof value !== "object" || value === null) continue;
        const key = `${node.id}:${field}`;
        if (seen.has(key)) continue;
        seen.add(key);
        fields.push({
          label: `${node.data.title} · ${field}`,
          supported: (value as { review?: string }).review === "supported",
        });
      }
    }
    return fields;
  };

  const questionOf = (candidate: Candidate): string | null =>
    evaluationStale(candidate)
      ? "Which field changed, and what does the engine say now?"
      : candidate.evaluation?.question ?? null;

  const recompute = async (candidate: Candidate) => {
    setBusy(true);
    setError(null);
    try {
      await useBlueprint.getState().flushSave();
      const state = useBlueprint.getState();
      const baselineId = candidate.baselineBranchId;
      const candidateId = candidate.proposedBranchId;
      if (!baselineId || !candidateId || baselineId === candidateId || candidateId !== state.branchId ||
          currentBranchId !== state.branchId) {
        setError("Fork the design first: a status needs two saved revisions.");
        return;
      }
      const [baseBranch, candBranch] = await Promise.all([
        api.readBranch(baselineId),
        api.readBranch(candidateId),
      ]);
      const current = useBlueprint.getState();
      if (current.branchId !== candidateId || current.rev !== state.rev || current.nodes !== state.nodes ||
          current.edges !== state.edges || current.whatIf || current.requestedUnits !== state.requestedUnits ||
          current.sources !== state.sources || current.logs !== state.logs || current.privateLogCount !== state.privateLogCount ||
          baseBranch.id !== baselineId || candBranch.id !== candidateId || candBranch.rev !== state.rev ||
          candBranch.parent_id !== baselineId || candBranch.parent_rev !== baseBranch.rev ||
          baseBranch.blueprint_id !== state.blueprintId || candBranch.blueprint_id !== state.blueprintId ||
          baseBranch.rev !== state.branches.find(b => b.id === baselineId)?.rev)
        throw new Error("The branch or its parent changed. Reload before comparing.");
      if (baseBranch.graph.schema_version >= 3 || candBranch.graph.schema_version >= 3)
        throw new Error("Two-decision variants are available for tracing, not opportunity scoring.");
      if (baseBranch.graph.schema_version !== candBranch.graph.schema_version)
        throw new Error("These revisions use different graph versions. Review them separately.");
      const baseGraph = fromGraphPayload(baseBranch.graph);
      const candGraph = fromGraphPayload(candBranch.graph);
      const cases = parseCandidateCases(candidate.cases);
      if (cases === null) throw new Error(INVALID_VOLUME);
      const units = cases[0] ?? state.requestedUnits;
      const claims = (candidate.requiredClaimIds ?? []).map((id) => {
        const node = state.nodes.find((candidateNode) => candidateNode.id === id);
        return {
          decisive: true,
          reviewed: node?.data.review === "supported",
          label: node?.data.title,
        };
      });
      const requiredConditions = candidate.requiredConditions?.length
        ? candidate.requiredConditions
        : candidate.conditionId
          ? [candidate.conditionId]
          : [];
      // Handbook 9 item 5: a permission change invalidates the conclusion, so the
      // digest a verdict is bound to covers the sharing state as well as the graph.
      const fingerprint = keyFor(candidate, verdictFingerprint(candGraph.nodes, candGraph.edges, {
        sources: state.sources,
        logs: state.logs,
        privateLogs: state.privateLogCount,
      }));
      // Check the original saved volumes first. Testing at one common volume
      // cannot repair different contracts on the stored branches.
      const baselineSide = sideOf({ name: baseBranch.name, ...baseGraph });
      const candidateSide = sideOf({ name: candBranch.name, ...candGraph });
      const evaluation = evaluateCandidate({
        contract: {
          metric: candidate.metric,
          owner: candidate.owner,
          stopRule: candidate.stopIf,
          sampleAccess: candidate.sampleAccess,
          requiredConditions,
          // The measured pool is the one the candidate's own step draws on.
          pool: candidate.poolId ?? baselineSide.bindingPool,
        },
        // Handbook 9 item 5: the shortlist reports how well the inputs are
        // known, separately from whether the change wins. Every quantity the
        // engine reads on either side is listed with its review state.
        inputFields: inputFieldsOf(baseGraph.nodes.concat(candGraph.nodes)),
        baseline: baselineSide,
        candidate: candidateSide,
        cases,
        claims,
        baselineRev: baseBranch.rev,
        candidateRev: candBranch.rev,
      });
      const economicsNow = state.nodes.find((node) => node.data.family === "economics");
      if (economicsNow) {
        const list = economicsNow.data.candidates ?? [];
        updateNodeData(economicsNow.id, {
          candidates: list.map((item) =>
            item.id === candidate.id
              ? {
                  ...item,
                  baselineRev: baseBranch.rev,
                  candidateRev: candBranch.rev,
                  evaluation: {
                    ...evaluation,
                    computedAt: new Date().toISOString(),
                    baselineRev: baseBranch.rev,
                    candidateRev: candBranch.rev,
                    fingerprint,
                    units,
                  },
                }
              : item,
          ),
        });
      }
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "The comparison did not recompute.");
    } finally {
      setBusy(false);
    }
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
      requiredClaimIds: claimIds,
      cases: {
        low: caseLow.trim() || null,
        base: caseBase.trim() || null,
        high: caseHigh.trim() || null,
      },
      requiredConditions: condition === "none" ? [] : [condition],
      poolId: poolId || null,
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
    setClaimIds([]);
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
                  <option value="throughput">completed units per week</option>
                </select>
              </label>
              <label className="mini-field" htmlFor="opp-pool">
                <span>Measured pool</span>
                <select id="opp-pool" value={poolId} onChange={(event) => setPoolId(event.target.value)}>
                  <option value="">binding pool (auto)</option>
                  {nodes
                    .filter((node) => node.data.family === "constraint")
                    .map((node) => (
                      <option key={node.id} value={node.data.resourceId ?? node.id}>
                        {node.data.resourceId ?? node.id}
                      </option>
                    ))}
                </select>
              </label>
              <label className="mini-field" htmlFor="opp-condition">
                <span>Required condition</span>
                <select id="opp-condition" value={condition} onChange={(event) => setCondition(event.target.value)}>
                  <option value="none">none</option>
                  {/* The conditions are the gates this case actually declares.
                      A hard-coded list named the shelf seed's gates on every
                      case, so an AP release gate could not be required at all. */}
                  {conditionIds.map((id) => (
                    <option key={id} value={id}>
                      {id.replace(/_/g, " ")}
                    </option>
                  ))}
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
            {/* Handbook 6.5: a Ready verdict reads the review state of the
                decisive claims, so the reviewer has to be able to name them. */}
            <fieldset className="mini-field" id="opp-claims">
              <legend>Decisive claims</legend>
              {evidenceNodes.length === 0 && <p className="small muted">No evidence card yet.</p>}
              {evidenceNodes.map((node) => (
                <label className="row" key={node.id} htmlFor={`opp-claim-${node.id}`}>
                  <input
                    id={`opp-claim-${node.id}`}
                    type="checkbox"
                    checked={claimIds.includes(node.id)}
                    onChange={(event) =>
                      setClaimIds((current) =>
                        event.target.checked
                          ? [...current, node.id]
                          : current.filter((value) => value !== node.id),
                      )
                    }
                  />
                  <span className="small">
                    {node.data.title} · {node.data.review ?? "assumed"}
                  </span>
                </label>
              ))}
            </fieldset>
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
                    {reasonsOf(candidate).map((reason) => (
                      <p key={reason} className="small">
                        {reason}
                      </p>
                    ))}
                    {(() => {
                      // Handbook 9 item 5: confidence is its own axis, printed
                      // beside the verdict, never folded into it.
                      const evaluation = candidate.evaluation as
                        | (CandidateEvaluation & {
                            inputConfidence?: "measured" | "mixed" | "assumed";
                            confidenceBasis?: { supported: number; assumed: number; gaps: string[] };
                          })
                        | null;
                      const confidence = evaluationStale(candidate)
                        ? null
                        : (evaluation?.inputConfidence ?? null);
                      if (!confidence) return null;
                      const basis = evaluation?.confidenceBasis;
                      return (
                        <p className="small" data-confidence={candidate.id} data-level={confidence}>
                          Input confidence: <strong>{confidence}</strong>
                          {basis
                            ? ` — ${basis.supported} reviewed, ${basis.assumed} asserted${
                                basis.gaps.length > 0 ? ` (${basis.gaps.slice(0, 3).join("; ")})` : ""
                              }`
                            : ""}
                        </p>
                      );
                    })()}
                    {questionOf(candidate) && (
                      <p className="small muted" data-question={candidate.id}>
                        Next question: {questionOf(candidate)}
                      </p>
                    )}
                    {!evaluationStale(candidate) && candidate.evaluation?.rows.length &&
                    !candidate.evaluation.reasons.some(reason => reason.startsWith(EXACT_ROWS_NOTE)) ? (
                      <p className="small muted" data-rows={candidate.id}>
                        {candidate.evaluation.rows
                          .map(
                            (row) =>
                              `${row.units}: ${row.baseline ?? "?"} → ${row.candidate ?? "?"} (${
                                row.delta === null ? "?" : row.delta > 0 ? `+${row.delta}` : row.delta
                              })`,
                          )
                          .join(" · ")}
                      </p>
                    ) : null}
                    {candidate.baselineRev !== undefined && candidate.baselineRev !== null && (
                      <p className="small muted">
                        Revisions compared: baseline {candidate.baselineRev} → candidate{" "}
                        {candidate.candidateRev ?? "?"}
                      </p>
                    )}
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
                        id={`recompute-${candidate.id}`}
                        type="button"
                        className="button button--quiet"
                        disabled={busy || !candidate.proposedBranchId}
                        onClick={() => void recompute(candidate)}
                      >
                        Recompute against its baseline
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
            {error && (
              <p id="opportunity-error" role="alert" className="error-text">
                {error}
              </p>
            )}
            <p className="hint">
              A status is recomputed from two saved revisions and the review state of the decisive
              claims. Typed estimates stay an input to “check first”; this order authorizes a test,
              never a live offer.
            </p>
          </>
        )}
      </section>
    </div>
  );
}
