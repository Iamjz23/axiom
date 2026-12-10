import { useEffect, useMemo, useRef, useState } from "react";
import { Board } from "../canvas/Board";
import { edgeLabel } from "../domain/connections";
import { heldDocument, localSelection, type DocumentKind, type DocumentView } from "../domain/documents";
import { fetchOutwardEnvelope, PrintRefused, releasePrintArtifact } from "../api/envelope";
import {
  checkPrepared,
  composeOutward,
  envelopeHeldDuringRefresh,
  envelopeRefreshDelay,
  type OutwardEnvelope,
  type PreparedArtifact,
} from "../domain/outwardEnvelope";
import { NO_BASELINE, readComparedBaseline, type ComparedBaseline } from "../api/comparedBaseline";
import { branchCurrency, formatMinutes, formatMoney, pluralUnit, statusLabel, unitNoun } from "../domain/format";
import { hasDecisionCard, projectRouted } from "../domain/routedProjection";
import { buildDesignSet, type DesignSet } from "../domain/designs";
import { runStressSuite, type StressReport } from "../domain/stress";
import { advanceLoop, resumeLoop, runLoop, type LoopState } from "../domain/loop";
import { PRESETS, previewMechanism, type MechanismPreview } from "../domain/mechanisms";
import { compareRouted } from "../domain/routedComparison";
import { summariseRouted } from "../domain/routedSummary";
import { simulateRouted } from "../engine/routed.mjs";
import { RoutedStatus } from "../panels/RoutedStatus";
import { FAMILIES, capacityInputs, makeItem, masteryOf } from "../domain/mastery";
import { predictionChoices, predictionVerdict } from "../domain/predict";
import { capacityKey, decisionDriver, projectGraph, type Projection } from "../domain/project";
import { resolveVariableCost } from "../domain/variableCost";
import { firstBreakEven } from "../engine/simulate.mjs";
import type { SeedKind } from "../domain/seeds";
import type {
  BoardEdge,
  BoardNode,
  CardData,
  ContextLabel,
  GateState,
  Provenance,
  Relation,
  VariableBasis,
} from "../domain/types";
import { FieldLogDrawer } from "../panels/FieldLogDrawer";
import { SourcesDrawer } from "../panels/SourcesDrawer";
import { ComparePanel } from "../panels/ComparePanel";
import { DrillPanel } from "../panels/DrillPanel";
import { TracePanel } from "../panels/TracePanel";
import { ReturnVisitPanel } from "../panels/ReturnVisitPanel";
import { RegisterPanel } from "../panels/RegisterPanel";
import { ExportPanel } from "../panels/ExportPanel";
import { OpportunityPanel } from "../panels/OpportunityPanel";
import { ProjectsPanel } from "../panels/ProjectsPanel";
import { FieldTrialPanel } from "../panels/FieldTrialPanel";
import { FieldProtocolPanel } from "../panels/FieldProtocolPanel";
import { OutcomeSearchPanel } from "../panels/OutcomeSearchPanel";
import { ReviewDrawer } from "../panels/ReviewDrawer";
import { FieldRecordsPanel } from "../panels/FieldRecordsPanel";
import { ImportReview } from "../panels/ImportReview";
import { ScenarioLibrary } from "../panels/ScenarioLibrary";
import { api, type Assessment } from "../api/client";
import { sessionId } from "../domain/session";
import { TemplatePanel } from "../panels/TemplatePanel";
import { ActionPanel } from "../panels/ActionPanel";
import { useBlueprint } from "../state/blueprint";
import { caseTrailOf, comparable, denominatorSentence } from "../domain/caseTrail";
import { packById } from "../domain/packs";
import type { Route } from "../state/blueprint";

type Health = { ok: boolean; version: string; mode: string; provider?: string };

const RELATION_LABEL: Record<Relation, string> = {
  flows_to: "volume flows to",
  uses_resource: "takes minutes from",
  attaches_evidence: "evidence attaches to",
  targets: "action targets",
  context: "context annotation",
};

const SAVE_LABEL: Record<string, string> = {
  idle: "Draft",
  saving: "Saving…",
  saved: "Saved",
  unsaved: "Unsaved",
  conflict: "Conflict",
  error: "Save failed",
};

