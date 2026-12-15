import { useEffect, useMemo, useState, type ReactNode } from "react";
import { branchCurrency, formatMoney, pluralUnit, unitNoun } from "../domain/format";
import { InputOrigin } from "./InputOrigin";
import { GateEditor } from "./GateEditor";
import { LoopPanel } from "../panels/LoopPanel";
import { StressPanel } from "../panels/StressPanel";
import { buildDesignSet, type DesignSet } from "../domain/designs";
import {
  PRESETS,
  previewFingerprint,
  previewMechanism,
  type MechanismPreview,
} from "../domain/mechanisms";
import { prepareMechanism } from "../domain/prepareCandidate";
import { FAMILIES, capacityInputs, makeItem, masteryOf } from "../domain/mastery";
import { capacityKey, type Projection } from "../domain/project";
import { resolveVariableCost } from "../domain/variableCost";
import { firstBreakEven } from "../engine/simulate.mjs";
import type { BoardEdge, BoardNode, CardData, GateState, Provenance, VariableBasis } from "../domain/types";
import { isPracticeOriginal, useBlueprint } from "../state/blueprint";
import { useWorkspace } from "../state/workspace";

function serializeObservedCases(
  cases: Array<{ id: string; route: "standard" | "exception" | "unknown"; source?: string | null }>,
): string {
  return cases
    .map((entry) => `${entry.id}, ${entry.route}${entry.source ? `, ${entry.source}` : ""}`)
    .join("\n");
}

function parseObservedCasesText(text: string): {
  cases: NonNullable<CardData["observedCases"]>; error?: string;
} {
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  if (lines.length > 10_000) return { cases: [], error: "Use at most 10,000 cases at a time." };
  const cases: NonNullable<CardData["observedCases"]> = [];
  const ids = new Set<string>();
  for (const [index, line] of lines.entries()) {
    const [key, path, ...notes] = line.split(",");
    const id = key.trim();
    const route = path?.trim();
    const source = notes.join(",").trim();
    const issue = (message: string) => ({ cases: [], error: "Case " + (index + 1) + ": " + message });
    if (!id || id.length > 64) return issue("enter a case ID of 1 to 64 characters.");
    if (ids.has(id)) return issue("use a unique ID for each case.");
    if (route !== "standard" && route !== "exception" && route !== "unknown") {
      return issue("enter standard, exception or unknown after the ID.");
    }
    if (source.length > 200) return issue("keep the source reference within 200 characters.");
    ids.add(id);
    cases.push({ id, route, ...(source ? { source } : {}) });
  }
  return { cases };
}

function TextField({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="mini-field" htmlFor={id}>
      <span>{label}</span>
      <input id={id} type="text" value={value} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

function NumberField({
  id,
  label,
  value,
  scale,
  suffix,
  step = 1,
  max,
  onChange,
}: {
  id: string;
  label: string;
  value: number | null | undefined;
  scale: number;
  suffix?: string;
  step?: number;
  max?: number;
  onChange: (value: number | null) => void;
}) {
  const display = value === null || value === undefined ? "" : String(value / scale);
  const [invalid, setInvalid] = useState(false);
  return (
    <label className="mini-field" htmlFor={id}>
      <span>{label}</span>
      <span className="mini-field__control">
        <input
          id={id}
          type="number"
          min={0}
          max={max}
          step={step}
          value={display}
          aria-invalid={invalid}
          onChange={(event) => {
            const raw = event.target.value;
            if (raw === "") {
              setInvalid(false);
              onChange(null);
              return;
            }
            const parsed = Number(raw);
            if (!Number.isFinite(parsed) || parsed < 0) return;
            const scaled = parsed * scale;
            if ((max !== undefined && parsed > max) || Math.abs(scaled - Math.round(scaled)) > 1e-6) {
              // Reject out-of-scale input instead of silently rounding it.
              setInvalid(true);
              return;
            }
            setInvalid(false);
            onChange(Math.round(scaled));
          }}
        />
        {suffix && <span className="mini-field__suffix">{suffix}</span>}
      </span>
      {invalid && (
        <span id={`${id}-precision`} className="hint error-text" role="alert">
          Use the declared precision (at most {scale === 1 ? "a whole number" : "two decimals"}).
          {max !== undefined && ` Maximum: ${max}.`}
        </span>
      )}
    </label>
  );
}

/** How far one nudge press moves a card, in canvas units. */
const NUDGE_STEP = 20;

function howItWorks(data: CardData): string {
  switch (data.family) {
    case "demand":
      return "This card states who pays, for what unit, over what period. An unknown price stays unknown; it is never filled with a plausible number.";
    case "process":
      return `A step takes ${data.artifactIn || "an input"} and returns ${data.artifactOut || "an output"}. ${data.actor || "An unnamed actor"} does the work; ${data.owner || "nobody named"} owns the release. Only occupied time consumes the pool.`;
    case "constraint":
      return "A pool is shared by every step assigned to it. A request that fits each step alone can still exceed the pool once the steps are added together.";
    case "economics":
      return "This card ends the operating route. The headline uses feasible contribution, not the requested row; fixed weekly costs are charged even at zero orders.";
    case "evidence":
      return "An evidence card holds a claim, its literal source quote and a reviewer decision. The decision can change while the arithmetic stays identical.";
    case "action":
      return "An action chip is a local verb on a card. It can never be wired as a quantity or counted as a sale; the preview is not a saved change.";
    case "decision":
      return "A split sends every case down exactly one arm: the standard arm when the named attribute matches, otherwise the exception arm. A missing attribute is held or treated as an exception — never silently standard.";
  }
}

/**
 * A fork switches the branch and clears the selection, so the inspector unmounts
 * between the click and the result. These one-shot notices let the remounted
 * inspector say what happened and reopen the same proposal, without a store
 * field that another worker owns.
 */
let pendingMechanismNotice: string | null = null;
let pendingMechanismPreset: string | null = null;

export function NodeInspector({
  node,
  nodes,
  edges,
  requestedUnits,
  projection,
  onOpenDrill,
  onOpenSources,
  onTrace,
  onOpenClaimSource,
  claimCheck,
  planAction,
  showOrigin = false,
  bindingPoolId = null,
  trialOpen = false,
  trialBusy = false,
  onTryOnBranch,
}: {
  node: BoardNode;
  nodes: BoardNode[];
  edges: BoardEdge[];
  requestedUnits: number;
  projection: Projection;
  onOpenDrill: () => void;
  onOpenSources: () => void;
  onTrace: () => void;
  claimCheck?: ReactNode;
  planAction?: ReactNode;
  showOrigin?: boolean;
  onOpenClaimSource: (focus: { id: string; start: number; end: number }) => void;
  /** W5c.3: the pool the comparison binds on, so only the binding card offers a trial. */
  bindingPoolId?: string | null;
  trialOpen?: boolean;
  trialBusy?: boolean;
  onTryOnBranch?: () => void;
}) {
  const data = node.data;
  const variableCost = resolveVariableCost(data);
  const unitLabel = unitNoun(
    nodes.find((candidate) => candidate.data.family === "demand")?.data.unitLabel,
  );
  const unitPlural = pluralUnit(unitLabel);
  // The branch contract, not a form label, decides the currency of every field.
  const currency = branchCurrency(nodes);
  const update = useBlueprint((state) => state.updateNodeData);
  const remove = useBlueprint((state) => state.deleteNode);
  const observedCanonical = useMemo(
    () => serializeObservedCases(data.observedCases ?? []),
    [data.observedCases],
  );
  // Draft rows are deliberately outside history, persistence and the solver.
  // Changing modes must never turn aggregate counts into invented observations.
  const [caseDraft, setCaseDraft] = useState<string | null>(null);
  const observedMode = caseDraft !== null || !!data.observedCases?.length;
  const observedDraft = caseDraft ?? observedCanonical;
  const parsed = useMemo(() => parseObservedCasesText(observedDraft), [observedDraft]);
  const caseError = parsed.error ?? (
    parsed.cases.some((c) => c.route === "unknown") && !data.missing
      ? "Choose what happens when the attribute is missing." : undefined
  );
  // W4c: a nudge is the pointer-free way to move the card, so the numbers and
  // the evidence stay editable for someone who cannot drag.
  const nudge = useBlueprint((state) => state.nudgeNode);
  const requestNodeFocus = useWorkspace((state) => state.requestNodeFocus);
  const focusMode = useBlueprint((state) => state.focusMode);
  const toggleFocus = useBlueprint((state) => state.toggleFocus);
  const drills = useBlueprint((state) => state.drills);
  const [tab, setTab] = useState<"how" | "inputs" | "evidence" | "practice">("inputs");
  // M4.1: a mechanism is previewed against this route before anything changes,
  // and applied on a child branch; the live branch is never edited by a preset.
  const [mechanism, setMechanism] = useState<MechanismPreview | null>(() => {
    const presetId = pendingMechanismPreset;
    pendingMechanismPreset = null;
    return presetId ? previewMechanism(nodes, edges, presetId) : null;
  });
  const [mechanismStatus, setMechanismStatus] = useState<string | null>(() => {
    const notice = pendingMechanismNotice;
    pendingMechanismNotice = null;
    return notice;
  });
  const [mechanismBusy, setMechanismBusy] = useState(false);
  const [designs, setDesigns] = useState<DesignSet | null>(null);
  const forkPrepared = useBlueprint((state) => state.forkPrepared);
  const flushSave = useBlueprint((state) => state.flushSave);
  const meta = useBlueprint(s => s.studioMeta);
  const branchName = useBlueprint((state) => state.branchName);
  const rev = useBlueprint((state) => state.rev);
  const blueprintId = useBlueprint((state) => state.blueprintId);
  const branchId = useBlueprint((state) => state.branchId);
  const parentId = useBlueprint((state) => state.parentId);
  const groundTruth = useBlueprint((state) => state.groundTruthBranchId);
  const practiceOriginal = useBlueprint(isPracticeOriginal);
  const frozenCases = practiceOriginal || Boolean(branchId && branchId === groundTruth);
  useEffect(() => setCaseDraft(null), [node.id, branchId, observedCanonical]);
  const confirmCases = () => {
    const live = useBlueprint.getState();
    if (live.branchId !== branchId || live.rev !== rev || frozenCases || live.deletingBranchId ||
        live.nodes.find((item) => item.id === node.id)?.data !== data ||
        !parsed.cases.length || caseError) return;
    const cases = parsed.cases;
    update(node.id, {
      observedCases: cases, order: "observed",
      provenance: { ...data.provenance, observedCases: "observed" },
      standardCases: cases.filter((c) => c.route === "standard").length,
      exceptionCases: cases.filter((c) => c.route === "exception").length,
      missingCases: cases.filter((c) => c.route === "unknown").length,
    }, { syncRequestedUnits: cases.length });
    if (branchId) void flushSave().catch(() => {
      // Keep this draft. SaveRecovery owns the retry and any conflict decision.
    });
  };
  const sources = useBlueprint((state) => state.sources);
  const evidenceScope =
    data.family === "evidence" && data.sourceId
      ? sources.find((item) => item.id === data.sourceId)?.share_scope ?? "unknown"
      : null;
  const poolOptions = nodes
    .filter((candidate) => candidate.data.family === "constraint")
    .map((candidate) => ({
      id: candidate.data.resourceId ?? candidate.id,
      title: candidate.data.title,
    }));

  /**
   * One transactional fork of the complete candidate graph at the captured
   * revision. Nothing is written to the live branch, so an abandoned preview
   * leaves no silent edit behind and a rejected fork leaves no child.
   */
  const applyOnFork = async (preview: MechanismPreview) => {
    if (!preview.applicability.ok || mechanismBusy) return;
    setMechanismBusy(true);
    setMechanismStatus("forking");
    try {
      await flushSave();
      const state = useBlueprint.getState();
      if (state.saveState === "conflict" || state.saveState === "error") {
        setMechanismStatus("save_failed");
        return;
      }
      // The preview is a claim about a specific graph. Re-resolve it after the
      // save: if the route moved, the older claim's numbers are not applied.
      const current = previewMechanism(
        state.nodes,
        state.edges,
        preview.presetId,
        preview.fork ? { fork: true } : {},
      );
      if (!current || previewFingerprint(current) !== previewFingerprint(preview)) {
        setMechanismStatus("stale_preview");
        return;
      }
      const prepared = prepareMechanism(
        {
          nodes: state.nodes,
          edges: state.edges,
          requestedUnits,
          nextNodeNumber: state.nextNodeNumber,
        },
        current,
      );
      const child = await forkPrepared({
        name: "Mechanism: " + preview.title,
        baseRev: state.rev,
        nodes: prepared.nodes,
        edges: prepared.edges,
      });
      if (!child) {
        setMechanismStatus("fork_rejected");
        return;
      }
      pendingMechanismNotice = "forked " + child;
      pendingMechanismPreset = preview.presetId;
      useBlueprint.getState().select(node.id);
    } catch {
      setMechanismStatus("save_failed");
    } finally {
      setMechanismBusy(false);
    }
  };
  const linkedEvidence = edges
    .filter((edge) => edge.relation === "attaches_evidence" && edge.target === node.id)
    .map((edge) => nodes.find((candidate) => candidate.id === edge.source))
    .filter((candidate): candidate is BoardNode => Boolean(candidate));
  const practiceProcess =
    nodes.find(
      (candidate) =>
        candidate.data.family === "process" &&
        typeof candidate.data.activeSeconds === "number" &&
        candidate.data.activeSeconds > 0,
    ) ?? nodes.find((candidate) => candidate.data.family === "process");
  const practiceInputs = capacityInputs(
    nodes,
    requestedUnits,
    capacityKey(projection.scenario, practiceProcess?.data.resourceId ?? ""),
    node.id,
  );
  const breakEven = projection.scenario ? firstBreakEven(projection.scenario) : null;
  const masteryRows = practiceInputs
    ? FAMILIES.map((family) => {
        const item = makeItem(practiceInputs, "mechanism", family.id);
        return { family: family.label, mastery: item ? masteryOf(drills, item.fingerprint) : null };
      })
    : [];

  const gate = data.gates?.find((candidate) => candidate.id === "proof_approved") ?? {
    id: "proof_approved",
    state: "pass" as GateState,
  };
  const setGate = (patch: Partial<typeof gate>) => {
    const current = useBlueprint
      .getState()
      .nodes.find((candidate) => candidate.id === node.id);
    const gates = current?.data.gates ?? [];
    const index = gates.findIndex((candidate) => candidate.id === "proof_approved");
    const existing = index >= 0 ? gates[index] : { id: "proof_approved", state: "pass" as GateState };
    const nextGate = { ...existing, ...patch };
    const nextGates =
      index >= 0
        ? gates.map((candidate, position) => (position === index ? nextGate : candidate))
        : [...gates, nextGate];
    update(node.id, { gates: nextGates });
  };
  const updateFieldMeta = (key: string, patch: { unit?: string; claimId?: string }) => {
    const existing = data.fieldMeta?.[key] ?? {};
    update(node.id, {
      fieldMeta: { ...(data.fieldMeta ?? {}), [key]: { ...existing, ...patch } },
    });
  };
  const provenanceField = (key: string, label: string) => (
    <div className="three-up" key={key}>
      <label className="mini-field" htmlFor={`field-prov-${key}`}>
        <span>{label}</span>
        <select
          id={`field-prov-${key}`}
          value={data.provenance?.[key] ?? "unknown"}
          onChange={(event) =>
            update(node.id, {
              provenance: {
                ...(data.provenance ?? {}),
                [key]: event.target.value as Provenance,
              },
            })
          }
        >
          <option value="observed">observed</option>
          <option value="assumed">assumed</option>
          <option value="unknown">unknown</option>
          <option value="disputed">disputed</option>
        </select>
      </label>
      <label className="mini-field" htmlFor={`field-claim-${key}`}>
        <span>Claim ref</span>
        <input
          id={`field-claim-${key}`}
          type="text"
          value={data.fieldMeta?.[key]?.claimId ?? ""}
          onChange={(event) => updateFieldMeta(key, { claimId: event.target.value })}
        />
      </label>
      <label className="mini-field" htmlFor={`field-unit-${key}`}>
        <span>Unit</span>
        <input
          id={`field-unit-${key}`}
          type="text"
          value={data.fieldMeta?.[key]?.unit ?? ""}
          onChange={(event) => updateFieldMeta(key, { unit: event.target.value })}
        />
      </label>
    </div>
  );

  return (
    <div className="inspector__body" data-testid="inspector-body">
      <p className="inspector__family">{data.family}</p>
      <h3>{data.title}</h3>
      {showOrigin && <InputOrigin node={node} meta={meta} currency={currency} onInspect={id => {
        setTab("inputs");
        requestAnimationFrame(() => {
          if (useBlueprint.getState().selectedId !== node.id) return;
          const field = document.getElementById(id) ?? document.getElementById("field-split-evidence-mode");
          field?.focus();
        });
      }} />}
      {claimCheck}
      {planAction}
      <div className="row">
        <button
          id="focus-toggle"
          type="button"
          className="button button--quiet"
          aria-pressed={focusMode}
          onClick={toggleFocus}
        >
          Focus neighbors
        </button>
        <button id="trace-selected" type="button" className="button button--quiet" onClick={onTrace}>
          Read route and responsibilities
        </button>
      </div>

      <div className="inspector-tabs" role="tablist" aria-label="Card drawer">
        <button id="tab-how" type="button" role="tab" aria-selected={tab === "how"} onClick={() => setTab("how")}>
          How it works
        </button>
        <button id="tab-inputs" type="button" role="tab" aria-selected={tab === "inputs"} onClick={() => setTab("inputs")}>
          Inputs
        </button>
        <button id="tab-evidence" type="button" role="tab" aria-selected={tab === "evidence"} onClick={() => setTab("evidence")}>
          Evidence
        </button>
        <button id="tab-practice" type="button" role="tab" aria-selected={tab === "practice"} onClick={() => setTab("practice")}>
          Practice
        </button>
      </div>

      {tab === "how" && (
        <div className="inspector__tab" id="panel-how">
          <p className="inspector__detail">{howItWorks(data)}</p>
          <p className="hint">
            The drawer reads this card; only the Inputs tab changes a saved value. Evidence and
            mastery keep their own state.
          </p>
        </div>
      )}

      {tab === "evidence" && (
        <div className="inspector__tab" id="panel-evidence">
          {data.family === "evidence" ? (
            <>
              <p className="inspector__detail">“{data.quote ?? "No quote"}”</p>
              <p className="inspector__detail">
                Source: {data.sourceTitle ?? "unknown"}
                {evidenceScope ? ` · share scope: ${evidenceScope}` : ""}
              </p>
              {data.sourceId && data.sourceSha256 && (
                <>
                  <p className="inspector__detail">
                    Anchored at {data.sourceStart}–{data.sourceEnd} · sha {data.sourceSha256.slice(0, 12)}…
                  </p>
                  <button
                    id="evidence-open-claim-source"
                    type="button"
                    className="button button--quiet"
                    onClick={() =>
                      onOpenClaimSource({
                        id: data.sourceId as string,
                        start: data.sourceStart ?? 0,
                        end: data.sourceEnd ?? 0,
                      })
                    }
                  >
                    Open this claim&apos;s source
                  </button>
                </>
              )}
              <p className="hint">
                {evidenceScope === "private"
                  ? "This source is private and withheld from external exports until its scope changes."
                  : "A quoted sentence is literal presence in a source version, not proof of the claim."}
              </p>
            </>
          ) : (
            <>
              <p className="inspector__detail">
                Claims attached to this card: {linkedEvidence.length || "none"}.
              </p>
              <ul className="linked-evidence">
                {linkedEvidence.map((evidence) => (
                  <li key={evidence.id}>
                    <strong>{evidence.data.title}</strong>
                    <span className={`badge badge--${evidence.data.review ?? "assumed"}`}>
                      {evidence.data.review ?? "assumed"}
                    </span>
                    <p>{evidence.data.quote ?? "No quote attached."}</p>
                    <p className="small muted">{evidence.data.sourceTitle ?? "source unknown"}</p>
                  </li>
                ))}
              </ul>
              <button id="evidence-open-sources" type="button" className="button button--quiet" onClick={onOpenSources}>
                Open Sources
              </button>
              <p className="hint">A quoted sentence is literal presence in a source version, not proof of the claim.</p>
            </>
          )}
        </div>
      )}

      {tab === "practice" && (
        <div className="inspector__tab" id="panel-practice">
          <ul className="mastery-list">
            {masteryRows.map((row) => (
              <li key={row.family}>
                <span>{row.family}</span>
                <strong className={row.mastery?.green ? "good-text" : "muted"}>
                  {row.mastery?.green ? "Mastered" : row.mastery?.reason ?? "needs a process and pool"}
                </strong>
              </li>
            ))}
          </ul>
          <button id="practice-open-drill" type="button" className="button button--quiet" onClick={onOpenDrill}>
            Open Drill
          </button>
          <p className="hint">Mastery needs two distinct unaided 2/2 attempts across mechanism and transfer.</p>
        </div>
      )}

      {tab === "inputs" && (
        <>
      {data.family === "demand" && (
        <>
          <TextField
            id="field-actor"
            label="Payer"
            value={data.actor ?? ""}
            onChange={(value) => update(node.id, { actor: value })}
          />
          <TextField
            id="field-decision-owner"
            label="Decision owner"
            value={data.decisionOwner ?? ""}
            onChange={(value) => update(node.id, { decisionOwner: value })}
          />
          <NumberField
            id="field-price"
            label={`Price per ${unitLabel}`}
            value={data.unitPriceCents}
            scale={100}
            suffix={currency}
            step={0.5}
            onChange={(value) => update(node.id, { unitPriceCents: value })}
          />
          <NumberField
            id="field-promised-days"
            label="Service promise"
            value={data.promisedDays}
            scale={1}
            suffix="days"
            onChange={(value) => update(node.id, { promisedDays: value })}
          />
          <NumberField
            id="field-buyer-max-days"
            label="Buyer deadline"
            value={data.buyerMaxDays}
            scale={1}
            suffix="days"
            onChange={(value) => update(node.id, { buyerMaxDays: value })}
          />
          <TextField
            id="field-cohort"
            label="Eligible cohort"
            value={data.cohort ?? ""}
            onChange={(value) => update(node.id, { cohort: value })}
          />
          <TextField
            id="field-unit-of-work"
            label="Unit of work"
            value={data.unitOfWork ?? ""}
            onChange={(value) => update(node.id, { unitOfWork: value })}
          />
          <TextField
            id="field-period"
            label="Observation period"
            value={data.period ?? ""}
            onChange={(value) => update(node.id, { period: value })}
          />
          <TextField
            id="field-committed-load"
            label="Committed load"
            value={data.committedLoad ?? ""}
            onChange={(value) => update(node.id, { committedLoad: value })}
          />
          <TextField
            id="field-quality-floor"
            label="Quality floor"
            value={data.qualityFloor ?? ""}
            onChange={(value) => update(node.id, { qualityFloor: value })}
          />
          <TextField
            id="field-outcome-definition"
            label="Outcome definition"
            value={data.outcomeDefinition ?? ""}
            onChange={(value) => update(node.id, { outcomeDefinition: value })}
          />
          <NumberField
            id="field-elapsed-days"
            label="Elapsed days (request to release)"
            value={data.elapsedDays}
            scale={1}
            suffix="days"
            onChange={(value) => update(node.id, { elapsedDays: value })}
          />
          {provenanceField("unitPriceCents", "Price")}
          {provenanceField("requestedUnits", "Volume")}
          <p className="hint">Requested volume is the slider, not this card.</p>
        </>
      )}

      {data.family === "process" && (
        <>
          <TextField
            id="field-actor"
            label="Actor"
            value={data.actor ?? ""}
            onChange={(value) => update(node.id, { actor: value })}
          />
          <label className="mini-field" htmlFor="field-resource-id">
            <span>Capacity pool</span>
            <select
              id="field-resource-id"
              value={data.resourceId ?? ""}
              onChange={(event) => update(node.id, { resourceId: event.target.value || undefined })}
            >
              <option value="">unassigned</option>
              {poolOptions.map((pool) => (
                <option key={pool.id} value={pool.id}>
                  {pool.title} ({pool.id})
                </option>
              ))}
            </select>
          </label>
          <label className="mini-field" htmlFor="field-tag">
            <span>Leverage</span>
            <select
              id="field-tag"
              value={data.tag ?? ""}
              onChange={(event) => update(node.id, { tag: event.target.value })}
            >
              <option value="">untagged</option>
              <option value="Unstructured Intake">Unstructured Intake</option>
              <option value="Rule Check">Rule Check</option>
              <option value="Human Liability">Human Liability</option>
              <option value="Physical Cap">Physical Cap</option>
            </select>
          </label>
          <NumberField
            id="field-active-minutes"
            label="Active time"
            value={data.activeSeconds}
            scale={60}
            suffix={`min / ${unitLabel}`}
            step={0.5}
            onChange={(value) => update(node.id, { activeSeconds: value })}
          />
          <NumberField
            id="field-queue-wait-seconds"
            label="Queue wait before step"
            value={data.queueWaitSeconds}
            scale={1}
            max={1_000_000_000}
            suffix={`s / ${unitLabel}`}
            onChange={(value) => {
              if (value === data.queueWaitSeconds) return;
              const fieldMeta = { ...data.fieldMeta };
              delete fieldMeta.queueWaitSeconds;
              update(node.id, {
                queueWaitSeconds: value,
                provenance: { ...data.provenance, queueWaitSeconds: value === null ? "unknown" : "assumed" },
                fieldMeta,
              });
            }}
          />
          <small>Same cases as active time. Blank means unknown. Waiting is not labor.</small>
          <NumberField
            id="field-setup-minutes"
            label="Setup"
            value={data.setupSeconds}
            scale={60}
            suffix="min / batch"
            step={0.5}
            onChange={(value) => update(node.id, { setupSeconds: value })}
          />
          <NumberField
            id="field-batch-size"
            label="Batch size"
            value={data.batchSize}
            scale={1}
            suffix={unitPlural}
            onChange={(value) => update(node.id, { batchSize: value ?? undefined })}
          />
          <NumberField
            id="field-unit-cents"
            label={`Materials / ${unitLabel}`}
            value={data.unitCents}
            scale={100}
            suffix={`${currency} / ${unitLabel}`}
            step={0.5}
            onChange={(value) => update(node.id, { unitCents: value })}
          />
          <NumberField
            id="field-setup-cents"
            label="Batch setup fee"
            value={data.setupCents}
            scale={100}
            suffix={`${currency} / batch`}
            step={0.5}
            onChange={(value) => update(node.id, { setupCents: value })}
          />
          <NumberField
            id="field-rework-bps"
            label="Rework probability"
            value={data.reworkBps}
            scale={100}
            suffix="%"
            step={0.5}
            onChange={(value) => update(node.id, { reworkBps: value })}
          />
          <NumberField
            id="field-repeat-cents"
            label="Repeat cost"
            value={data.repeatCents}
            scale={100}
            suffix={`${currency} / retry`}
            step={0.5}
            onChange={(value) => update(node.id, { repeatCents: value })}
          />
          <NumberField
            id="field-rate"
            label="Operator rate"
            value={data.rateCentsPerHour}
            scale={100}
            suffix={`${currency} / hour`}
            step={5}
            onChange={(value) => update(node.id, { rateCentsPerHour: value })}
          />
          {provenanceField("activeSeconds", "Time")}
          {provenanceField("queueWaitSeconds", "Queue wait provenance")}
          {provenanceField("rateCentsPerHour", "Rate")}
          {provenanceField("unitCents", "Material cost")}
          <label className="mini-field" htmlFor="field-gate">
            <span>Proof approval</span>
            <select
              id="field-gate"
              value={gate.state}
              onChange={(event) => setGate({ state: event.target.value as GateState })}
            >
              <option value="pass">pass</option>
              <option value="fail">fail</option>
              <option value="unknown">unknown</option>
            </select>
          </label>
          <div className="two-up">
            <label className="mini-field" htmlFor="field-gate-reviewer">
              <span>Gate reviewer</span>
              <input
                id="field-gate-reviewer"
                type="text"
                value={gate.reviewer ?? ""}
                onChange={(event) => setGate({ reviewer: event.target.value })}
              />
            </label>
            <label className="mini-field" htmlFor="field-gate-condition">
              <span>Pass condition</span>
              <input
                id="field-gate-condition"
                type="text"
                value={gate.condition ?? ""}
                onChange={(event) => setGate({ condition: event.target.value })}
              />
            </label>
          </div>
          <label className="mini-field" htmlFor="field-gate-measured">
            <span>Measured value or source</span>
            <input
              id="field-gate-measured"
              type="text"
              value={gate.measured ?? ""}
              onChange={(event) => setGate({ measured: event.target.value })}
            />
          </label>
          <label className="mini-field" htmlFor="field-failure">
            <span>What breaks?</span>
            <input
              id="field-failure"
              type="text"
              value={data.failure ?? ""}
              onChange={(event) => update(node.id, { failure: event.target.value })}
            />
          </label>
          <TextField
            id="field-owner"
            label="Decision owner"
            value={data.owner ?? ""}
            onChange={(value) => update(node.id, { owner: value })}
          />
          <TextField
            id="field-artifact-in"
            label="Artifact in"
            value={data.artifactIn ?? ""}
            onChange={(value) => update(node.id, { artifactIn: value })}
          />
          <TextField
            id="field-artifact-out"
            label="Artifact out"
            value={data.artifactOut ?? ""}
            onChange={(value) => update(node.id, { artifactOut: value })}
          />
          <p className="inspector__detail">
            {data.artifactIn ?? "unknown input"} → {data.artifactOut ?? "unknown output"} · owner{" "}
            {data.owner ?? "unknown"}
          </p>
          <p className="inspector__detail">
            Evidence: {linkedEvidence.length ? linkedEvidence.map((item) => item.data.title).join(", ") : "none attached"}.
          </p>
        </>
      )}

      {data.family === "decision" && (
        <>
          <TextField
            id="field-split-attribute"
            label="Case attribute"
            value={data.attribute ?? ""}
            onChange={(value) => update(node.id, { attribute: value })}
          />
          <TextField
            id="field-split-value"
            label="Takes the standard arm when it equals"
            value={data.standardWhen ?? ""}
            onChange={(value) => update(node.id, { standardWhen: value })}
          />
          <label className="mini-field" htmlFor="field-split-missing">
            <span>If the attribute is missing</span>
            <select
              id="field-split-missing"
              value={data.missing ?? "hold"}
              onChange={(event) =>
                update(node.id, { missing: event.target.value as "hold" | "exception" })
              }
            >
              <option value="hold">Hold with a named reason</option>
              <option value="exception">Take the exception arm</option>
            </select>
          </label>
          <TextField
            id="field-split-gate"
            label="Hold gate id"
            value={data.holdGate ?? ""}
            onChange={(value) => update(node.id, { holdGate: value })}
          />
          <label className="mini-field" htmlFor="field-split-placement">
            <span>Authority check</span>
            <select
              id="field-split-placement"
              value={data.holdPlacement ?? "before_exception"}
              onChange={(event) =>
                update(node.id, {
                  holdPlacement: event.target.value as "before_exception" | "after_exception",
                })
              }
            >
              <option value="before_exception">Before exception review</option>
              <option value="after_exception">After exception review</option>
            </select>
          </label>
          <NumberField
            id="field-split-baseline-seconds"
            label="Old route per case"
            value={data.baselineSeconds}
            scale={1}
            max={86_400}
            suffix="seconds; blank or 0 disables comparison"
            onChange={(value) => update(node.id, { baselineSeconds: value })}
          />
          <label className="mini-field" htmlFor="field-split-evidence-mode">
            <span>Routing evidence mode</span>
            <select
              id="field-split-evidence-mode"
              disabled={frozenCases}
              value={observedMode ? "observed" : "scenario"}
              onChange={(event) => {
                if (event.target.value === "observed") {
                  setCaseDraft(observedCanonical);
                } else {
                  setCaseDraft(null);
                  if (data.observedCases?.length) {
                    update(node.id, {
                      observedCases: null, order: "standard_first",
                      provenance: { ...data.provenance, observedCases: "unknown" },
                    });
                  }
                }
              }}
            >
              <option value="scenario">Scenario counts (assumed mix)</option>
              <option value="observed">Observed case list (arrival order)</option>
            </select>
          </label>
          {observedMode ? (
            <>
              <label className="mini-field" htmlFor="field-split-observed">
                <span>Observed cases (one per line: id, standard|exception|unknown[, source])</span>
                <textarea
                  id="field-split-observed"
                  rows={5}
                  readOnly={frozenCases}
                  value={observedDraft}
                  aria-invalid={!!caseError}
                  aria-describedby="field-observation-notice"
                  onChange={(event) => setCaseDraft(event.target.value)}
                />
              </label>
              <p className="hint" role="status" id="field-observation-notice">
                {practiceOriginal ? "This practice original is locked. Fork a variant to explore another mix." :
                  frozenCases ? "Ground Truth is locked. Fork a variant to explore another mix." :
                  caseError ?? (caseDraft === null && data.provenance?.observedCases === "observed"
                    ? "Confirmed observations. Switch to Scenario counts to test an assumed mix."
                    : "Draft only. Use de-identified source records. Keep hypothetical cases in Scenario counts." +
                      (parentId ? "" : " Confirming locks this baseline when saved."))}
              </p>
              {!frozenCases && (
                <button type="button" id="field-split-confirm-observed"
                  disabled={!!caseError || !parsed.cases.length ||
                    (data.provenance?.observedCases === "observed" && observedDraft === observedCanonical)}
                  onClick={confirmCases}>
                  Confirm actual observations
                </button>
              )}
            </>
          ) : (
            <>
          <label className="mini-field" htmlFor="field-split-order">
            <span>Arrival order</span>
            <select
              id="field-split-order"
              value={data.order ?? "standard_first"}
              onChange={(event) =>
                update(node.id, {
                  order: event.target.value as "standard_first" | "exception_first" | "interleaved",
                })
              }
            >
              <option value="standard_first">Standard cases first</option>
              <option value="exception_first">Exception cases first</option>
              <option value="interleaved">Interleaved</option>
            </select>
          </label>
          <NumberField
            id="field-split-standard"
            label="Standard cases"
            max={10_000}
            value={data.standardCases ?? null}
            scale={1}
            step={1}
            onChange={(value) => update(node.id, { standardCases: value })}
          />
          <NumberField
            id="field-split-exception"
            label="Exception cases"
            max={10_000}
            value={data.exceptionCases ?? null}
            scale={1}
            step={1}
            onChange={(value) => update(node.id, { exceptionCases: value })}
          />
          <NumberField
            id="field-split-missing-cases"
            label="Cases with no classification"
            max={10_000}
            value={data.missingCases ?? null}
            scale={1}
            suffix="cases of the requested volume"
            step={1}
            onChange={(value) => update(node.id, { missingCases: value })}
          />
          <p id="field-split-missing-note" className="hint">
            Cases whose triage attribute was not observed. They follow the “If the attribute is
            missing” choice above and are never counted as standard.
            {(() => {
              const counted =
                (data.standardCases ?? 0) + (data.exceptionCases ?? 0) + (data.missingCases ?? 0);
              return (
                " Declared: " +
                counted +
                " of " +
                requestedUnits +
                " requested" +
                (counted === requestedUnits ? "." : "; the classes must add up to the requested volume.")
              );
            })()}
          </p>
            </>
          )}
          <p className="hint">
            Every case takes exactly one arm. The standard, exception and missing counts must add up
            to the demand&apos;s requested units; a step on both arms is outside this version&apos;s
            contract.
          </p>
        </>
      )}

      {data.family === "constraint" && (
        <>
          <p className="inspector__detail">Pool {data.resourceId ?? "unknown"}</p>
          <NumberField
            id="field-available-minutes"
            label="Available"
            value={data.availableSeconds}
            scale={60}
            suffix="min / week"
            step={5}
            onChange={(value) => update(node.id, { availableSeconds: value })}
          />
          {provenanceField("availableSeconds", "Capacity provenance")}
          {(() => {
            const poolId = data.resourceId ?? node.id;
            const isBinding = bindingPoolId !== null && bindingPoolId !== "" && bindingPoolId === poolId;
            return (
              <section className="try-branch" id="try-on-branch-block" aria-label="Try on a branch">
                <p className="hint">
                  A trial forks this branch and keeps the baseline beside it: added, removed and
                  changed cards are labelled, and the verdict names the decisive pool, the work it
                  displaces, the denominator and the first reversal.
                </p>
                <button
                  id="try-on-branch"
                  type="button"
                  className="button button--quiet"
                  disabled={!isBinding || !onTryOnBranch || trialBusy}
                  aria-busy={trialBusy}
                  onClick={onTryOnBranch}
                >
                  {trialBusy ? "Opening the trial…" : trialOpen ? "Trial open" : "Try on a branch"}
                </button>
                {!isBinding && (
                  <p id="try-on-branch-note" className="small muted">
                    This pool does not bind.{" "}
                    {bindingPoolId
                      ? `The decisive pool is ${bindingPoolId}.`
                      : "No pool binds this route yet."}
                  </p>
                )}
                {trialOpen && (
                  <p id="try-on-branch-active" className="small">
                    The trial is open on the canvas; its baseline is ghosted in place.
                  </p>
                )}
              </section>
            );
          })()}
        </>
      )}

      {data.family === "economics" && (
        <>
          <NumberField
            id="field-fixed"
            label="Fixed weekly"
            value={data.fixedWeeklyCents}
            scale={100}
            suffix={currency}
            step={50}
            onChange={(value) => update(node.id, { fixedWeeklyCents: value })}
          />
          <label className="mini-field" htmlFor="field-currency">
            <span>Currency</span>
            <select
              id="field-currency"
              value={data.currency ?? "CAD"}
              onChange={(event) => update(node.id, { currency: event.target.value as "CAD" | "USD" })}
            >
              <option value="CAD">CAD</option>
              <option value="USD">USD</option>
            </select>
          </label>
          <label className="mini-field" htmlFor="field-perspective">
            <span>Perspective</span>
            <select
              id="field-perspective"
              value={data.perspective ?? "shop"}
              onChange={(event) => update(node.id, { perspective: event.target.value })}
            >
              <option value="shop">shop</option>
              <option value="firm">firm</option>
              <option value="buyer">buyer</option>
              <option value="operator">operator</option>
              <option value="career">career</option>
            </select>
          </label>
          {provenanceField("fixedWeeklyCents", "Fixed cost")}
          <label className="mini-field" htmlFor="field-variable-basis">
            <span>Per-unit cost</span>
            <select
              id="field-variable-basis"
              value={variableCost.basis}
              onChange={(event) => {
                const basis = event.target.value as VariableBasis;
                // "Known" needs an amount to be meaningful; 0 is a legitimate
                // starting value because zero is a decision, not a blank.
                update(node.id, {
                  variableBasis: basis,
                  variableCentsPerUnit: basis === "known" ? (variableCost.cents ?? 0) : null,
                });
              }}
            >
              <option value="excluded">Not modeled</option>
              <option value="known">Known amount</option>
              <option value="unknown">Unknown</option>
              {variableCost.basis === "legacy_unspecified" && (
                <option value="legacy_unspecified">Legacy record — choose above</option>
              )}
            </select>
          </label>
          {variableCost.basis === "known" && (
            <NumberField
              id="field-variable-cents"
              label="Per unit"
              value={variableCost.cents}
              scale={100}
              suffix={`${currency} / ${unitLabel}`}
              step={0.5}
              onChange={(value) =>
                update(node.id, { variableCentsPerUnit: value, variableBasis: "known" })
              }
            />
          )}
          {variableCost.diagnostic && (
            <p id="variable-cost-note" className="inspector__detail">
              {variableCost.diagnostic}
            </p>
          )}
          <NumberField
            id="field-actual-cash"
            label="Actual cash received"
            value={data.actualCashCents ?? null}
            scale={100}
            suffix={currency}
            step={5}
            onChange={(value) => update(node.id, { actualCashCents: value })}
          />
          <NumberField
            id="field-assumed-benefit"
            label="Assumed benefit"
            value={data.assumedBenefitCents ?? null}
            scale={100}
            suffix={currency}
            step={5}
            onChange={(value) => update(node.id, { assumedBenefitCents: value })}
          />
          <NumberField
            id="field-measured-result"
            label="Measured result"
            value={data.measuredResultCents ?? null}
            scale={100}
            suffix={currency}
            step={5}
            onChange={(value) => update(node.id, { measuredResultCents: value })}
          />
          <label className="mini-field" htmlFor="field-loss-condition">
            <span>Plain-language loss condition</span>
            <input
              id="field-loss-condition"
              type="text"
              value={data.lossCondition ?? ""}
              onChange={(event) => update(node.id, { lossCondition: event.target.value })}
            />
          </label>
          <p id="break-even" className="inspector__detail">
            First cost-covering quantity:{" "}
            {breakEven === null
              ? "not computed"
              : breakEven.state === "found"
                ? `${breakEven.units} ${unitPlural}`
                : breakEven.state === "none_in_range"
                  ? `none in 0 to ${requestedUnits}`
                  : "unknown"}
          </p>
          <p className="hint">
            Contribution = price × served − materials × served − per-unit cost × served −
            labour minutes × rate − batch setup fee − fixed weekly. The batch setup fee is on the
            process card; this card owns the fixed weekly cost and the per-unit charge.
          </p>
          <section className="inspector__mechanisms" id="mechanisms">
            <p className="inspector__detail">Mechanism presets</p>
            <p className="hint">
              A preset binds to this route's own minutes, pools and owners. Applying one writes the
              whole candidate to a child branch at this revision; this branch is never edited.
            </p>
            <div className="row">
              {PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  id={`preview-mechanism-${preset.id}`}
                  className="button button--quiet"
                  onClick={() => {
                    setMechanism(previewMechanism(nodes, edges, preset.id));
                    setMechanismStatus(null);
                  }}
                >
                  Preview: {preset.title}
                </button>
              ))}
            </div>
            {mechanism && (
              <div id="mechanism-preview" data-executable={mechanism.nonExecutableReason ? "false" : "true"}>
                <p>
                  <strong>{mechanism.title}</strong> · {mechanism.operator}
                  {mechanism.nonExecutableReason ? " · not executable" : ""}
                </p>
                <p>{mechanism.thesis}</p>
                <p className="small">
                  <strong>Required artifact:</strong> {mechanism.requiredArtifact}
                </p>
                <p className="small">
                  <strong>Eligibility:</strong> {mechanism.eligibility}
                </p>
                <p className="small">
                  <strong>Accepted unit:</strong> {mechanism.acceptedUnit}
                </p>
                <p className="small">
                  <strong>Expected structural edit:</strong> {mechanism.expectedEdit}
                </p>
                <ul>
                  {mechanism.diff.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
                <p className="small">
                  Burden: {mechanism.addedBurden} ({mechanism.burdenOwner || "unassigned"})
                </p>
                <p className="small">
                  Added load: {mechanism.addedLoad.seconds === null ? "unknown" : mechanism.addedLoad.seconds + " s"}{" "}
                  for {mechanism.addedLoad.owner || "unassigned"} — {mechanism.addedLoad.note}
                </p>
                <p className="small">
                  Protected gate: {mechanism.protectedGate ?? "none"} · Source:{" "}
                  {mechanism.sources.join(", ") || "none"}
                </p>
                <p className="small">Fallback: {mechanism.fallback}</p>
                <p className="small">
                  Counterexample: {mechanism.counterexample.text}
                  {mechanism.counterexample.triggered
                    ? " — triggered on this route: " + mechanism.counterexample.detail
                    : " — not observed here: " + mechanism.counterexample.detail}
                </p>
                <p className="small">Evidence to collect: {mechanism.evidenceToCollect}</p>
                <p className="small">Stop if: {mechanism.stopCondition}</p>
                <p className="small">Rollback: {mechanism.rollback}</p>
                <details id="mechanism-bindings">
                  <summary>Local bindings and assumptions</summary>
                  <ul>
                    {mechanism.bindings.map((binding) => (
                      <li key={binding.id} className="small">
                        {binding.label}: {String(binding.value)} ({binding.unit}) ·{" "}
                        {binding.local
                          ? "local: " + binding.local
                          : "assumption: " + (binding.assumption ?? "unlabelled")}
                      </li>
                    ))}
                  </ul>
                </details>
                {mechanism.nonExecutableReason && (
                  <p id="mechanism-non-executable" className="small muted">
                    {mechanism.nonExecutableReason}
                  </p>
                )}
                {mechanism.rule && (
                  <p id="mechanism-rule" className="small">
                    Rule: {mechanism.rule}
                  </p>
                )}
                {!mechanism.applicability.ok &&
                  mechanism.applicability.reasons.map((reason) => (
                    <p key={reason} role="alert" className="error-text">
                      {reason}
                    </p>
                  ))}
                <div className="row">
                  <button
                    id="apply-mechanism"
                    type="button"
                    className="button"
                    disabled={
                      !mechanism.applicability.ok || (mechanism.alreadyApplied && !mechanism.fork) || mechanismBusy
                    }
                    onClick={() => {
                      void applyOnFork(mechanism);
                    }}
                  >
                    {mechanism.fork ? "Apply the fork proposal on a new branch" : "Apply on a new branch"}
                  </button>
                  <button
                    id="fork-mechanism"
                    type="button"
                    className="button button--quiet"
                    disabled={mechanismBusy}
                    onClick={() => {
                      const next = previewMechanism(nodes, edges, mechanism.presetId, { fork: true });
                      setMechanism(next);
                      setMechanismStatus(next ? "fork_previewed" : null);
                    }}
                  >
                    Fork a second proposal
                  </button>
                  {mechanismStatus && (
                    <span id="mechanism-status" role="status">
                      {mechanismStatus}
                    </span>
                  )}
                </div>
              </div>
            )}
          </section>
          <section className="inspector__designs" id="designs">
            <p className="inspector__detail">Competing designs</p>
            <p className="hint">
              Current practice, a low-tech change and an assisted version, each with its claimant,
              beneficiary and the party absorbing the work. The assisted design pays for the
              reviewer's check, the handoff and machine retries; every ratio is a labelled
              assumption. An ownership change needs evidence.
            </p>
            <button
              id="compare-designs"
              type="button"
              className="button button--quiet"
              onClick={() => setDesigns(buildDesignSet(nodes, edges, requestedUnits))}
            >
              Compare designs
            </button>
            {designs && (
              <div id="design-comparison">
                <p id="designs-statement" className="small">
                  {designs.statement}
                </p>
                <table className="pool-table" aria-label="Competing designs">
                  <thead>
                    <tr>
                      <th scope="col">Design</th>
                      <th scope="col">Result</th>
                      <th scope="col">Who</th>
                    </tr>
                  </thead>
                  <tbody>
                    {designs.designs.map((design) => [
                      <tr key={design.kind} id={`design-${design.kind}`}>
                        <td>{design.title}</td>
                        <td>
                          {design.rejected
                            ? "Rejected: " + design.rejected
                            : design.result
                              ? (design.result.units ?? "unknown") +
                                " served · " +
                                design.result.status +
                                " · " +
                                (design.result.contributionCents === null
                                  ? "contribution unknown"
                                  : formatMoney(design.result.contributionCents, currency)) +
                                " · " +
                                (design.result.minutes === null
                                  ? "minutes unknown"
                                  : design.result.minutes + " min")
                              : "not computed"}
                        </td>
                        <td className="small">
                          Claimant: {design.claimant}; beneficiary: {design.beneficiary};
                          burden: {design.burdenParty}
                        </td>
                      </tr>,
                      <tr
                        key={design.kind + "-assumptions"}
                        id={`design-assumptions-${design.kind}`}
                        data-basis={design.assumptions.length > 0 ? "assumption" : "local"}
                        className="small muted"
                      >
                        <td colSpan={3}>
                          {design.assumptions.length > 0
                            ? "Ratios and basis: " + design.assumptions.join(" ")
                            : "No ratio is applied: the branch's recorded inputs are used as they stand."}
                        </td>
                      </tr>,
                    ])}
                  </tbody>
                </table>
                <div className="row">
                  {designs.designs
                    .filter((design) => design.preview && !design.rejected)
                    .map((design) => (
                      <button
                        key={design.kind}
                        id={`apply-design-${design.kind}`}
                        type="button"
                        className="button"
                        disabled={mechanismBusy}
                        onClick={() => {
                          if (design.preview) void applyOnFork(design.preview);
                        }}
                      >
                        Apply {design.title} on a new branch
                      </button>
                    ))}
                </div>
                <p className="small muted">
                  Provenance:{" "}
                  {designs.provenanceComplete
                    ? "every design names its inputs or its rejection"
                    : "a design has no provenance"}
                  .
                </p>
              </div>
            )}
          </section>
          <LoopPanel
            blueprintId={blueprintId}
            branchId={branchId}
            branchName={branchName}
            rev={rev}
            nodes={nodes}
            edges={edges}
            requestedUnits={requestedUnits}
          />
          <StressPanel nodes={nodes} edges={edges} baselineId={branchName + " · rev " + rev} />
        </>
      )}

      {data.family === "evidence" && (
        <>
          <p className="inspector__detail">“{data.quote ?? "No quote"}”</p>
          <p className="inspector__detail">
            Source: {data.sourceTitle ?? "unknown"}
            {evidenceScope ? ` · share scope: ${evidenceScope}` : ""}
          </p>
          {data.quoteContext && (
            <p id="review-context" className="inspector__detail">
              …{data.quoteContext}…
            </p>
          )}
          {data.sourceId && data.sourceSha256 && (
            <>
              <p className="inspector__detail">
                Anchored at {data.sourceStart}–{data.sourceEnd} · sha {data.sourceSha256.slice(0, 12)}…
              </p>
              <button
                id="open-claim-source"
                type="button"
                className="button button--quiet"
                onClick={() =>
                  onOpenClaimSource({
                    id: data.sourceId as string,
                    start: data.sourceStart ?? 0,
                    end: data.sourceEnd ?? 0,
                  })
                }
              >
                Open this claim's source
              </button>
            </>
          )}
          <p className="inspector__detail">Review: {data.review ?? "assumed"}</p>
          <label className="mini-field" htmlFor="field-claim-reviewer">
            <span>Reviewer</span>
            <input
              id="field-claim-reviewer"
              type="text"
              value={data.reviewer ?? ""}
              onChange={(event) => update(node.id, { reviewer: event.target.value })}
            />
          </label>
          <div className="review-buttons" role="group" aria-label="Review support">
            {(["supported", "contradicted", "unresolved"] as const).map((state) => (
              <button
                key={state}
                id={`review-${state}`}
                type="button"
                aria-pressed={data.review === state}
                onClick={() => update(node.id, { review: state })}
              >
                {state}
              </button>
            ))}
          </div>
          <div className="two-up">
            <label className="mini-field" htmlFor="field-claim-subject">
              <span>Subject</span>
              <input
                id="field-claim-subject"
                type="text"
                value={data.subject ?? ""}
                onChange={(event) => update(node.id, { subject: event.target.value })}
              />
            </label>
            <label className="mini-field" htmlFor="field-claim-period">
              <span>Period</span>
              <input
                id="field-claim-period"
                type="text"
                value={data.period ?? ""}
                onChange={(event) => update(node.id, { period: event.target.value })}
              />
            </label>
          </div>
          <div className="two-up">
            <label className="mini-field" htmlFor="field-claim-units">
              <span>Units</span>
              <input
                id="field-claim-units"
                type="text"
                value={data.units ?? ""}
                onChange={(event) => update(node.id, { units: event.target.value })}
              />
            </label>
            <label className="mini-field" htmlFor="field-claim-eligibility">
              <span>Eligibility</span>
              <input
                id="field-claim-eligibility"
                type="text"
                value={data.eligibility ?? ""}
                onChange={(event) => update(node.id, { eligibility: event.target.value })}
              />
            </label>
          </div>
          <label className="mini-field" htmlFor="field-claim-direction">
            <span>Direction</span>
            <input
              id="field-claim-direction"
              type="text"
              value={data.direction ?? ""}
              onChange={(event) => update(node.id, { direction: event.target.value })}
            />
          </label>
          <p className="hint">Review status is independent of every number.</p>
        </>
      )}

      {data.family === "action" && <p className="inspector__detail">{data.detail ?? "—"}</p>}
      {data.family !== "evidence" && data.family !== "action" && <GateEditor node={node} />}
        </>
      )}

      {/* W4c: the pointer alternative to dragging. Each press is one edit. */}
      <details className="nudge">
        <summary id="arrange-card">Arrange</summary>
        <span className="nudge__label" id="nudge-label">
          Position
        </span>
        <div
          className="nudge__pad"
          role="group"
          aria-labelledby="nudge-label"
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            // Escape goes back to the card: the card is the object that moved.
            event.preventDefault();
            event.stopPropagation();
            requestNodeFocus(node.id);
          }}
        >
          <button
            id="nudge-left"
            type="button"
            className="quiet small"
            aria-label="Nudge left by 20 canvas units"
            onClick={() => nudge(node.id, -NUDGE_STEP, 0)}
          >
            <span aria-hidden="true">←</span> Left
          </button>
          <button
            id="nudge-right"
            type="button"
            className="quiet small"
            aria-label="Nudge right by 20 canvas units"
            onClick={() => nudge(node.id, NUDGE_STEP, 0)}
          >
            <span aria-hidden="true">→</span> Right
          </button>
          <button
            id="nudge-up"
            type="button"
            className="quiet small"
            aria-label="Nudge up by 20 canvas units"
            onClick={() => nudge(node.id, 0, -NUDGE_STEP)}
          >
            <span aria-hidden="true">↑</span> Up
          </button>
          <button
            id="nudge-down"
            type="button"
            className="quiet small"
            aria-label="Nudge down by 20 canvas units"
            onClick={() => nudge(node.id, 0, NUDGE_STEP)}
          >
            <span aria-hidden="true">↓</span> Down
          </button>
        </div>
        <p className="hint" id="nudge-hint">
          Each press moves the card 20 canvas units and is one undo step: nudge is the keyboard
          alternative to dragging. Escape returns focus to the card.
        </p>
      </details>

      <button
        id="delete-node"
        type="button"
        className="button button--quiet danger"
        onClick={() => remove(node.id)}
      >
        Remove card
      </button>
    </div>
  );
}