export function BlueprintScreen() {
  const title = useBlueprint((state) => state.title);
  const packRef = useBlueprint((state) => state.pack);
  const route = useBlueprint((state) => state.route);
  const requestedUnits = useBlueprint((state) => state.requestedUnits);
  const nodes = useBlueprint((state) => state.nodes);
  const edges = useBlueprint((state) => state.edges);
  const selectedId = useBlueprint((state) => state.selectedId);
  const predictOpen = useBlueprint((state) => state.predictOpen);
  const prediction = useBlueprint((state) => state.prediction);
  const predictCase = useBlueprint((state) => state.predictCase);
  const connectError = useBlueprint((state) => state.connectError);
  const hydrated = useBlueprint((state) => state.hydrated);
  const blueprintId = useBlueprint((state) => state.blueprintId);
  const branchId = useBlueprint((state) => state.branchId);
  const branches = useBlueprint((state) => state.branches);
  const branchName = useBlueprint((state) => state.branchName);
  const saveState = useBlueprint((state) => state.saveState);
  const saveError = useBlueprint((state) => state.saveError);
  const pendingSource = useBlueprint((state) => state.pendingSource);
  const sourceNotice = useBlueprint((state) => state.sourceNotice);
  const retryPendingSource = useBlueprint((state) => state.retryPendingSource);
  const dismissSourceNotice = useBlueprint((state) => state.dismissSourceNotice);
  const sources = useBlueprint((state) => state.sources);
  const logs = useBlueprint((state) => state.logs);
  const privateLogCount = useBlueprint((state) => state.privateLogCount);
  const rev = useBlueprint((state) => state.rev);
  const hydrate = useBlueprint((state) => state.hydrate);
  const startSeed = useBlueprint((state) => state.startSeed);
  const addDecision = useBlueprint((state) => state.addDecision);
  const switchBranch = useBlueprint((state) => state.switchBranch);
  const forkCurrent = useBlueprint((state) => state.forkCurrent);
  const retrySave = useBlueprint((state) => state.retrySave);
  const reloadSaved = useBlueprint((state) => state.reloadSaved);
  const setRequestedUnits = useBlueprint((state) => state.setRequestedUnits);
  const setRoute = useBlueprint((state) => state.setRoute);
  const setLens = useBlueprint((state) => state.setLens);
  const lens = useBlueprint((state) => state.lens);
  const addProcess = useBlueprint((state) => state.addProcess);
  const updateNodeData = useBlueprint((state) => state.updateNodeData);
  const connect = useBlueprint((state) => state.connect);
  const openPredict = useBlueprint((state) => state.openPredict);
  const answerPredict = useBlueprint((state) => state.answerPredict);
  const undo = useBlueprint((state) => state.undo);
  const branchIdForAssessment = useBlueprint((state) => state.branchId);
  const redo = useBlueprint((state) => state.redo);
  const history = useBlueprint((state) => state.history);
  const future = useBlueprint((state) => state.future);

  const [health, setHealth] = useState<Health | null>(null);
  const [healthFailed, setHealthFailed] = useState(false);
  // M7.1: the assessment of this case, attributable to its own session.
  const [assessmentScore, setAssessmentScore] = useState(4);
  const [assessmentBinding, setAssessmentBinding] = useState(false);
  const [assessmentHelp, setAssessmentHelp] = useState("");
  const [assessmentRows, setAssessmentRows] = useState<Assessment[]>([]);
  const [assessmentStatus, setAssessmentStatus] = useState<string | null>(null);
  // The case is the project plus its branch: two projects cannot collide on a
  // branch id, and a return visit to the same case lands on the same key.
  const assessmentCaseKey = blueprintId
    ? blueprintId + ":" + (branchIdForAssessment ?? "baseline")
    : "unassigned";

  useEffect(() => {
    if (!predictOpen || !blueprintId) {
      setAssessmentRows([]);
      return;
    }
    let cancelled = false;
    api
      .listAssessments(blueprintId, { case_key: assessmentCaseKey })
      .then((response) => {
        if (!cancelled) setAssessmentRows(response.items);
      })
      .catch(() => {
        if (!cancelled) setAssessmentRows([]);
      });
    return () => {
      cancelled = true;
    };
  }, [predictOpen, blueprintId, assessmentCaseKey, assessmentStatus]);

  const recordAssessment = async () => {
    if (!blueprintId || !predictCase || prediction === null) return;
    setAssessmentStatus("saving");
    try {
      await api.createAssessment(blueprintId, {
        branch_id: branchIdForAssessment,
        session_id: sessionId(),
        case_key: assessmentCaseKey,
        question: predictCase.question,
        answer: prediction,
        answer_label:
          predictionChoices(predictCase).find((choice) => choice.key === prediction)?.label ?? null,
        outcome_selected: predictCase.key,
        score: assessmentScore,
        binding_correct: assessmentBinding,
        revision: rev,
        help_used: assessmentHelp
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean),
      });
      setAssessmentStatus("recorded");
    } catch {
      setAssessmentStatus("error");
    }
  };

  const amendAssessment = async (assessmentId: string, score: number) => {
    setAssessmentStatus("amending");
    try {
      await api.updateAssessment(assessmentId, { score });
      setAssessmentStatus("amended");
    } catch (problem) {
      setAssessmentStatus(problem instanceof Error ? problem.message : "error");
    }
  };

  const [sourceId, setSourceId] = useState("demand");
  const [targetId, setTargetId] = useState("print");
  const [relation, setRelation] = useState<Relation>("flows_to");
  const [contextLabel, setContextLabel] = useState<ContextLabel>("information");
  const [drawer, setDrawer] = useState<"sources" | "fieldlog" | null>(null);
  const [forkName, setForkName] = useState("");
  const [compareOpen, setCompareOpen] = useState(false);
  const [traceOpen, setTraceOpen] = useState(false);
  const [returnOpen, setReturnOpen] = useState(false);
  const [registerOpen, setRegisterOpen] = useState(false);
  const [sourceFocus, setSourceFocus] = useState<{ id: string; start: number; end: number } | null>(null);
  const [drillOpen, setDrillOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [opportunityOpen, setOpportunityOpen] = useState(false);
  const [templateOpen, setTemplateOpen] = useState(false);
  const [actionOpen, setActionOpen] = useState(false);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [trialOpen, setTrialOpen] = useState(false);
  const [protocolOpen, setProtocolOpen] = useState(false);
  const [outcomesOpen, setOutcomesOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [fieldRecordsOpen, setFieldRecordsOpen] = useState(false);
  // R1-3: the export drawer's preview is rendered from the same authorization
  // envelope the download and the print are composed from, never from the
  // client's own copy of the sharing state (which cannot see the dependency graph).
  // `null` is the held state: not yet read, or the read failed.
  const [previewEnvelope, setPreviewEnvelope] = useState<OutwardEnvelope | null>(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [docKind, setDocKind] = useState<DocumentKind>("interview");
  const [printBusy, setPrintBusy] = useState(false);
  /** The envelope-checked artifact the next print will render (M1.4). */
  const [printArtifact, setPrintArtifact] = useState<PreparedArtifact | null>(null);
  const [documentSelection, setDocumentSelection] = useState<{
    claims: string[];
    questions: string[];
  } | null>(null);
  const [newKind, setNewKind] = useState<SeedKind>("shelf");
  const [newWord, setNewWord] = useState("");


  // One table for "which panel is open", so adding a panel is one row instead
  // of an edit in the open ternary and the close chain.
  const panels: Array<{ key: string; isOpen: boolean; close: () => void }> = [
    { key: `drawer-${drawer ?? ""}`, isOpen: drawer !== null, close: () => setDrawer(null) },
    { key: "compare", isOpen: compareOpen, close: () => setCompareOpen(false) },
    { key: "trace", isOpen: traceOpen, close: () => setTraceOpen(false) },
    { key: "return", isOpen: returnOpen, close: () => setReturnOpen(false) },
    { key: "register", isOpen: registerOpen, close: () => setRegisterOpen(false) },
    { key: "drill", isOpen: drillOpen, close: () => setDrillOpen(false) },
    { key: "export", isOpen: exportOpen, close: () => setExportOpen(false) },
    { key: "opportunities", isOpen: opportunityOpen, close: () => setOpportunityOpen(false) },
    { key: "actions", isOpen: templateOpen, close: () => setTemplateOpen(false) },
    { key: "preview", isOpen: actionOpen, close: () => setActionOpen(false) },
    { key: "projects", isOpen: projectsOpen, close: () => setProjectsOpen(false) },
    { key: "cases", isOpen: libraryOpen, close: () => setLibraryOpen(false) },
    { key: "import", isOpen: importOpen, close: () => setImportOpen(false) },
    { key: "trials", isOpen: trialOpen, close: () => setTrialOpen(false) },
    { key: "protocol", isOpen: protocolOpen, close: () => setProtocolOpen(false) },
    { key: "outcomes", isOpen: outcomesOpen, close: () => setOutcomesOpen(false) },
    { key: "review", isOpen: reviewOpen, close: () => setReviewOpen(false) },
    { key: "field-records", isOpen: fieldRecordsOpen, close: () => setFieldRecordsOpen(false) },
  ];
  const activePanel = panels.find((panel) => panel.isOpen) ?? null;
  const openPanel = activePanel?.key ?? null;
  const closePanel = () => activePanel?.close();
  const [announcement, setAnnouncement] = useState("");
  const [announcePending, setAnnouncePending] = useState(false);
  // Announcing inside the commit handler would read the volume from the render
  // that is still on screen, so the message is produced after the state settles.
  const announceResult = () => setAnnouncePending(true);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  useEffect(() => {
    // A selected claim list belongs to one branch; switching clears it.
    setDocumentSelection(null);
  }, [branchId]);

  // D-22: the pair the export's sensitivity section reports on. Read only while
  // the export is open; the print/download path reads it again with the other
  // permission inputs, so the composed page never rests on this render's copy.
  const rootBranchId = branches.find((branch) => branch.parent_id === null)?.id ?? null;
  const [comparedBaseline, setComparedBaseline] = useState<ComparedBaseline>(NO_BASELINE);
  useEffect(() => {
    if (!exportOpen || !rootBranchId || rootBranchId === branchId) {
      setComparedBaseline(NO_BASELINE);
      return;
    }
    let live = true;
    void readComparedBaseline(rootBranchId).then((read) => {
      if (live) setComparedBaseline(read);
    });
    return () => {
      live = false;
    };
  }, [exportOpen, rootBranchId, branchId, rev]);

  // The preview's authorization. Read when the drawer opens and again whenever the
  // saved revision or the sharing state (sources, observations) moves while it is
  // open, and when the envelope it holds expires. The `markdown` destination is
  // read-only on the server (only a print envelope is remembered for release), so a
  // preview never prepares a print.
  const [previewTick, setPreviewTick] = useState(0);
  const expiryRead = useRef(false);
  const expiryStreak = useRef(0);
  // The inputs the last envelope was read for; an expiry re-read keeps that envelope
  // only when none of them moved in the meantime.
  const previewInputs = useRef<unknown[]>([]);
  useEffect(() => {
    if (!exportOpen || !blueprintId || !branchId) {
      setPreviewEnvelope(null);
      setPreviewFailed(false);
      return;
    }
    let live = true;
    let expiry: number | undefined;
    // R3-5: how many reads in a row were caused by expiry alone; a saved revision
    // or a sharing change starts the count again.
    const inputs = [blueprintId, branchId, rev, sources, logs, privateLogCount];
    const unchanged =
      previewInputs.current.length === inputs.length &&
      inputs.every((value, index) => Object.is(value, previewInputs.current[index]));
    previewInputs.current = inputs;
    const causedByExpiry = expiryRead.current && unchanged;
    const streak = causedByExpiry ? expiryStreak.current + 1 : 0;
    expiryRead.current = false;
    expiryStreak.current = streak;
    // R4-5: a re-read caused by expiry alone keeps the envelope on screen until the
    // new one arrives; any other cause (a saved revision, a sharing change, a close
    // and reopen) clears it, because the old answer belongs to the old state.
    setPreviewEnvelope((held) => envelopeHeldDuringRefresh(held, causedByExpiry));
    setPreviewFailed(false);
    fetchOutwardEnvelope(blueprintId, branchId, "markdown")
      .then((envelope) => {
        if (!live) return;
        setPreviewEnvelope(envelope);
        // The server's own lifetime, not a comparison with this browser's clock.
        expiry = window.setTimeout(() => {
          expiryRead.current = true;
          setPreviewTick((tick) => tick + 1);
        }, envelopeRefreshDelay(envelope, streak));
      })
      .catch(() => {
        if (!live) return;
        // A read that failed leaves nothing to rely on: the held envelope is about
        // to lapse, so it goes with the failure rather than outliving its lifetime.
        setPreviewEnvelope(null);
        setPreviewFailed(true);
      });
    return () => {
      live = false;
      if (expiry !== undefined) window.clearTimeout(expiry);
    };
  }, [exportOpen, blueprintId, branchId, rev, sources, logs, privateLogCount, previewTick]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "z") return;
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo]);

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (saveState === "unsaved" || saveState === "saving") {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [saveState]);

  useEffect(() => {
    if (!openPanel) return;
    const previous = document.activeElement as HTMLElement | null;
    const findPanel = () => {
      const panels = Array.from(document.querySelectorAll<HTMLElement>(".drawer"));
      return panels.at(-1) ?? null;
    };
    const focusables = () => {
      const panel = findPanel();
      if (!panel) return { panel: null, items: [] as HTMLElement[] };
      const items = Array.from(
        panel.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.offsetParent !== null);
      return { panel, items };
    };
    const focusFirst = () => {
      const { panel, items } = focusables();
      if (!panel) return;
      if (!panel.hasAttribute("tabindex")) panel.tabIndex = -1;
      (items[0] ?? panel).focus();
    };
    // The drawer is rendered in this same commit; wait one frame for it.
    const frame = window.requestAnimationFrame(focusFirst);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closePanel();
        return;
      }
      if (event.key !== "Tab") return;
      const { panel, items } = focusables();
      if (!panel) return;
      if (items.length === 0) {
        event.preventDefault();
        panel.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (!panel.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener("keydown", onKey);
      previous?.focus?.();
    };
    // The panel content can change while open; re-run only when the outer
    // panel identity changes, so typing does not steal focus.
  }, [openPanel]);

  useEffect(() => {
    let live = true;
    fetch("/api/health")
      .then((response) => (response.ok ? response.json() : Promise.reject(response.status)))
      .then((body: Health) => {
        if (live) setHealth(body);
      })
      .catch(() => {
        if (live) setHealthFailed(true);
      });
    return () => {
      live = false;
    };
  }, []);

  // A board with a split is a routed week: it compiles to routed-week/1 rather
  // than the serial path. The strip below renders that result, not a serial
  // approximation with the split erased.
  const routed = useMemo(
    () => (hasDecisionCard(nodes) ? projectRouted(nodes, edges) : null),
    [nodes, edges],
  );
  const routedRun = useMemo(() => {
    if (!routed?.spec) return null;
    try {
      const result = simulateRouted(routed.spec);
      return {
        summary: summariseRouted(result, routed.spec),
        // The old route is only drawn when the split records its baseline.
        comparison: compareRouted(routed.spec, result, routed.baselineSeconds),
      };
    } catch {
      return null;
    }
  }, [routed]);
  const routedSummary = routedRun?.summary ?? null;
  const projection = useMemo(
    () => projectGraph(nodes, edges, requestedUnits),
    [nodes, edges, requestedUnits],
  );
  useEffect(() => {
    if (!announcePending) return;
    setAnnouncePending(false);
    setAnnouncement(
      `${requestedUnits} requested, ${projection.result?.feasible?.units ?? "unknown"} feasible, ${
        projection.result ? statusLabel(projection.result.requested.status) : "not computed"
      }.`,
    );
  }, [announcePending, requestedUnits, projection]);
  const demand = nodes.find((node) => node.data.family === "demand");
  const unitLabel = unitNoun(demand?.data.unitLabel);
  const unitPlural = pluralUnit(demand?.data.unitLabel);
  const economicsNode = nodes.find((node) => node.data.family === "economics");
  const poolNode = nodes.find((node) => node.data.family === "constraint");
  const processNode = nodes.find((node) => node.data.family === "process");
  const assumptions = [
    typeof demand?.data.unitPriceCents === "number"
      ? `${formatMoney(demand.data.unitPriceCents, branchCurrency(nodes))} per ${unitLabel}.`
      : `Selling price per ${unitLabel} is unknown.`,
    typeof poolNode?.data.availableSeconds === "number"
      ? (() => {
          const label =
            poolNode.data.resourceLabel ??
            `${poolNode.data.resourceId ?? "pool"} minutes`;
          return `${formatMinutes(poolNode.data.availableSeconds * 10_000)} ${label}${
            label.trim().endsWith("this week") ? "" : " this week"
          }.`;
        })()
      : "The shared capacity is unknown.",
    typeof processNode?.data.rateCentsPerHour === "number"
      ? `${formatMoney(processNode.data.rateCentsPerHour, branchCurrency(nodes))} / hour for ${
          processNode.data.actor ?? "the operator"
        }.`
      : "The hourly rate is unknown.",
    "All amounts synthetic; contribution before unmodeled overhead.",
  ];
  const pilotOffer = economicsNode?.data.pilotOffer ?? null;
  const selected = nodes.find((node) => node.id === selectedId) ?? null;
  const masked = predictOpen && prediction === null;
  // The drawer's preview is composed by the same function the download and the
  // print use, from the returned envelope and nothing else. It is held (no title,
  // no claim, no number) until an envelope for THIS revision has arrived, when the
  // read failed, and when the envelope has expired or belongs to another revision.
  const documentView: DocumentView = (() => {
    if (!exportOpen || !previewEnvelope) return heldDocument(docKind, previewFailed);
    const composition = composeOutward({
      envelope: previewEnvelope,
      kind: docKind,
      destination: "markdown",
      now: Date.now(),
      board: {
        title,
        route,
        requestedUnits,
        nodes,
        edges,
        revision: rev,
        saved: saveState === "saved",
        branchName,
        blueprintId,
        branchId,
        selection: documentSelection,
        baseline: comparedBaseline,
      },
    });
    return composition.ok ? composition.artifact.view : heldDocument(docKind, previewFailed);
  })();

  const addStep = () => {
    const id = addProcess();
    setSourceId("demand");
    setTargetId(id);
    setRelation("flows_to");
  };

  /**
   * Handbook 5 step 8 and M1.4: "Recheck permissions at send time and at print
   * time", from ONE returned authorization. The server reads the sources, the
   * observations and the transitive blockers in one transaction and answers with
   * the destination's envelope; the document is composed from that answer, so no
   * earlier render's sharing state can reach it. Returns the prepared artifact,
   * or null (after saying why) when nothing may leave.
   */
  const prepareOutward = async (
    destination: "markdown" | "print",
  ): Promise<PreparedArtifact | null> => {
    const state = useBlueprint.getState();
    if (!state.hydrated || !state.blueprintId || !state.branchId) {
      window.alert("Save this case before it leaves the app, then try again.");
      return null;
    }
    let envelope: OutwardEnvelope;
    let baseline: ComparedBaseline = NO_BASELINE;
    try {
      await state.flushSave();
      const settled = useBlueprint.getState();
      if (!settled.blueprintId || !settled.branchId) return null;
      const rootNow = settled.branches.find((branch) => branch.parent_id === null)?.id ?? null;
      [envelope, baseline] = await Promise.all([
        fetchOutwardEnvelope(settled.blueprintId, settled.branchId, destination),
        rootNow && rootNow !== settled.branchId
          ? readComparedBaseline(rootNow)
          : Promise.resolve(NO_BASELINE),
      ]);
    } catch {
      // A failure to read the sharing state must not open the document; withhold.
      window.alert(
        "The sharing state could not be read, so nothing left the app. Check the connection, then try again.",
      );
      return null;
    }
    const latest = useBlueprint.getState();
    const composition = composeOutward({
      envelope,
      kind: docKind,
      destination,
      now: Date.now(),
      board: {
        title,
        route,
        requestedUnits: latest.requestedUnits,
        nodes: latest.nodes,
        edges: latest.edges,
        revision: latest.rev,
        saved: latest.saveState === "saved",
        branchName,
        blueprintId: latest.blueprintId,
        branchId: latest.branchId,
        selection: documentSelection,
        baseline,
      },
    });
    if (!composition.ok) {
      window.alert(composition.refusal.message);
      return null;
    }
    // Keep the on-screen drawers honest too; the artifact above never reads these.
    void state.refreshSources();
    void state.refreshLogs();
    return composition.artifact;
  };

  /**
   * Handbook M1.4: one prepared artifact, then print it. The page is built from
   * the envelope; just before the printer is called the server confirms the
   * artifact is unexpired and still the generation it prepared. `beforeprint`
   * starts no async work, so a keyboard print can never race a refresh; without a
   * prepared artifact the print stylesheet shows a neutral page, and a prepared
   * one is withdrawn the moment it expires.
   */
  /**
   * `printEpoch` changes whenever a prepared sheet is withdrawn; `printReleased`
   * names the one artifact the server has released. The sheet is shown to the
   * printer (`data-print-ready`) only for an artifact that is both released and
   * still current, so nothing that was not confirmed can be printed (R1-4).
   */
  const printEpoch = useRef(0);
  const printReleased = useRef<string | null>(null);
  const withdrawPrint = () => {
    printEpoch.current += 1;
    printReleased.current = null;
    delete document.body.dataset.printReady;
    setPrintArtifact(null);
  };

  const printWithCurrentPermissions = async () => {
    setPrintBusy(true);
    try {
      const artifact = await prepareOutward("print");
      if (!artifact) return;
      withdrawPrint();
      const epoch = printEpoch.current;
      // Mounted but not yet ready: the print stylesheet keeps showing the neutral
      // page until the server has released this artifact.
      setPrintArtifact(artifact);
      // Two frames: one commits the artifact, the next guarantees it painted.
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(null))),
      );
      try {
        // Bounded: a release that never answers is `print_unverified`.
        await releasePrintArtifact(artifact.blueprintId, artifact);
        const stale = checkPrepared(artifact, {
          blueprintId: useBlueprint.getState().blueprintId,
          branchId: useBlueprint.getState().branchId,
          revision: useBlueprint.getState().rev,
          now: Date.now(),
        });
        if (stale) throw new PrintRefused(`print_${stale.code}`, stale.message);
        if (printEpoch.current !== epoch) {
          // Withdrawn while the check was in flight (expiry, or a keyboard print).
          throw new PrintRefused("print_unverified", "The prepared print was withdrawn, so it did not go out.");
        }
      } catch (problem) {
        if (printEpoch.current === epoch) withdrawPrint();
        window.alert(
          problem instanceof PrintRefused
            ? `${problem.message} (${problem.code})`
            : "The print could not be checked, so it did not go out.",
        );
        return;
      }
      printReleased.current = artifact.envelopeId;
      document.body.dataset.printReady = "true";
      window.print();
    } finally {
      setPrintBusy(false);
    }
  };

  // A prepared sheet is a statement about one moment. Withdraw it when it expires,
  // and again synchronously in `beforeprint` when it is expired or was never
  // released, so a later keyboard print shows the neutral page instead of a stale
  // or unconfirmed one. Nothing here waits on the network.
  useEffect(() => {
    if (!printArtifact) return undefined;
    const remaining = printArtifact.expiresAt - Date.now();
    if (remaining <= 0) {
      withdrawPrint();
      return undefined;
    }
    const timer = window.setTimeout(withdrawPrint, remaining);
    const guard = () => {
      if (
        printReleased.current !== printArtifact.envelopeId ||
        Date.now() >= printArtifact.expiresAt
      ) {
        withdrawPrint();
      }
    };
    window.addEventListener("beforeprint", guard);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("beforeprint", guard);
    };
  }, [printArtifact]);

  useEffect(() => {
    const cleanup = () => {
      delete document.body.dataset.printReady;
      // One release covers one print: a later keyboard print is not confirmed.
      printReleased.current = null;
    };
    window.addEventListener("afterprint", cleanup);
    return () => window.removeEventListener("afterprint", cleanup);
  }, []);

  const runLocalBattleCard = async () => {
    const initial = useBlueprint.getState();
    if (!initial.blueprintId || !initial.branchId) {
      setExportOpen(true);
      return;
    }
    try {
      await initial.flushSave();
      // Re-read after the flush so base_rev is the revision the server has.
      const state = useBlueprint.getState();
      if (!state.blueprintId || !state.branchId) return;
      const response = await api.runAction("battle-card", {
        request_id: crypto.randomUUID(),
        blueprint_id: state.blueprintId,
        branch_id: state.branchId,
        base_rev: state.rev,
        target_id: null,
        source_spans: [],
        // The battle-card action offers two formats; a disposition memo is a
        // third document, and it is asked for as the interview format.
        args: { format: docKind === "pilot" ? "pilot" : "interview" },
      });
      const titleOf = (id: string) =>
        state.nodes.find((node) => node.id === id)?.data.title ?? id;
      const ids = (value: unknown) => (Array.isArray(value) ? (value as string[]) : []);
      setDocumentSelection({
        claims: ids(response.payload.claim_ids).map(titleOf),
        questions: ids(response.payload.question_ids).map(titleOf),
      });
    } catch {
      setDocumentSelection(localSelection(useBlueprint.getState().nodes));
    }
    setExportOpen(true);
  };

  return (
    <>
      <div className="app-shell" data-hydrated={hydrated ? "true" : "false"}>
        <a className="skip-link" href="#board">
          Skip to the board
        </a>
        <header className="topbar">
          <div className="brand">
            <span className="brand__mark">AXIOM</span>
            <span className="brand__sub">decision notebook</span>
          </div>
          <div className="topbar__title">
            <h1>{title}</h1>
          </div>
          <div className="topbar__actions">
            {/* The mode chip lives with the wrapping action row. In the squeezed
                title column a longer label ("FIXTURE" vs "LIVE") overflowed and
                drew over the save chip. */}
            <span
              className={`chip ${healthFailed ? "chip--offline" : "chip--fixture"}`}
              id="health-version"
              // Which provider answered, without widening the chip: a live run
              // names its model on hover so the operator can see what spent.
              title={health?.provider ? `Provider: ${health.provider}` : undefined}
            >
              {health ? `${health.mode} · v${health.version}` : healthFailed ? "API offline" : "connecting…"}
            </span>
            <span
              id="save-state"
              className={`chip chip--save-${saveState}`}
              role="status"
              aria-live="polite"
            >
              {SAVE_LABEL[saveState]}
            </span>
            <button id="open-export" type="button" className="button button--quiet" onClick={() => setExportOpen(true)}>
              Export
            </button>
            <button id="open-sources" type="button" className="button button--quiet" onClick={() => setDrawer("sources")}>
              Sources
            </button>
            <button id="open-fieldlog" type="button" className="button button--quiet" onClick={() => setDrawer("fieldlog")}>
              Field log
            </button>
            <button id="open-trace" type="button" className="button button--quiet" onClick={() => setTraceOpen(true)}>
              Trace
            </button>
            <button id="open-return" type="button" className="button button--quiet" onClick={() => setReturnOpen(true)}>
              Return visit
            </button>
            <button id="open-register" type="button" className="button button--quiet" onClick={() => setRegisterOpen(true)}>
              Register
            </button>
            <button id="open-drill" type="button" className="button button--quiet" onClick={() => setDrillOpen(true)}>
              Drill
            </button>
            <button
              id="open-opportunities"
              type="button"
              className="button button--quiet"
              onClick={() => setOpportunityOpen(true)}
            >
              Opportunities
            </button>
            <button id="open-actions" type="button" className="button button--quiet" onClick={() => setTemplateOpen(true)}>
              Templates
            </button>
            <button id="open-ai" type="button" className="button button--quiet" onClick={() => setActionOpen(true)}>
              AI actions
            </button>
            <button id="open-projects" type="button" className="button button--quiet" onClick={() => setProjectsOpen(true)}>
              Projects
            </button>
            <button id="open-trials" type="button" className="button button--quiet" onClick={() => setTrialOpen(true)}>
              Trials
            </button>
            <button
              id="open-protocol"
              type="button"
              className="button button--quiet"
              onClick={() => setProtocolOpen(true)}
            >
              Field protocol
            </button>
            <button id="open-outcomes" type="button" className="button button--quiet" onClick={() => setOutcomesOpen(true)}>
              Field outcomes
            </button>
            <button id="open-review" type="button" className="button button--quiet" onClick={() => setReviewOpen(true)}>
              Review
            </button>
            <button
              id="open-field-records"
              type="button"
              className="button button--quiet"
              onClick={() => setFieldRecordsOpen(true)}
            >
              Field records
            </button>
            <button id="open-import" type="button" className="button button--quiet" onClick={() => setImportOpen(true)}>
              Import
            </button>
            {blueprintId && (
              <button id="open-library" type="button" className="button button--quiet" onClick={() => setLibraryOpen(true)}>
                Cases
              </button>
            )}
            <select
              id="new-seed-kind"
              aria-label="New seed kind"
              value={newKind}
              onChange={(event) => setNewKind(event.target.value as SeedKind)}
            >
              <option value="shelf">shelf</option>
              <option value="accounting">accounting</option>
              <option value="blank">one word</option>
            </select>
            {newKind === "blank" && (
              <input
                id="new-word"
                type="text"
                aria-label="Word for the new case"
                placeholder="one word"
                value={newWord}
                onChange={(event) => setNewWord(event.target.value)}
              />
            )}
            <button
              id="new-seed"
              type="button"
              className="button button--quiet"
              onClick={() => void startSeed(newKind, newKind === "blank" ? newWord : undefined)}
            >
              New seed
            </button>
            <button
              id="print-card"
              type="button"
              className="button"
              aria-busy={printBusy}
              data-permissions-rechecked={printBusy ? "pending" : "idle"}
              onClick={() => void printWithCurrentPermissions()}
            >
              Print document
            </button>
          </div>
        </header>

        {sourceNotice && (
          <div className="save-banner" role="status" id="source-notice">
            <span>{sourceNotice}</span>
            {pendingSource && (
              <button
                id="retry-source"
                type="button"
                className="button button--quiet"
                onClick={() => void retryPendingSource()}
              >
                Retry saving the source
              </button>
            )}
            <button
              id="dismiss-source-notice"
              type="button"
              className="button button--quiet"
              onClick={dismissSourceNotice}
            >
              Dismiss
            </button>
          </div>
        )}

        {(saveState === "conflict" || saveState === "error") && (
          <div className="save-banner" role="alert">
            <span>{saveError ?? "The save did not complete."}</span>
            {saveState === "conflict" && (
              <>
                <button id="reload-saved" type="button" className="button button--quiet" onClick={() => void reloadSaved()}>
                  Reload saved
                </button>
                <button id="retry-save" type="button" className="button button--quiet" onClick={() => void retrySave()}>
                  Keep my draft
                </button>
              </>
            )}
            {saveState === "error" && (
              <button id="retry-save" type="button" className="button button--quiet" onClick={() => void retrySave()}>
                Retry
              </button>
            )}
          </div>
        )}

        {blueprintId && packRef && (
          <div className="case-brief" id="case-brief">
            <span className="chip chip--fixture">{packRef.industry}</span>
            <strong>{packRef.decision}</strong>
            <span className="small muted">
              Unit: {packRef.unit} · Beneficiary: {packRef.beneficiary} · Release owner:{" "}
              {packRef.releaseOwner} ·{" "}
              {packRef.mainMetric.kind === "contribution"
                ? `weekly contribution (${packRef.mainMetric.currency})`
                : packRef.mainMetric.kind === "throughput"
                  ? `${packRef.mainMetric.unit} per week`
                  : `occupied time in ${packRef.mainMetric.pool}`}
            </span>
            {/* Handbook 7: each case carries its artifact, exception, rival,
                reversing observation and explicit evidence limits. */}
            <details id="case-contract">
              <summary className="small">Case contract</summary>
              <p className="small">Artifact: {packRef.artifact}</p>
              <p className="small">Exception: {packRef.exception}</p>
              <p className="small">Rival explanation: {packRef.rival}</p>
              <p className="small">Reversing observation: {packRef.reversingObservation}</p>
              <p className="small">Not modeled: {packRef.limitations}</p>
            <p className="small" id="case-stop-condition">
              Stop when: {packRef.stopCondition}
            </p>
            {(() => {
              // Handbook 3, first 15 minutes: a side-by-side case comparison with
              // a visible denominator. The pack's own cases are the comparison.
              const trail = caseTrailOf(
                packById(packRef.id)?.examples ?? [],
              );
              return (
                <div id="case-comparison" data-comparable={String(comparable(trail))}>
                  <p className="small" id="case-denominator">
                    {denominatorSentence(trail)}
                  </p>
                  {comparable(trail) ? (
                    <table className="compare-table">
                      <thead>
                        <tr>
                          <th scope="col">Case</th>
                          <th scope="col">Unit</th>
                          <th scope="col">Outcome</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr data-kind="ordinary">
                          <th scope="row">Ordinary</th>
                          <td>{trail.ordinary!.unit}</td>
                          <td>{trail.ordinary!.outcome}</td>
                        </tr>
                        <tr data-kind="exception">
                          <th scope="row">Exception</th>
                          <td>{trail.exception!.unit}</td>
                          <td>{trail.exception!.outcome}</td>
                        </tr>
                      </tbody>
                    </table>
                  ) : (
                    <ul className="log-list" id="case-comparison-limits">
                      {trail.limits.map((limit) => (
                        <li key={limit}>{limit}</li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })()}
            </details>
          </div>
        )}

        {blueprintId && (
          <div className="branchbar">
            <label htmlFor="branch-select">Branch</label>
            <select
              id="branch-select"
              value={branchId ?? ""}
              onChange={(event) => void switchBranch(event.target.value)}
            >
              {branches.map((branch) => (
                <option key={branch.id} value={branch.id}>
                  {branch.name}
                  {branch.parent_id ? " · fork" : " · baseline"}
                </option>
              ))}
            </select>
            <input
              id="fork-name"
              type="text"
              placeholder="Fork name"
              value={forkName}
              onChange={(event) => setForkName(event.target.value)}
            />
            <button
              id="fork-button"
              type="button"
              className="button button--quiet"
              onClick={async () => {
                const name = forkName.trim() || `Fork ${branches.length}`;
                const created = await forkCurrent(name);
                if (created) setForkName("");
              }}
            >
              Fork
            </button>
            <button
              id="compare-button"
              type="button"
              className="button button--quiet"
              onClick={() => setCompareOpen(true)}
            >
              Compare
            </button>
            <button
              id="undo-edit"
              type="button"
              className="button button--quiet"
              disabled={history.length === 0}
              onClick={() => undo()}
            >
              Undo
            </button>
            <button
              id="redo-edit"
              type="button"
              className="button button--quiet"
              disabled={future.length === 0}
              onClick={() => redo()}
            >
              Redo
            </button>
            <span className="small muted">
              {branchName}
              {branches.find((branch) => branch.id === branchId)?.parent_id
                ? " · child of baseline"
                : " · baseline"}
            </span>
          </div>
        )}

        <main className="workbench">
          <aside className="rail" aria-label="Inputs">
            <section>
              <h2>Inputs</h2>
              <label className="field" htmlFor="orders-slider">
                <span>Compatible {unitPlural} requested / week</span>
                <output htmlFor="orders-slider" className="field__value">
                  {requestedUnits}
                </output>
              </label>
              <input
                id="orders-slider"
                className="slider"
                type="range"
                min={0}
                max={10_000}
                step={1}
                value={requestedUnits}
                aria-label={`Compatible ${unitPlural} requested per week`}
                onChange={(event) => setRequestedUnits(Number(event.target.value))}
                onPointerUp={() => announceResult()}
                onKeyUp={() => announceResult()}
              />
              <VolumeControl
                value={requestedUnits}
                onChange={setRequestedUnits}
                onCommit={() => announceResult()}
                unitLabel={unitPlural}
              />
              <div className="scale" aria-hidden="true">
                <span>0</span>
                <span>10,000</span>
              </div>
            </section>

            <section>
              <h2>Route</h2>
              <div className="segmented" role="group" aria-label="Production route">
                <button
                  id="route-individual"
                  type="button"
                  aria-pressed={route === "individual"}
                  onClick={() => setRoute("individual")}
                >
                  Individual
                </button>
                <button
                  id="route-pooled"
                  type="button"
                  aria-pressed={route === "pooled"}
                  onClick={() => setRoute("pooled")}
                >
                  Pooled
                </button>
              </div>
              <p className="hint">
                The route is a hypothesis. Switching it changes the same operator pool, not the
                price or the buyer.
              </p>
            </section>

            <section>
              <h2>Lens</h2>
              <div className="segmented segmented--three" role="group" aria-label="View lens">
                <button
                  id="lens-business"
                  type="button"
                  aria-pressed={lens === "business"}
                  onClick={() => setLens("business")}
                >
                  Business
                </button>
                <button
                  id="lens-role"
                  type="button"
                  aria-pressed={lens === "role"}
                  onClick={() => setLens("role")}
                >
                  Role
                </button>
                <button
                  id="lens-workflow"
                  type="button"
                  aria-pressed={lens === "workflow"}
                  onClick={() => setLens("workflow")}
                >
                  Workflow
                </button>
              </div>
              <p className="hint">One graph, three readings. The lens changes no number and no node.</p>
            </section>

            <section>
              <h2>Connect</h2>
              <div className="connect-form">
                <label htmlFor="connect-source">
                  <span>From</span>
                  <select
                    id="connect-source"
                    value={sourceId}
                    onChange={(event) => setSourceId(event.target.value)}
                  >
                    {nodes.map((node) => (
                      <option key={node.id} value={node.id}>
                        {node.data.title}
                      </option>
                    ))}
                  </select>
                </label>
                <label htmlFor="connect-relation">
                  <span>Relation</span>
                  <select
                    id="connect-relation"
                    value={relation}
                    onChange={(event) => setRelation(event.target.value as Relation)}
                  >
                    {(Object.keys(RELATION_LABEL) as Relation[]).map((key) => (
                      <option key={key} value={key}>
                        {RELATION_LABEL[key]}
                      </option>
                    ))}
                  </select>
                </label>
                {relation === "context" && (
                  <label htmlFor="connect-context-label">
                    <span>Context</span>
                    <select
                      id="connect-context-label"
                      value={contextLabel}
                      onChange={(event) => setContextLabel(event.target.value as ContextLabel)}
                    >
                      <option value="money">money</option>
                      <option value="information">information</option>
                      <option value="material">material</option>
                      <option value="decision">decision rights</option>
                    </select>
                  </label>
                )}
                <label htmlFor="connect-target">
                  <span>To</span>
                  <select
                    id="connect-target"
                    value={targetId}
                    onChange={(event) => setTargetId(event.target.value)}
                  >
                    {nodes.map((node) => (
                      <option key={node.id} value={node.id}>
                        {node.data.title}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  id="connect-button"
                  type="button"
                  className="button button--quiet"
                  onClick={() =>
                    connect(
                      sourceId,
                      targetId,
                      relation,
                      relation === "context" ? contextLabel : undefined,
                    )
                  }
                >
                  Connect
                </button>
              </div>
              <p className="hint">The form and a drag between ports run the same validator.</p>
            </section>

            <section>
              <h2>Wires</h2>
              <ul className="wire-list">
                {edges.map((edge) => (
                  <li key={edge.id}>
                    <span>{edgeLabel(edge, nodes)}</span>
                    <button
                      id={`delete-${edge.id}`}
                      type="button"
                      className="quiet small"
                      aria-label={`Remove wire: ${edgeLabel(edge, nodes)}`}
                      onClick={() => useBlueprint.getState().deleteEdge(edge.id)}
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            </section>

            <section>
              <h2>Predict</h2>
              {!predictOpen && (
                <button id="predict-button" type="button" className="button button--quiet" onClick={openPredict}>
                  Predict the {requestedUnits}-{unitLabel} result
                </button>
              )}
              {predictOpen && predictCase && (
                <div id="predict-panel" className="predict">
                  {prediction === null ? (
                    <>
                      <p id="predict-question">{predictCase.question}</p>
                      <div className="predict__choices">
                        {predictionChoices(predictCase).map((choice) => (
                          <button
                            key={choice.key}
                            id={`predict-${choice.key}`}
                            type="button"
                            onClick={() => answerPredict(choice.key)}
                          >
                            {choice.label}
                          </button>
                        ))}
                      </div>
                    </>
                  ) : (
                    <div id="predict-result" role="status">
                      <p
                        className={
                          predictionVerdict(predictCase, prediction).correct ? "good" : "warn"
                        }
                      >
                        {predictionVerdict(predictCase, prediction).text}
                      </p>
                      <p className="small muted">
                        The question was frozen at {predictCase.units} {pluralUnit(predictCase.unitLabel)}{" "}
                        when it opened; a later edit does not re-grade it.
                      </p>
                      <div id="assessment-record">
                        <label className="mini-field" htmlFor="assessment-score">
                          <span>Score</span>
                          <select
                            id="assessment-score"
                            value={assessmentScore}
                            onChange={(event) => setAssessmentScore(Number(event.target.value))}
                          >
                            {[0, 1, 2, 3, 4, 5].map((value) => (
                              <option key={value} value={value}>
                                {value}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="small" htmlFor="assessment-binding">
                          <input
                            id="assessment-binding"
                            type="checkbox"
                            checked={assessmentBinding}
                            onChange={(event) => setAssessmentBinding(event.target.checked)}
                          />{" "}
                          I named the binding pool
                        </label>
                        <label className="mini-field" htmlFor="assessment-help">
                          <span>Help used (comma separated)</span>
                          <input
                            id="assessment-help"
                            type="text"
                            value={assessmentHelp}
                            onChange={(event) => setAssessmentHelp(event.target.value)}
                          />
                        </label>
                        <button
                          id="record-assessment"
                          type="button"
                          className="button"
                          disabled={assessmentStatus === "saving"}
                          onClick={() => void recordAssessment()}
                        >
                          Record assessment
                        </button>
                        {assessmentStatus && assessmentStatus !== "saving" && (
                          <span id="assessment-status" role="status" className="small muted">
                            {assessmentStatus}
                          </span>
                        )}
                      </div>
                      {assessmentRows.length > 0 && (
                        <div id="assessment-history">
                          <p className="small muted">Your assessments of this case</p>
                          <ul className="log-list">
                            {assessmentRows.map((row) => (
                              <li key={row.id} data-assessment={row.id}>
                                score {row.score ?? "—"} · {row.answer_label ?? row.answer} ·{" "}
                                {row.follow_up}
                                {row.first_score !== null &&
                                row.first_score !== undefined &&
                                row.first_score !== row.score
                                  ? " · first score " + row.first_score
                                  : ""}
                                {row.assessor_decision
                                  ? " · assessor " + row.assessor_decision
                                  : ""}
                                <label className="mini-field" htmlFor={"amend-score-" + row.id}>
                                  <span>Amend score</span>
                                  <select
                                    id={"amend-score-" + row.id}
                                    value={row.score ?? 4}
                                    onChange={(event) =>
                                      void amendAssessment(row.id, Number(event.target.value))
                                    }
                                  >
                                    {[0, 1, 2, 3, 4, 5].map((value) => (
                                      <option key={value} value={value}>
                                        {value}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </section>

            <section className="assumptions">
              <h2>Assumptions</h2>
              <ul>
                {assumptions.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </section>
          </aside>

          <section className="canvas-column" aria-label="Blueprint canvas">
            <div className="board-toolbar">
              <button id="add-process" type="button" className="button button--quiet" onClick={addStep}>
                + Process step
              </button>
              <button
                id="add-decision"
                type="button"
                className="button button--quiet"
                onClick={() => {
                  const id = addDecision();
                  if (id) useBlueprint.getState().select(id);
                }}
              >
                + Split
              </button>
              <span className="hint">Drag between ports, or use Connect. Volume is the only wire with a quantity.</span>
            </div>
            {connectError && (
              <p id="connect-error" className="connect-error" role="alert">
                {connectError}
              </p>
            )}
            <Board key={blueprintId ?? "no-blueprint"} />
          </section>

          <aside className="inspector" aria-label="Inspector">
            <h2>Inspector</h2>
            {selected ? (
              <Inspector
                node={selected}
                nodes={nodes}
                edges={edges}
                requestedUnits={requestedUnits}
                onOpenDrill={() => setDrillOpen(true)}
                onOpenSources={() => setDrawer("sources")}
                onTrace={() => setTraceOpen(true)}
                onOpenClaimSource={(focus) => {
                  setSourceFocus(focus);
                  setDrawer("sources");
                }}
              />
            ) : (
              <div className="inspector__empty">
                <p>Select a card to read and edit its inputs, owner and evidence.</p>
                <p className="hint">
                  Only the connected serial route enters the arithmetic. Dashed wires carry
                  evidence or a pool, never volume.
                </p>
              </div>
            )}
          </aside>
        </main>

        {routedSummary ? (
          <RoutedStatus
            summary={routedSummary}
            comparison={routedRun?.comparison ?? null}
            masked={masked}
          />
        ) : (
          <ScoreBar
            projection={projection}
            route={route}
            requestedUnits={requestedUnits}
            unitLabel={unitPlural}
            masked={masked}
            promisedDays={demand?.data.promisedDays ?? null}
            buyerMaxDays={demand?.data.buyerMaxDays ?? null}
            hasFixedCosts={(economicsNode?.data.fixedWeeklyCents ?? 0) > 0}
            driver={decisionDriver(nodes, projection)}
          />
        )}
        <p id="result-announcement" role="status" aria-live="polite" className="sr-only">
          {announcement}
        </p>

        {!hydrated && (
          <div className="start-gate" id="start-gate">
            <p>Loading the notebook…</p>
          </div>
        )}
        {hydrated && !blueprintId && (
          <div className="start-gate" id="start-gate">
            <div>
              <h2>Start with a decision</h2>
              <p>
                Pick a case by the decision it asks you to make, or start from your own source.
                Everything is local, editable and stored in one SQLite file.
              </p>
              <ScenarioLibrary />
              {saveError && <p role="alert">{saveError}</p>}
            </div>
          </div>
        )}
      </div>

      {openPanel && (
        <div className="drawer-backdrop" aria-hidden="true" onClick={closePanel} />
      )}
      {drawer === "sources" && (
        <SourcesDrawer
          focus={sourceFocus}
          onClose={() => {
            setDrawer(null);
            setSourceFocus(null);
          }}
        />
      )}
      {drawer === "fieldlog" && <FieldLogDrawer onClose={() => setDrawer(null)} />}
      {compareOpen && <ComparePanel onClose={() => setCompareOpen(false)} />}
      {returnOpen && <ReturnVisitPanel onClose={() => setReturnOpen(false)} />}
      {registerOpen && <RegisterPanel nodes={nodes} onClose={() => setRegisterOpen(false)} />}
      {traceOpen && (
        <TracePanel
          nodes={nodes}
          edges={edges}
          focusId={selectedId}
          onClose={() => setTraceOpen(false)}
        />
      )}
      {drillOpen && (
        <DrillPanel onClose={() => setDrillOpen(false)} projection={projection} />
      )}
      {exportOpen && (
        <ExportPanel
          kind={docKind}
          onKind={setDocKind}
          onPrint={() => void printWithCurrentPermissions()}
          onRecheck={() => prepareOutward("markdown")}
          pilot={pilotOffer}
          onPilot={(next) => {
            if (!economicsNode) return;
            updateNodeData(economicsNode.id, { pilotOffer: next });
          }}
          offers={economicsNode?.data.offerOptions ?? []}
          onOffers={(next) => {
            if (!economicsNode) return;
            updateNodeData(economicsNode.id, { offerOptions: next });
          }}
          doc={documentView}
          onSelection={setDocumentSelection}
          onClose={() => setExportOpen(false)}
        />
      )}
      {opportunityOpen && <OpportunityPanel onClose={() => setOpportunityOpen(false)} />}
      {templateOpen && (
        <TemplatePanel
          onClose={() => setTemplateOpen(false)}
          onDrill={() => setDrillOpen(true)}
          onBattleCard={() => void runLocalBattleCard()}
        />
      )}
      {actionOpen && <ActionPanel onClose={() => setActionOpen(false)} />}
      {projectsOpen && <ProjectsPanel onClose={() => setProjectsOpen(false)} />}
      {libraryOpen && <ScenarioLibrary onClose={() => setLibraryOpen(false)} />}
      {importOpen && <ImportReview onClose={() => setImportOpen(false)} />}
      {trialOpen && <FieldTrialPanel onClose={() => setTrialOpen(false)} />}
      {protocolOpen && <FieldProtocolPanel onClose={() => setProtocolOpen(false)} />}
      {outcomesOpen && <OutcomeSearchPanel onClose={() => setOutcomesOpen(false)} />}
      {reviewOpen && <ReviewDrawer onClose={() => setReviewOpen(false)} />}
      {fieldRecordsOpen && <FieldRecordsPanel onClose={() => setFieldRecordsOpen(false)} />}

      {printArtifact ? (
        <PrintSheet artifact={printArtifact} />
      ) : (
        <article className="print-sheet" id="print-sheet-neutral" aria-label="Print not prepared">
          <header>
            <p className="print-kicker">AXIOM · print withheld</p>
            <h1>Nothing is ready to print</h1>
            <p className="print-meta">The workspace itself is never printed.</p>
          </header>
          <section>
            <h2>What to do</h2>
            <p>
              Open Export and choose “Print document”. The sharing state is checked first, and only
              that prepared copy prints.
            </p>
          </section>
        </article>
      )}
    </>
  );
}

function VolumeControl({
  value,
  onChange,
  onCommit,
  unitLabel,
}: {
  value: number;
  onChange: (value: number) => void;
  /** Announced after the precise field commits, not on every keystroke. */
  onCommit?: () => void;
  unitLabel: string;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    if (draft.trim() === "") {
      setDraft(String(value));
      return;
    }
    const parsed = Number(draft);
    if (!Number.isFinite(parsed)) {
      setDraft(String(value));
      return;
    }
    const next = Math.max(0, Math.min(10_000, Math.round(parsed)));
    onChange(next);
    setDraft(String(next));
    onCommit?.();
  };
  return (
    <div className="volume-control">
      <label className="mini-field volume-control__number" htmlFor="orders-input">
        <span>{unitLabel} / week</span>
        <input
          id="orders-input"
          type="number"
          min={0}
          max={10_000}
          step={1}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commit();
            }
          }}
        />
      </label>
      <div className="volume-control__presets" role="group" aria-label="Quick volume">
        {[0, 6, 8, 10].map((preset) => (
          <button
            key={preset}
            type="button"
            className="quiet small"
            aria-pressed={value === preset}
            onClick={() => onChange(preset)}
          >
            {preset}
          </button>
        ))}
      </div>
    </div>
  );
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
  onChange,
}: {
  id: string;
  label: string;
  value: number | null | undefined;
  scale: number;
  suffix?: string;
  step?: number;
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
            if (Math.abs(scaled - Math.round(scaled)) > 1e-6) {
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
        </span>
      )}
    </label>
  );
}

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

function Inspector({
  node,
  nodes,
  edges,
  requestedUnits,
  onOpenDrill,
  onOpenSources,
  onTrace,
  onOpenClaimSource,
}: {
  node: BoardNode;
  nodes: BoardNode[];
  edges: BoardEdge[];
  requestedUnits: number;
  onOpenDrill: () => void;
  onOpenSources: () => void;
  onTrace: () => void;
  onOpenClaimSource: (focus: { id: string; start: number; end: number }) => void;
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
  const focusMode = useBlueprint((state) => state.focusMode);
  const toggleFocus = useBlueprint((state) => state.toggleFocus);
  const drills = useBlueprint((state) => state.drills);
  const [tab, setTab] = useState<"how" | "inputs" | "evidence" | "practice">("inputs");
  // M4.1: a mechanism is previewed against this route before anything changes.
  const [mechanism, setMechanism] = useState<MechanismPreview | null>(null);
  const [mechanismStatus, setMechanismStatus] = useState<string | null>(null);
  const [designs, setDesigns] = useState<DesignSet | null>(null);
  const [stress, setStress] = useState<StressReport | null>(null);
  const [stressError, setStressError] = useState<string | null>(null);
  const [loop, setLoop] = useState<LoopState | null>(null);
  const applyMechanism = useBlueprint((state) => state.applyMechanism);
  const branchName = useBlueprint((state) => state.branchName);
  const rev = useBlueprint((state) => state.rev);
  // One request builder for Run and Resume, so a new candidate is one edit.
  const loopRequest = () => ({
    baselineId: branchName + " · rev " + rev,
    nodes,
    edges,
    requestedUnits,
    candidates: [
      { kind: "preset" as const, presetId: "prefill_inputs" },
      { kind: "preset" as const, presetId: "assist_review" },
    ],
    budget: { maxReplays: 2, maxMinutes: 5 },
  });
  const linkedEvidence = edges
    .filter((edge) => edge.relation === "attaches_evidence" && edge.target === node.id)
    .map((edge) => nodes.find((candidate) => candidate.id === edge.source))
    .filter((candidate): candidate is BoardNode => Boolean(candidate));
  const projection = projectGraph(nodes, edges, requestedUnits);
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
        {/* Handbook section 3: the selected object gets a "Trace one case" view. */}
        <button id="trace-selected" type="button" className="button button--quiet" onClick={onTrace}>
          Trace one case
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
            id="field-split-standard"
            label="Standard cases"
            value={data.standardCases ?? null}
            scale={1}
            step={1}
            onChange={(value) => update(node.id, { standardCases: value })}
          />
          <NumberField
            id="field-split-exception"
            label="Exception cases"
            value={data.exceptionCases ?? null}
            scale={1}
            step={1}
            onChange={(value) => update(node.id, { exceptionCases: value })}
          />
          <p className="hint">
            Every case takes exactly one arm. The two counts must add up to the demand&apos;s
            requested units; a step on both arms is outside this version&apos;s contract.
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
              A preset binds to this route's own minutes, pools and owners. Preview it before
              applying; undo is one command.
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
              <div id="mechanism-preview">
                <p>
                  <strong>{mechanism.title}</strong> · {mechanism.operator}
                </p>
                <p>{mechanism.thesis}</p>
                <ul>
                  {mechanism.diff.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
                <p className="small">
                  Burden: {mechanism.addedBurden} ({mechanism.burdenOwner || "unassigned"})
                </p>
                <p className="small">
                  Protected gate: {mechanism.protectedGate ?? "none"} · Source:{" "}
                  {mechanism.sources.join(", ") || "none"}
                </p>
                <p className="small">Stop if: {mechanism.stopCondition}</p>
                <p className="small">Rollback: {mechanism.rollback}</p>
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
                    disabled={!mechanism.applicability.ok || mechanism.alreadyApplied}
                    onClick={() => {
                      const result = applyMechanism(mechanism.presetId);
                      setMechanismStatus(result.status);
                      const state = useBlueprint.getState();
                      setMechanism(previewMechanism(state.nodes, state.edges, mechanism.presetId));
                    }}
                  >
                    Apply
                  </button>
                  <button
                    id="fork-mechanism"
                    type="button"
                    className="button button--quiet"
                    onClick={() => {
                      const result = applyMechanism(mechanism.presetId, { fork: true });
                      setMechanismStatus(result.status);
                      const state = useBlueprint.getState();
                      setMechanism(
                        previewMechanism(state.nodes, state.edges, mechanism.presetId, {
                          fork: true,
                        }),
                      );
                    }}
                  >
                    Fork instead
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
              beneficiary and the party absorbing the work. An ownership change needs evidence.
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
                    {designs.designs.map((design) => (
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
                                  : formatMoney(design.result.contributionCents, currency))
                              : "not computed"}
                        </td>
                        <td className="small">
                          Claimant: {design.claimant}; beneficiary: {design.beneficiary};
                          burden: {design.burdenParty}
                        </td>
                      </tr>
                    ))}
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
                        onClick={() => {
                          if (design.preview) applyMechanism(design.preview.presetId);
                        }}
                      >
                        Apply {design.title}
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
          <section id="loop">
            <p className="inspector__detail">Failure-seeking loop</p>
            <p className="hint">
              Propose, validate, replay, challenge and decide — on this frozen baseline. A design
              whose release is unknown stays unresolved; the loop can end with no acceptable
              redesign.
            </p>
            <div className="row">
              <button
                id="run-loop"
                type="button"
                className="button button--quiet"
                onClick={() => setLoop(runLoop(loopRequest()))}
              >
                Run the loop
              </button>
              {loop?.status === "paused" && (
                <button
                  id="resume-loop"
                  type="button"
                  className="button"
                  onClick={() =>
                    setLoop(
                      advanceLoop(resumeLoop(loop, { maxReplays: 4, maxMinutes: 10 }), loopRequest()),
                    )
                  }
                >
                  Resume with a larger budget
                </button>
              )}
            </div>
            {loop && (
              <div id="loop-report">
                <p id="loop-status" data-status={loop.status}>
                  {loop.status}: {loop.stoppingReason ?? "running"} · {loop.replays} replay(s),{" "}
                  {loop.spentMinutes} minute(s)
                </p>
                <ul>
                  {loop.proposals.map((proposal) => (
                    <li key={proposal.proposalId} id={"loop-" + proposal.proposalId} data-status={proposal.status}>
                      <strong>{proposal.title}</strong> — {proposal.status}: {proposal.reason}
                      {proposal.newCosts.length > 0 ? " New cost: " + proposal.newCosts.join("; ") : ""}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
          {hasDecisionCard(nodes) && (
            <section id="stress">
              <p className="inspector__detail">Stress the routed week</p>
              <p className="hint">
                Bad data, a shifted mix, an absent reviewer, a delayed gate, a refused budget and an
                incumbent response, plus two controls — against this frozen baseline.
              </p>
              <button
                id="run-stress"
                type="button"
                className="button button--quiet"
                onClick={() => {
                  const compiled = projectRouted(nodes, edges);
                  if (!compiled.spec) {
                    setStress(null);
                    setStressError(
                      "This board has no routed week to stress; add the split and both arms first.",
                    );
                    return;
                  }
                  setStressError(null);
                  setStress(
                    runStressSuite({
                      baselineId: branchName + " · rev " + rev,
                      spec: compiled.spec,
                    }),
                  );
                }}
              >
                Run the stress suite
              </button>
              {stressError && (
                <p id="stress-error" role="alert" className="error-text">
                  {stressError}
                </p>
              )}
              {stress && (
                <div id="stress-report">
                  <p id="stress-statement">{stress.statement}</p>
                  <ul>
                    {stress.outcomes.map((outcome) => (
                      <li
                        key={outcome.patchId}
                        id={`stress-${outcome.patchId}`}
                        data-status={outcome.status}
                      >
                        <strong>{outcome.title}</strong> — {outcome.status}: {outcome.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          )}
        </>
      )}

      {data.family === "evidence" && (
        <>
          <p className="inspector__detail">“{data.quote ?? "No quote"}”</p>
          <p className="inspector__detail">Source: {data.sourceTitle ?? "unknown"}</p>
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
        </>
      )}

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

function ScoreBar({
  projection,
  route,
  requestedUnits,
  unitLabel,
  masked,
  promisedDays,
  buyerMaxDays,
  hasFixedCosts,
  driver,
}: {
  projection: Projection;
  route: Route;
  requestedUnits: number;
  unitLabel: string;
  masked: boolean;
  promisedDays: number | null;
  buyerMaxDays: number | null;
  hasFixedCosts: boolean;
  driver: string;
}) {
  const result = projection.result;
  if (!result) {
    const needsWire = projection.diagnostics.some((diagnostic) => diagnostic.code === "topology");
    return (
      <section className="scorebar scorebar--error" id="score-error" aria-label="Weekly result">
        <strong>No result yet.</strong>{" "}
        {projection.diagnostics.map((diagnostic) => diagnostic.message).join(" ")}
        {needsWire && (
          <span id="route-hint">
            {" "}
            Connect volume in: the route needs one unbroken demand → process → economics wire.
          </span>
        )}
      </section>
    );
  }

  const pool = result.requested.pools[0];
  const usedOf = (candidate: { usedTicks?: string | null; minimumTicks?: string | null }) =>
    Number(candidate.usedTicks ?? candidate.minimumTicks ?? "0") / 10_000;
  const stateOfPool = (candidate: {
    state: string;
    usedTicks?: string | null;
    minimumTicks?: string | null;
    availableSeconds: number | null;
  }) => {
    const used = usedOf(candidate);
    const available = candidate.availableSeconds ?? 0;
    if (candidate.availableSeconds === null) return "unknown";
    if (available === 0 && used === 0) return "Idle";
    if (available === 0 && used > 0) return "No capacity";
    return candidate.state;
  };
  const blockedPools = result.requested.pools.filter((candidate) => candidate.state === "blocked");
  const nearest = [...result.requested.pools]
    .filter((candidate) => (candidate.availableSeconds ?? 0) > 0)
    .sort((left, right) => {
      const leftRatio = usedOf(left) / (left.availableSeconds ?? 1);
      const rightRatio = usedOf(right) / (right.availableSeconds ?? 1);
      return rightRatio - leftRatio;
    })[0];
  const binding = blockedPools.length
    ? blockedPools.map((candidate) => candidate.id).join(" + ")
    : nearest
      ? `${nearest.id} (nearest, ${Math.round((usedOf(nearest) / (nearest.availableSeconds ?? 1)) * 100)}% used)`
      : "none";
  const contributors = (projection.scenario?.steps ?? [])
    .map((step) => {
      const batches = Math.ceil(requestedUnits / Math.max(1, step.batchSize ?? 1));
      const seconds =
        batches * (step.setupSeconds ?? 0) + requestedUnits * (step.activeSeconds ?? 0);
      return { resourceId: step.resourceId, minutes: Math.round(seconds / 60) };
    })
    .sort((left, right) => right.minutes - left.minutes)
    .slice(0, 4)
    .map((entry) => `${entry.resourceId} ${entry.minutes} min`)
    .join(", ");
  const availableMinutes =
    typeof pool?.availableSeconds === "number"
      ? formatMinutes(pool.availableSeconds * 10_000)
      : "unknown";
  const usedMinutes = formatMinutes(pool?.usedTicks);
  const feasible = result.feasible;
  const gateFailed = result.requested.failedGates.includes("delivery_window");
  const explanation = gateFailed
    ? `The ${promisedDays ?? "?"}-day promise misses the buyer's ${buyerMaxDays ?? "?"}-day deadline; the engine serves 0.`
    : result.requested.status === "blocked"
      ? `At ${requestedUnits} ${unitLabel} this route asks for ${usedMinutes} minutes against ${availableMinutes}; the engine serves ${feasible?.units ?? 0}.`
      : result.requested.status === "unknown"
        ? "A gate or time input is unknown; no feasible quantity is guessed."
        : `The requested load fits in ${availableMinutes} minutes.`;

  return (
    <section className="scorebar" aria-label="Weekly result">
      <div className="scorebar__cell">
        <span className="scorebar__label">Requested</span>
        <strong id="requested-load">
          {masked ? "•••" : `${requestedUnits} ${unitLabel} · ${usedMinutes} of ${availableMinutes} min`}
        </strong>
        <span id="requested-state" className={`badge badge--${result.requested.status}`}>
          {masked ? "hidden" : statusLabel(result.requested.status)}
        </span>
      </div>
      <div className="scorebar__cell">
        <span className="scorebar__label">
          {hasFixedCosts
            ? "Modeled operating profit / week"
            : unitLabel === "orders"
              ? "Modeled shop contribution / week"
              : "Modeled contribution / week"}
        </span>
        <strong id="feasible-units">
          {masked ? "•••" : feasible ? `${feasible.units} served` : "unknown"}
        </strong>
        <span id="contribution">
          {masked ? "•••" : formatMoney(feasible?.profitCents ?? null, result.currency)}
        </span>
      </div>
      <div className="scorebar__cell scorebar__cell--note">
        <span className="scorebar__label">{route === "pooled" ? "Pooled route" : "Individual route"}</span>
        <span id="result-note">{masked ? "Predict before revealing the result." : explanation}</span>
        <span id="bottleneck" className="small">
          Binding: {masked ? "hidden" : binding}
        </span>
        <span id="decision-driver" className="small muted">
          {masked ? "hidden" : driver}
        </span>
      </div>
      <table className="pool-table" id="pool-table" aria-label="Resource pools">
        <thead>
          <tr>
            <th scope="col">Pool</th>
            <th scope="col">State</th>
            <th scope="col">Used / available</th>
          </tr>
        </thead>
        <tbody>
          {result.requested.pools.map((candidate) => (
            <tr key={candidate.id} data-pool={candidate.id}>
              <td>{candidate.id}</td>
              <td>{masked ? "hidden" : stateOfPool(candidate)}</td>
              <td>
                {masked
                  ? "•••"
                  : `${formatMinutes(candidate.usedTicks ?? candidate.minimumTicks)} / ${
                      candidate.availableSeconds === null
                        ? "unknown"
                        : formatMinutes(candidate.availableSeconds * 10_000)
                    } min`}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p id="pool-contributors" className="small muted">
        Contributors: {masked ? "hidden" : contributors || "no requested load"}
      </p>
      {projection.diagnostics.length > 0 && (
        <ul className="scorebar__diagnostics">
          {projection.diagnostics.map((diagnostic) => (
            <li key={`${diagnostic.code}-${diagnostic.message}`}>{diagnostic.message}</li>
          ))}
        </ul>
      )}
    </section>
  );
}


function SheetSections({ doc }: { doc: DocumentView }) {
  return (
    <>
      {doc.sections.map((section) => (
        <section key={section.heading}>
          <h2>{section.heading}</h2>
          <p>{section.body}</p>
        </section>
      ))}
    </>
  );
}

/** The interview card owns its fixed layout; the pilot proposal its own. */
function InterviewSheet({ doc }: { doc: DocumentView }) {
  // The disposition memo shares this one-page layout; only its kicker differs.
  const kicker =
    doc.kind === "disposition" ? "disposition memo" : doc.kind === "pilot" ? "pilot proposal" : "interview card";
  return (
    <article
      className="print-sheet print-sheet--interview"
      id="print-sheet"
      aria-label={`Printable ${kicker}`}
    >
      <header>
        <p className="print-kicker">AXIOM · {kicker}</p>
        <h1>{doc.title}</h1>
        <p className="print-meta">{doc.subtitle}</p>
      </header>
      <SheetSections doc={doc} />
    </article>
  );
}

function PilotSheet({ doc }: { doc: DocumentView }) {
  return (
    <article
      className="print-sheet print-sheet--pilot"
      id="print-sheet"
      aria-label="Printable pilot proposal"
    >
      <header>
        <p className="print-kicker">AXIOM · pilot proposal</p>
        <h1>{doc.title}</h1>
        <p className="print-meta">{doc.subtitle}</p>
      </header>
      <SheetSections doc={doc} />
    </article>
  );
}

function PrintSheet({ artifact }: { artifact: PreparedArtifact }) {
  const doc = artifact.view;
  return (
    <>
      {doc.kind === "pilot" ? <PilotSheet doc={doc} /> : <InterviewSheet doc={doc} />}
      <p
        className="print-stamp"
        id="print-stamp"
        data-generation={artifact.generationId}
        data-envelope={artifact.envelopeId}
        data-expires={new Date(artifact.expiresAt).toISOString()}
      >
        Sharing check {artifact.generationId} · branch revision {artifact.branchRevision} · valid until{" "}
        {new Date(artifact.expiresAt).toISOString().slice(0, 16).replace("T", " ")} UTC
      </p>
    </>
  );
}

