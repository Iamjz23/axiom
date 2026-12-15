import {studioCue, type CueAction} from "../domain/studioCue";
import {useStudioActivation} from "../panels/studioActivation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { LiveContext, useLiveBoard, type CanvasTools } from "../canvas/liveBoard";
import { APEvidence, APPracticeRail, APReading, usePracticeSession } from "../panels/APPractice";
import { BikePractice } from "../panels/BikePractice";
import { useProbe } from "../panels/Probe";
import { capacitySummary } from "../domain/traceTour";
import { useSynthesis } from "../panels/Synthesis";
import { ClaimCheck } from "../panels/ClaimCheck";
import { useLiability } from "../panels/Liability";
import { DiagnosticLedger, useDiagnosis, type LedgerView } from "../panels/DiagnosticLedger";
import { primaryPool } from "../domain/telemetry";
import { useTraceTour } from "../panels/TraceTour";
import { SaveRecovery } from "../shell/SaveRecovery";
import { WhatIfBar } from "../shell/WhatIfBar";
import { Board } from "../canvas/Board";
import { PlanWorkspace } from "./PlanWorkspace";
import { planSettings } from "../domain/planUpgrade";
import { BlueprintInjector, Icon, StudioDialog, StudioHeader, useStudioMode } from "../shell/StudioChrome";
import { StudioQuickBar } from "../shell/StudioQuickBar";
import { AdaptiveHud } from "../panels/AdaptiveHud";
import "../styles/studio.css";
import { useCaseDraft } from "../state/useCaseDraft";
import { useCaseReview } from "../state/useCaseReview";
import { ReviewPanel, FrameSummary } from "../panels/ReviewPanel";
import { PrivateCase, CaseGuardDialog } from "../panels/PrivateCase";
import { edgeLabels } from "../domain/connections";
import { heldDocument, localSelection, type DocumentKind, type DocumentView } from "../domain/documents";
import { fetchOutwardEnvelope, PrintRefused, releasePrintArtifact } from "../api/envelope";
import { checkPrepared, composeOutward, envelopeHeldDuringRefresh, envelopeRefreshDelay, type OutwardEnvelope, type PreparedArtifact } from "../domain/outwardEnvelope";
import { NO_BASELINE, readComparedBaseline, type ComparedBaseline } from "../api/comparedBaseline";
import { branchCurrency, formatMinutes, formatMoney, pluralUnit, statusLabel, unitNoun } from "../domain/format";
import { RoutedStatus } from "../panels/RoutedStatus";
import { predictionChoices, predictionVerdict } from "../domain/predict";
import { decisionDriver } from "../domain/project";
import { graphDiff } from "../domain/diff";
import type { SeedKind } from "../domain/seeds";
import type { BoardEdge, BoardNode, ContextLabel, Relation } from "../domain/types";
import { FieldLogDrawer } from "../panels/FieldLogDrawer";
import { SourcesDrawer } from "../panels/SourcesDrawer";
import { ComparePanel } from "../panels/ComparePanel";
import { CounterfactualPanel } from "../panels/CounterfactualPanel";
import { DrillPanel } from "../panels/DrillPanel";
import { TracePanel } from "../panels/TracePanel";
import { ReturnVisitPanel } from "../panels/ReturnVisitPanel";
import { ReturnScreen } from "../panels/ReturnScreen";
import { IntentPanel } from "../panels/IntentPanel";
import { RegisterPanel } from "../panels/RegisterPanel";
import { ExportPanel } from "../panels/ExportPanel";
import { OpportunityPanel } from "../panels/OpportunityPanel";
import { ProjectsPanel } from "../panels/ProjectsPanel";
import { FieldTrialPanel } from "../panels/FieldTrialPanel";
import { AssessorDecision } from "../panels/AssessorDecision";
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
import type { StudioTarget } from "../domain/studioTarget";
import { BuyerImpact } from "../panels/BuyerImpact";
import { FrictionPanel } from "../panels/FrictionPanel";
import { SkillsPanel } from "../panels/SkillsPanel";
import { isPracticeOriginal, useBlueprint } from "../state/blueprint";
import { NodeInspector } from "../inspector/NodeInspector";
import { EdgeInspector } from "../inspector/EdgeInspector";
import { describeEdge } from "../domain/edgeDetail";
import { buildOutlineModel, type OutlineRow } from "../domain/outline";
import { ScoreBar } from "../panels/ResultStrip";
import { stripModel } from "../domain/resultStrip";
import { useDerived } from "../state/derived";
import { useWorkspace } from "../state/workspace";
import { MoneyLayer } from "../panels/MoneyLayer";
import { PanelHost } from "../shell/PanelHost";
import { caseTrailOf, comparable, denominatorSentence } from "../domain/caseTrail";
import { intentSummary, returnDelta, returnSummary } from "../domain/intent";
import { packById } from "../domain/packs";

type Health = { ok: boolean; version: string; mode: string; provider?: string };

const RELATION_LABEL: Record<Relation, string> = {
  flows_to: "volume flows to",
  uses_resource: "takes minutes from",
  attaches_evidence: "evidence attaches to",
  targets: "action targets",
  context: "context annotation",
};

/** One step's volume wires, or the fact that it has none (W4c). */
function volumeLine(row: OutlineRow, direction: "in" | "out"): string {
  const wires = (direction === "in" ? row.incoming : row.outgoing).filter(
    (summary) => summary.kind === "volume",
  );
  if (wires.length === 0) return `no volume ${direction}`;
  return wires.map((summary) => summary.text).join("; ");
}

/** What the outline's action bar can do from one row, and what it cannot (W4c). */
type OutlineTargets = {
  up: string | null;
  down: string | null;
  source: string | null;
  ret: string | null;
};

type OutlineMove = {
  id: string;
  key: keyof OutlineTargets;
  label: string;
  verb: string;
  target: string | null;
  /** Why the move is unavailable, when its neighbour does not exist. */
  reason: string;
};

const SAVE_LABEL: Record<string, string> = {
  idle: "Draft",
  saving: "Saving…",
  saved: "Saved",
  unsaved: "Unsaved",
  conflict: "Conflict",
  error: "Save failed",
};

/** Choose the engine at the shell boundary, including hydration and branch
 * switches. No legacy calculations, sharing or provider effects mount on v3. */
const shortQuery="(max-width: 530px), (max-height: 510px)";
const shortSnapshot=()=>matchMedia(shortQuery).matches;
const watchShort=(change:()=>void)=>{
  const media=matchMedia(shortQuery);
  media.addEventListener("change",change);
  return ()=>media.removeEventListener("change",change);
};

export function BlueprintScreen() {
  const hydrate = useBlueprint(s => s.hydrate);
  const branch = useBlueprint(s => s.branchId);
  const version = useBlueprint(s => s.graphVersion);
  const [preview, setPreview] = useState<{ branch: string; example: boolean } | null>(null);
  const [bike,openBike] = useState<string|null>(null);
  const restoreBike = useRef(false);
  const eligible = useBlueprint(s=>isPracticeOriginal(s) && s.studioMeta?.practice === "ap-practice/1" &&
    s.rev===0 && !s.whatIf && !s.pendingSource && !s.deletingBranchId && s.saveState==="saved" &&
    !s.saveUnconfirmed ? s.blueprintId : null);
  useEffect(()=>{ if (bike && bike !== eligible) openBike(null); },[bike,eligible]);
  useEffect(() => { void hydrate(); }, [hydrate]);
  useEffect(() => {
    if (preview && (version >= 3 || branch !== preview.branch)) setPreview(null);
  }, [preview, version, branch]);
  if (version >= 3 || preview?.branch === branch) {
    return <PlanWorkspace key={branch} training={version === 2 && !!preview?.example}
      onCancel={() => setPreview(null)} />;
  }
  if (bike && bike===eligible && branch) return <BikePractice project={bike} branch={branch}
    onBack={()=>{restoreBike.current=true;openBike(null);}}/>;
  return <SimpleWorkspace onBike={eligible ? ()=>openBike(eligible) : undefined} restoreBike={restoreBike} onPlan={example => {
    const state = useBlueprint.getState();
    if (state.graphVersion === 2 && state.branchId && state.saveState === "saved" &&
        !state.pendingSource && !state.whatIf && !state.deletingBranchId && !state.studioMeta?.practice) {
      setPreview({ branch: state.branchId, example });
    }
  }} />;
}

function SimpleWorkspace({ onPlan, onBike, restoreBike }: {
  onPlan: (example: boolean) => void; onBike?: ()=>void; restoreBike: {current:boolean};
}) {
  const { proof, modeToggle } = useStudioMode();
  const [injector, setInjector] = useState(false);
  const [caseBoard, setCaseBoard] = useState<string | null>(null);
  const isRootBranch = useBlueprint(state => !state.parentId);
  const [studioTarget, setStudioTarget] = useState<StudioTarget | null>(null);
  const targeting = useWorkspace((state) => state.panel?.type === "ai" && state.panel.invokerId === "studio-target");
  useEffect(() => { if (!targeting) setStudioTarget(null); }, [targeting]);
  const [injecting, setInjecting] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [ledger, setLedger] = useState<LedgerView | null>(null);
  const reviewInProgress = useRef(false);
  const panelOpen = useWorkspace((state) => !!state.panel);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [csvFile, setCsvFile] = useState<{file:File;destination:{project:string;branch:string;rev:number}} | null>(null);
  const studioMeta = useBlueprint((s) => s.studioMeta);
  const practiceSession = usePracticeSession();
  const rehearsal = studioMeta?.practice === "ap-practice/1";
  const practiceOriginal = useBlueprint(isPracticeOriginal);
  const groundTruth = useBlueprint((s) => s.groundTruthBranchId);
  const whatIf = useBlueprint((s) => s.whatIf);
  const deleting = useBlueprint((s) => !!s.deletingBranchId);
  const [autoTourFor, setAutoTourFor] = useState<string | null>(null);
  const clearTourRequest = useCallback(() => setAutoTourFor(null), []);
  const previewing = !!whatIf;
  const importing = useWorkspace((s) => s.panel?.type === "import");
  useLayoutEffect(() => {
    function clear() {setCsvFile(null);}
    function visibility() {if (document.hidden) clear();}
    if (!importing || document.hidden) clear();
    window.addEventListener("pagehide",clear);
    document.addEventListener("visibilitychange",visibility);
    return () => {
      window.removeEventListener("pagehide",clear);
      document.removeEventListener("visibilitychange",visibility);
    };
  },[importing]);
  const title = useBlueprint((state) => state.title);
  const packRef = useBlueprint((state) => state.pack);
  const route = useBlueprint((state) => state.route);
  const requestedUnits = useBlueprint((state) => state.requestedUnits);
  const nodes = useBlueprint((state) => state.nodes);
  const edges = useBlueprint((state) => state.edges);
  const selectedId = useBlueprint((state) => state.selectedId);
  const predictOpen = useBlueprint((state) => state.predictOpen);
  const prediction = useBlueprint((state) => state.prediction);
  // Declared here, not beside the strip, so the live-region effect below can
  // withhold the number it would otherwise announce while Predict is masked.
  const masked = practiceSession.hold || (predictOpen && prediction === null);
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
  const intent = useBlueprint((state) => state.intent);
  const latestRun = useBlueprint((state) => state.latestRun);
  const hydrate = useBlueprint((state) => state.hydrate);
  const startSeed = useBlueprint((state) => state.startSeed);
  const addDecision = useBlueprint((state) => state.addDecision);
  const switchBranch = useBlueprint((state) => state.switchBranch);
  const forkCurrent = useBlueprint((state) => state.forkCurrent);
  const saveUnconfirmed = useBlueprint((state) => state.saveUnconfirmed);
  const parked = !!branchId && (saveState === "error" || saveState === "conflict" || saveUnconfirmed);
  const holdNavigation = parked || saveState === "saving";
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
  const [assessmentLearner, setAssessmentLearner] = useState("");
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
        // D-46: naming the learner lets the server refuse a self-review.
        learner: assessmentLearner.trim() || null,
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
  const [sourceHandle, setSourceHandle] = useState("");
  const [forkName, setForkName] = useState("");
  const [sourceFocus, setSourceFocus] = useState<{ id: string; start: number; end: number } | null>(null);
  // UX-04: the connection a source was opened from, so the reader can come back.
  const [sourceReturnEdge, setSourceReturnEdge] = useState<{ id: string; label: string } | null>(null);
  // R1-3: the export drawer's preview is rendered from the same authorization
  // envelope the download and the print are composed from, never from the
  // client's own copy of the sharing state (which cannot see the dependency graph).
  // `null` is the held state: not yet read, or the read failed.
  const [previewEnvelope, setPreviewEnvelope] = useState<OutwardEnvelope | null>(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [exportChoice, setExportChoice] = useState<{ id: string | null; kind: DocumentKind } | null>(null);
  const declared = intent?.day_end_artifact || packRef?.artifact || "";
  const declaredKind: DocumentKind = /disposition memo/i.test(declared) ? "disposition"
    : /pilot proposal/i.test(declared) ? "pilot"
    : /vertical product|product brief/i.test(declared) ? "product" : "interview";
  const docKind = exportChoice && exportChoice.id === blueprintId ? exportChoice.kind : declaredKind;
  const setDocKind = (kind: DocumentKind) => setExportChoice({ id: blueprintId, kind });
  const [printBusy, setPrintBusy] = useState(false);
  /** The envelope-checked artifact the next print will render (M1.4). */
  const [printArtifact, setPrintArtifact] = useState<PreparedArtifact | null>(null);
  const [documentSelection, setDocumentSelection] = useState<{
    claims: string[];
    questions: string[];
  } | null>(null);
  const [newKind, setNewKind] = useState<SeedKind>("shelf");
  const [newWord, setNewWord] = useState("");

  // One active panel (state/workspace.ts); opening a second replaces the first.
  const openPanel = useWorkspace((state) => state.openPanel);
  const closePanel = useWorkspace((state) => state.closePanel);
  const selectedEdgeId = useWorkspace((state) => state.selectedEdgeId);
  const layer = useWorkspace((state) => state.layer);
  const setLayer = useWorkspace((state) => state.setLayer);
  const focusRequest = useWorkspace((state) => state.focusRequest);
  const pendingAnnouncement = useWorkspace((state) => state.pendingAnnouncement);
  // The sequence is what makes the same sentence twice a new event (W4c).
  const announcementSeq = useWorkspace((state) => state.announcementSeq);
  const exportOpen = useWorkspace((state) => state.panel?.type === "export");
  const sourcesOpen = useWorkspace((state) => state.panel?.type === "sources");
  // Escape or any other close of the drawer ends the way-back offer with it.
  useEffect(() => {
    if (!sourcesOpen) {
      setSourceReturnEdge(null);
    }
  }, [sourcesOpen]);
  // W5c.1/W5c.3: the trial on the canvas. It is UI state only; the branch and its
  // revision are the graph store's.
  const trial = useWorkspace((state) => state.trial);
  const openTrial = useWorkspace((state) => state.openTrial);
  const closeTrial = useWorkspace((state) => state.closeTrial);
  const showRemoved = useWorkspace((state) => state.showRemoved);
  const setShowRemoved = useWorkspace((state) => state.setShowRemoved);
  const [trialBaseline, setTrialBaseline] = useState<{
    id: string;
    name: string;
    nodes: BoardNode[];
    edges: BoardEdge[];
  } | null>(null);
  const [trialBaselineError, setTrialBaselineError] = useState<string | null>(null);
  const [trialReading, setTrialReading] = useState(false);
  const [trialBusy, setTrialBusy] = useState(false);
  const [announcement, setAnnouncement] = useState({ text: "", result: false });
  const [outlineQuery, setOutlineQuery] = useState("");
  const [outlineActiveId, setOutlineActiveId] = useState<string | null>(null);
  // Where an outline move came from, so "Return to step" can reverse a jump.
  const [outlineReturnId, setOutlineReturnId] = useState<string | null>(null);
  const [announcePending, setAnnouncePending] = useState(false);
  // Announcing inside the commit handler would read the volume from the render
  // that is still on screen, so the message is produced after the state settles.
  const announceResult = () => setAnnouncePending(true);
  // The same sentence twice is a React no-op, and a screen reader then hears
  // nothing the second time (delete, undo, redo repeats). Clear first.
  const announce = (text: string, result = false) => {
    setAnnouncement({ text: "", result: false });
    window.setTimeout(() => setAnnouncement({ text, result }), 30);
  };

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
    // Studio's trust pill reads the same read-only snapshot as the drawer.
    // An actual send still fetches and checks its own fresh destination envelope.
    if (practiceSession.hold || parked || (proof && !exportOpen) || !blueprintId || !branchId) {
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
  }, [practiceSession.hold, parked, proof, exportOpen, blueprintId, branchId, rev, sources, logs, privateLogCount, previewTick]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "z") return;
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      event.preventDefault();
      if (reviewInProgress.current) return;
      if (event.shiftKey) redo();
      else undo();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo]);

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (saveState === "unsaved" || saveState === "saving" || parked || pendingSource) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [saveState, parked, pendingSource]);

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

  const graphVersion = useBlueprint(s => s.graphVersion);
  const derived = useDerived(nodes, edges, requestedUnits, graphVersion);
  const { digest, routed, routedRun, routedSummary, projection } = derived;
  const routeProblem = routed?.diagnostics.find((issue) => issue.severity === "error")?.message ??
    "Check the split and its resource connections.";

  // --- W5c.1/W5c.3: the trial ------------------------------------------------
  // Share the unrounded, exact pool decision with the HUD and the cards.
  const bindingPoolId = useMemo((): string | null => {
    const peak = primaryPool({ routed, routedRun, projection });
    if (peak) return peak.id;
    const constraint = nodes.find((node) => node.data.family === "constraint");
    return constraint ? constraint.data.resourceId ?? constraint.id : null;
  }, [routed, routedRun, projection, nodes]);

  // The trial's baseline is read once per baseline branch. A re-read keeps the
  // last baseline on screen until the new one lands, so a slow read never blanks
  // the ghost overlay.
  useEffect(() => {
    if (!trial) {
      setTrialBaseline(null);
      setTrialBaselineError(null);
      setTrialReading(false);
      return;
    }
    let live = true;
    setTrialReading(true);
    setTrialBaselineError(null);
    setTrialBaseline((current) => (current && current.id === trial.baselineId ? current : null));
    void readComparedBaseline(trial.baselineId).then((read) => {
      if (!live) return;
      if (read.side) {
        setTrialBaseline({
          id: trial.baselineId,
          name: read.side.name,
          nodes: read.side.nodes,
          edges: read.side.edges,
        });
      } else {
        setTrialBaselineError(read.unavailable ?? "The baseline branch could not be read.");
      }
      setTrialReading(false);
    });
    return () => {
      live = false;
    };
  }, [trial]);

  // The board arrays change identity on every drag frame; the semantic digest is
  // what says the trial's difference may have moved.
  const trialBoard = useRef({ nodes, edges });
  trialBoard.current = { nodes, edges };
  const trialDiff = useMemo(() => {
    if (!trial || !trialBaseline) return null;
    return graphDiff(
      { nodes: trialBaseline.nodes, edges: trialBaseline.edges },
      trialBoard.current,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [digest, trial, trialBaseline]);

  // A branch switch that is not the trial branch ends the visit; the trial branch
  // stays saved and is a normal entry in the branch selector.
  useEffect(() => {
    if (!trial || !branchId) return;
    if (branchId !== trial.candidateId) {
      closeTrial();
      announce("Trial closed: the branch on screen is not the trial branch.");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [branchId, trial?.candidateId, closeTrial]);

  /**
   * "Try on a branch" from the binding node. On the baseline it forks first, so
   * the baseline is never one side of itself; on a fork it compares against the
   * root baseline. A failed fork leaves nothing behind and says so.
   */
  const startTrial = async () => {
    const state = useBlueprint.getState();
    if (!state.branchId || trialBusy) return;
    setTrialBusy(true);
    try {
      const root = state.branches.find((branch) => branch.parent_id === null) ?? null;
      const baselineId = root?.id ?? state.branchId;
      let candidateId = state.branchId;
      if (candidateId === baselineId) {
        const pool = bindingPoolId ? ` · ${bindingPoolId}` : "";
        const created = await state.forkCurrent(`Try on a branch${pool}`.slice(0, 80));
        if (!created) {
          announce("The trial fork did not save. Nothing was left behind; try again.");
          return;
        }
        candidateId = created;
      }
      openTrial({
        baselineId,
        baselineName:
          state.branches.find((branch) => branch.id === baselineId)?.name ?? "Baseline",
        candidateId,
      });
      announce(
        `Trial opened: ${useBlueprint.getState().branchName} against the baseline. Added, removed and changed cards are labelled; the verdict names the first reversal.`,
      );
    } finally {
      setTrialBusy(false);
    }
  };

  const leaveTrial = () => {
    closeTrial();
    announce("Trial closed. The branch and its revision are unchanged.");
  };

  const backToBaseline = async () => {
    if (!trial) return;
    const target = trial.baselineId;
    await useBlueprint.getState().switchBranch(target);
    if (useBlueprint.getState().branchId === target) {
      closeTrial();
      announce("Back on the baseline. The trial branch stayed saved; the branch selector reopens it.");
    } else {
      announce("The baseline could not be opened; the saved branch did not change.");
    }
  };

  // UX-01: the return delta is what moved since the stored marker; a board with
  // no marker has no return state and never shows a banner.
  const returnState = useMemo(
    () => returnDelta({ intent, branchId, rev, runId: latestRun?.id ?? null }),
    [intent, branchId, rev, latestRun],
  );
  // First visit: an intent exists but no return marker has been written yet, so
  // the only way to start the return history is the panel reachable from here.
  const firstVisit = Boolean(intent) && !intent?.seen_at;
  const showReturnBanner = Boolean(intent) && (firstVisit || returnState.changed);
  useEffect(() => {
    if (!announcePending) return;
    setAnnouncePending(false);
    if (masked) {
      announce("Predict before revealing the result.");
      return;
    }
    if (routed) {
      const reading = routedSummary?.note ?? "Routed result not computed. " + routeProblem;
      announce(`${requestedUnits} requested. ${reading}`, true);
      return;
    }
    announce(
      `${requestedUnits} requested, ${projection.result?.feasible?.units ?? "unknown"} feasible, ${
        projection.result ? statusLabel(projection.result.requested.status) : "not computed"
      }.`,
      true,
    );
  }, [announcePending, requestedUnits, projection, routed, routedSummary, routeProblem, masked]);

  // W4a.6: a removed selection moves focus to its nearest survivor card and
  // announces why. Declared after the result announcement so the survivor
  // message wins when both land in the same commit.
  useEffect(() => {
    const workspace = useWorkspace.getState();
    if (pendingAnnouncement) {
      announce(pendingAnnouncement);
      workspace.setPendingAnnouncement(null);
    }
    if (focusRequest) {
      // Scoped to the React Flow node wrapper: an edge group carries a data-id
      // too, and CSS.escape is the only safe way to put an id in a selector.
      const wrapper = document.querySelector(
        `.react-flow__node[data-id="${CSS.escape(focusRequest.nodeId)}"]`,
      );
      // Card.tsx renders an <article>; [role="article"] does not match an
      // implicit role, so querying the attribute would silently focus the
      // wrapper instead of the named card.
      // The card is already tabIndex 0; only the wrapper fallback needs a
      // programmatic stop. Never overwrite the card's real Tab stop.
      const target = (wrapper?.querySelector("article") ?? wrapper) as HTMLElement | null;
      target?.focus();
      workspace.clearFocusRequest(focusRequest.seq);
    }
  }, [focusRequest, pendingAnnouncement, announcementSeq]);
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
  const connectSource = nodes.find((node) => node.id === sourceId) ?? null;
  const connectArm =
    relation === "flows_to" && connectSource?.data.family === "decision";
  const wireLabels = useMemo(() => edgeLabels(edges, nodes), [edges, nodes]);
  const selectedEdge = useMemo(
    () => (selected ? null : describeEdge(selectedEdgeId, nodes, edges)),
    [selected, selectedEdgeId, nodes, edges],
  );
  const outlineModel = useMemo(() => buildOutlineModel(nodes, edges, projection), [nodes, edges, projection]);
  const outlineRows = useMemo(() => {
    const query = outlineQuery.trim().toLowerCase();
    const rows = outlineModel.rows;
    return query
      ? rows.filter((row) => `${row.label} ${row.family} ${row.id}`.toLowerCase().includes(query))
      : rows;
  }, [outlineModel, outlineQuery]);
  const outlineFocusId =
    outlineRows.find((row) => row.id === outlineActiveId)?.id ??
    outlineRows.find((row) => row.id === selectedId)?.id ??
    outlineRows[0]?.id ??
    null;
  // W4c: the action bar acts on the roving-active row, or the selected one. A
  // move exists only when its neighbour does: the targets below are graph
  // neighbours, never a guess, and "return" is the step a claim is attached to
  // or the row this one was reached from, so a jump is always reversible.
  const outlineRowById = useMemo(
    () => new Map(outlineModel.rows.map((row) => [row.id, row])),
    [outlineModel],
  );
  const outlineActiveRow =
    outlineRows.find((row) => row.id === outlineActiveId) ??
    outlineRows.find((row) => row.id === selectedId) ??
    outlineRows[0] ??
    null;
  const outlineTargets: OutlineTargets = {
    up: outlineActiveRow?.neighbours.upstream[0] ?? null,
    down: outlineActiveRow?.neighbours.downstream[0] ?? null,
    source: outlineActiveRow?.neighbours.sources[0] ?? null,
    ret:
      outlineActiveRow?.neighbours.attachedTo[0] ??
      (outlineReturnId && outlineRowById.has(outlineReturnId) && outlineReturnId !== outlineActiveRow?.id
        ? outlineReturnId
        : null),
  };
  const outlineTitleOf = (id: string | null): string | null =>
    id ? outlineRowById.get(id)?.label ?? id : null;
  const outlineMoves: OutlineMove[] = [
    {
      id: "outline-go-up",
      key: "up",
      label: "Go up",
      verb: "Moved up to",
      target: outlineTargets.up,
      reason: "no volume comes in",
    },
    {
      id: "outline-go-down",
      key: "down",
      label: "Go down",
      verb: "Moved down to",
      target: outlineTargets.down,
      reason: "no volume goes out",
    },
    {
      id: "outline-go-source",
      key: "source",
      label: "Go to source",
      verb: "Opened the claim",
      target: outlineTargets.source,
      reason: "no claim is attached",
    },
    {
      id: "outline-go-return",
      key: "ret",
      label: "Return to step",
      verb: "Returned to",
      target: outlineTargets.ret,
      reason: "no step to return to",
    },
  ];
  const outlineMoveNote = !outlineActiveRow
    ? "No step is showing, so there is nothing to move from."
    : (() => {
        const blocked = outlineMoves.filter((move) => !move.target);
        if (blocked.length === 0) return `${outlineActiveRow.label}: every move is available.`;
        return `${outlineActiveRow.label}: ${blocked
          .map((move) => `${move.label} unavailable — ${move.reason}`)
          .join("; ")}.`;
      })();
  const moveOutlineTo = (key: keyof OutlineTargets) => {
    const move = outlineMoves.find((candidate) => candidate.key === key);
    const targetId = move?.target ?? null;
    if (!move || !targetId) return;
    const label = outlineTitleOf(targetId) ?? targetId;
    setOutlineActiveId(targetId);
    // A return is the end of the journey; every other move remembers where it
    // started, so a jump can be reversed from the row it landed on.
    setOutlineReturnId(key === "ret" ? null : outlineActiveRow?.id ?? null);
    useBlueprint.getState().select(targetId);
    useWorkspace.getState().setPendingAnnouncement(`${move.verb} ${label}.`);
  };
  const outlineHiddenSelection = Boolean(
    outlineQuery.trim() && selectedId && !outlineRows.some((row) => row.id === selectedId),
  );
  // The drawer's preview is composed by the same function the download and the
  // print use, from the returned envelope and nothing else. It is held (no title,
  // no claim, no number) until an envelope for THIS revision has arrived, when the
  // read failed, and when the envelope has expired or belongs to another revision.
  const documentView: DocumentView = (() => {
    if (!exportOpen || !previewEnvelope || reviewInProgress.current) return heldDocument(docKind, previewFailed);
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
        whatIf: previewing,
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
    setSourceHandle("");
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
    if (reviewInProgress.current || state.whatIf || !state.hydrated || !state.blueprintId || !state.branchId) {
      window.alert("Save this case before it leaves the app, then try again.");
      return null;
    }
    let envelope: OutwardEnvelope;
    let baseline: ComparedBaseline = NO_BASELINE;
    try {
      await state.flushSave();
      const settled = useBlueprint.getState();
      if (!settled.blueprintId || !settled.branchId || settled.saveState !== "saved" ||
          settled.blueprintId !== state.blueprintId || settled.branchId !== state.branchId) return null;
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
    if (reviewInProgress.current || latest.saveState !== "saved" ||
        latest.branchId !== state.branchId || latest.blueprintId !== state.blueprintId) return null;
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
        whatIf: !!latest.whatIf,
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
        const current = useBlueprint.getState();
        const stale = checkPrepared(artifact, {
          blueprintId: current.blueprintId,
          branchId: current.branchId,
          revision: current.rev,
          whatIf: !!current.whatIf,
          now: Date.now(),
        });
        if (stale) throw new PrintRefused(`print_${stale.code}`, stale.message);
        if (reviewInProgress.current || current.saveState !== "saved" || printEpoch.current !== epoch) {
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
      openPanel("export");
      return;
    }
    try {
      await initial.flushSave();
      // Re-read after the flush so base_rev is the revision the server has.
      const state = useBlueprint.getState();
      if (!state.blueprintId || !state.branchId || state.saveState !== "saved" ||
          state.blueprintId !== initial.blueprintId || state.branchId !== initial.branchId) return;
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
    const current = useBlueprint.getState();
    if (!reviewInProgress.current && current.saveState === "saved" && current.branchId === initial.branchId) {
      openPanel("export");
    }
  };

  const frozen = practiceOriginal || Boolean(branchId && branchId === groundTruth);
  const editingDisabled = deleting || (!!whatIf && whatIf.status !== "preview") ||
    parked || printBusy;
  useEffect(() => {
    if (!previewing && !parked) return;
    setToolsOpen(false);
    setDetailsOpen(false);
    setInjector(false);
    closePanel();
    closeTrial();
    useWorkspace.getState().clearPendingConnection();
    withdrawPrint();
  }, [previewing, parked, closePanel, closeTrial]);
  const sessionKey = [blueprintId, branchId, rev, previewing].join(":");
  const probe = useProbe({
    derived, nodes, edges, meta: studioMeta, sessionKey, branchId,
    revision: rev, saved: saveState === "saved", whatIf: previewing,
    masked: masked || proof, disabled: editingDisabled || panelOpen || injector || !blueprintId,
  });
  const board = useMemo(() => ({ nodes, edges, derived }), [nodes, edges, derived]);
  const synthesis = useSynthesis({
    board, branchId, revision: rev, saved: saveState === "saved",
    disabled: editingDisabled || panelOpen || injector || previewing || masked || proof || probe.active,
    onOpen: startReview,
  });
  const reviewing = probe.active || synthesis.active;
  const caseSource = !proof && isRootBranch && !masked && !rehearsal &&
    sources.find(s => s.source_type === "case_record" && s.share_scope === "private");
  const readingCase = !!caseSource && !!branchId && caseBoard !== branchId && !previewing && !reviewing;
  const inspectingCase = useWorkspace(s => s.panel?.type === "sources");
  const localReview = useCaseReview({blueprintId,branchId,revision:rev,
    sourceId:caseSource ? caseSource.id : undefined, sha:caseSource ? caseSource.sha256 : undefined,
    reading:readingCase, selected:selectedId, tools:toolsOpen,
    enabled:!!caseSource && !injector && !panelOpen && !previewing && !reviewing && !parked && saveState==="saved"});
  const currentFrame = localReview.frame;
  // An independently attached quote or changed card has no reviewed clock.
  // Never place unfiltered graph content beside the historical projection.
  const reviewBoardSafe = rev===0 && nodes.length===1 && nodes[0].id==="case-handoff" && !edges.length;
  const caseDraft = useCaseDraft({blueprintId,branchId,revision:rev,source:caseSource || null,
    active:readingCase && !localReview.active && !injector && (!panelOpen || inspectingCase), inspecting:inspectingCase,
    saved:saveState === "saved" && !parked});
  const caseBusy = localReview.status==="busy" || readingCase && (caseDraft.phase === "saving" || caseDraft.phase === "retry" || (caseDraft.phase === "checking" && !!caseDraft.edit));
  reviewInProgress.current = reviewing || practiceSession.hold || parked || readingCase || localReview.active;
  const liability = useLiability({
    board, branchId, revision: rev, saved: saveState === "saved", masked: masked || proof,
    suspended: reviewing || previewing || !blueprintId,
  });
  const display = synthesis.preview ?? probe.preview ?? board;
  const diagnosticMode = !!blueprintId && !proof && !masked && !reviewing && !parked;
  const diagnosis = useDiagnosis(diagnosticMode, { derived, nodes, edges, meta: studioMeta });
  const showLedger = diagnosticMode && ledger && ledger.branchId === branchId && !selected && !selectedEdge;
  useEffect(() => {
    if (!showLedger && ledger) setLedger(null);
  }, [showLedger, ledger]);

  function openLedger(nodeId: string | null, opener: string) {
    if (!diagnosticMode) return;
    useBlueprint.getState().select(null);
    useBlueprint.getState().selectEdge(null);
    setToolsOpen(false);
    setLedger({ nodeId, opener, branchId });
  }
  function dismissLedger() {
    setLedger(null);
    requestAnimationFrame(() => (document.getElementById(ledger?.opener ?? "") ??
      document.getElementById("studio-xray"))?.focus({ preventScroll: true }));
  }

  function startReview() {
    // The preview slot belongs to a single tool. Only an explicit, validated
    // child fork can move a proposal into the real graph.
    if (player.controls) player.close();
    setLedger(null);
    setToolsOpen(false);
    setDetailsOpen(false);
    closeTrial();
    useWorkspace.getState().clearPendingConnection();
    useBlueprint.getState().select(null);
    useBlueprint.getState().selectEdge(null);
    withdrawPrint();
  }

  function openProbe(id: string) {
    if (synthesis.active || !probe.canOpen(id) || panelOpen || printBusy) return;
    if (!probe.active) startReview();
    probe.openAt(id);
  }

  // Stable event adapters avoid invalidating every ReactFlow card during a drag.
  const actions = useRef({ openLedger, openProbe, canProbe: probe.canOpen, synthesize: synthesis.openAt });
  actions.current = { openLedger, openProbe, canProbe: probe.canOpen, synthesize: synthesis.openAt };
  const canSynthesize = !reviewing && !editingDisabled && !previewing && saveState === "saved";
  const activateCue=useStudioActivation();
  const shortStudio=useSyncExternalStore(watchShort,shortSnapshot,()=>false);
  const player = useTraceTour({
    derived, nodes, edges, meta: studioMeta, masked: masked || proof || !!caseSource || localReview.active || parked, sessionKey,
    autoTour: !!autoTourFor && autoTourFor === blueprintId && !previewing,
    onAutoTourConsumed: clearTourRequest, whatIf: previewing,
    followUp: (stepId, poolId) => {
      if (reviewing || editingDisabled || panelOpen || injector || localReview.active || caseSource) return null;
      const step = nodes.find(n => n.id === stepId)?.data;
      const probeCue=studioCue({blocked:false,masked,recovery:false,mode:"trace",stop:"capacity",
        witnessed:true,target:poolId,displaced:false,reversal:false,
        enabled:new Set<CueAction>(probe.canOpen(poolId)?["probe"]:[])});
      if(!probeCue) return null;
      return <>
        {probeCue.target && <button type="button" id="playback-capacity"
          onClick={activateCue(()=>openProbe(poolId))}>Test capacity</button>}
        {canSynthesize && step?.family === "process" && (step.activeSeconds ?? 0) > 1 &&
          <button type="button" id="playback-fix" className="button--quiet" onClick={activateCue(()=>synthesis.openAt(stepId))}>Try a fix</button>}
      </>;
    },
  });
  const focusCheck=()=>{document.getElementById("studio-xray")?.focus({preventScroll:true}); openLedger(null,"studio-xray");};
  const stop=player.featured?.stop;
  const serial=!routed?projection.result?.requested:null;
  const serialShort=serial?.status==="blocked" && !serial.failedGates.length;
  const allowed=new Set<CueAction>();
  if(player.traceReady) { allowed.add("trace"); allowed.add("inspect"); }
  if(diagnosticMode) allowed.add("check-evidence");
  const cueBlocked=!!(parked || printBusy || panelOpen || injector || readingCase || caseSource || localReview.active ||
    proof || player.controls || showLedger || reviewing || previewing || detailsOpen || saveState!=="saved" || pendingSource || deleting);
  const routeCue=studioCue({blocked:cueBlocked,masked,recovery:parked,
    evidence:stop==="capacity_unknown" || serial?.status==="unknown"?"missing":undefined,
    stop:stop==="held"?"hold":stop==="rejected" || !!serial?.failedGates.length?"refusal":
      player.shortfall || serialShort?"capacity":undefined,
    witnessed:!!player.featured || !routed && player.traceReady,
    displaced:false,reversal:false,ordinal:player.featured?.ordinal,target:player.featured?.target,enabled:allowed});
  const healthy=!cueBlocked && !masked && (stop==="completed" || serial?.status==="pass") && !player.shortfall;
  const cue=routeCue ? {
    label:routeCue.action==="check-evidence"?"Check capacity evidence":
      routeCue.message==="hold" || routeCue.message==="refusal" ? (player.traceLabel??"Inspect this stop").replace(/^Trace/,"Inspect"):
      player.traceLabel??"Trace first unit",
    run:activateCue(routeCue.action==="check-evidence"?focusCheck:
      routeCue.ordinal===undefined?player.startTrace:()=>player.startTraceAt(routeCue.ordinal!)),
  }:null;
  const prior=liability.receipt;
  const returnParent=!masked && !cueBlocked && !!prior?.synthesis && !prior.stale &&
      prior.branch_id===branchId && prior.base_rev===rev && prior.parent_id &&
      branches.some(branch=>branch.id===branchId && branch.parent_id===prior.parent_id) &&
      branches.some(branch=>branch.id===prior.parent_id)
    ? prior.parent_id : null;
  const inspectorCue=!shortStudio && !!cue && !!selected && !!player.shortfall &&
    (selected.id===player.shortfall.nodeId || selected.id===player.shortfall.poolNodeId);
  const inspected = showLedger ? ledger.nodeId : null;
  const boardTools = useMemo<CanvasTools>(() => ({
    diagnosis, inspected, reviewing, target: probe.targetId, path: probe.highlight,
    synthesizing: synthesis.active, lane: synthesis.lane, canSynthesize,
    synthesize: (id) => actions.current.synthesize(id),
    discover: (id, opener) => actions.current.openLedger(id, opener),
    probe: (id) => actions.current.openProbe(id),
    canProbe: (id) => !editingDisabled && actions.current.canProbe(id),
  }), [diagnosis, inspected, reviewing, probe.targetId, probe.highlight, editingDisabled,
    synthesis.active, synthesis.lane, canSynthesize]);
  const live = useLiveBoard({
    enabled: !proof && !!blueprintId, ...display, meta: studioMeta, masked, tools: boardTools,
    disabled: editingDisabled || reviewing, trace: player.highlight, modified: whatIf?.modifiedNodeIds,
    envelope: previewEnvelope && previewEnvelope.blueprint_id === blueprintId &&
      previewEnvelope.branch_id === branchId && previewEnvelope.branch_revision === rev
        ? previewEnvelope : null,
  });
  const toggleTrialRemoved = useCallback(() => {
    const ws = useWorkspace.getState();
    if (trial && ws.trial === trial && useBlueprint.getState().branchId === trial.candidateId) {
      setShowRemoved(!ws.showRemoved);
    }
  }, [trial, setShowRemoved]);
  const trialOverlay = useMemo(() => {
    if (!trial || trial.candidateId !== branchId || trialBaseline?.id !== trial.baselineId ||
        !trialDiff || previewing || reviewing || parked) return null;
    return {
      baselineName: trialBaseline.name,
      baseline: { nodes: trialBaseline.nodes, edges: trialBaseline.edges },
      diff: trialDiff,
      generation: digest,
      showRemoved,
      onToggleRemoved: toggleTrialRemoved,
    };
  }, [trial, branchId, trialBaseline, trialDiff, digest, showRemoved, previewing, reviewing, parked, toggleTrialRemoved]);
  const engineState = <>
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
              {synthesis.active ? "Preview" : saveUnconfirmed && saveState === "error" ? "Save unconfirmed" : SAVE_LABEL[saveState]}
            </span>
  </>;
  const planEntry = (example: boolean) => {
    setInjector(false);
    closePanel();
    closeTrial();
    useWorkspace.getState().clearPendingConnection();
    withdrawPrint();
    onPlan(example);
  };
  const injectorBody = <BlueprintInjector
    onPlanExample={() => planEntry(true)}
    onBusy={setInjecting}
    onPractice={() => {
      setInjector(false);
      setAutoTourFor(null);
      setToolsOpen(false);
      setDetailsOpen(false);
      closePanel();
      closeTrial();
      withdrawPrint();
    }}
    onTarget={(target) => {
      setStudioTarget(target);
      setInjector(false);
      openPanel("ai", { invokerId: "studio-target" });
    }}
    onDone={() => {
      setInjector(false);
      const active = useBlueprint.getState();
      if (active.studioMeta && active.blueprintId && !useWorkspace.getState().panel) {
        setAutoTourFor(active.blueprintId);
      }
    }}
    onCsv={(file,destination) => { setCsvFile({file,destination}); openPanel("import", { invokerId: "studio-target" }); }}
    onOpen={(type) => { setInjector(false); openPanel(type, { invokerId: "studio-target" }); }}
  />;
  const showDetails = () => {
    setDetailsOpen(true);
    requestAnimationFrame(() => document.getElementById("close-results")?.focus());
  };
  // Never put a result, live announcement, inspector or print copy behind
  // the exercise. The server must have accepted the learner's second decision.
  if (practiceSession.hold) return <APReading session={practiceSession} />;
  return (
    <>
      <div className={proof ? "app-shell proof-workspace" : "app-shell studio-workspace"} data-guiding={!!cue || !!player.controls || undefined} data-what-if={previewing || undefined} data-probing={probe.active || undefined} data-synthesizing={synthesis.active || undefined} data-hydrated={hydrated ? "true" : "false"}>
        <a className="skip-link" href={readingCase ? "#case-receipt" : "#board"}>
          {readingCase ? "Skip to the case" : "Skip to the board"}
        </a>
        {!proof ? (
          <StudioHeader modeToggle={modeToggle(reviewing || holdNavigation || caseBusy || localReview.active,caseDraft.guard)}
            locked={reviewing || holdNavigation || caseBusy || localReview.active} onLeave={caseDraft.guard}
            sharingPaused={localReview.active || masked || printBusy || panelOpen || injector || readingCase} onNew={() => setInjector(true)}>
            {engineState}
          </StudioHeader>
        ) : (
        <header className="topbar">
          <div className="brand">
            <span className="brand__mark">AXIOM</span>
            <span className="brand__sub">decision notebook</span>
          </div>
          <div className="topbar__title">
            <h1>{title}</h1>
          </div>
          <div className="topbar__actions">
            {blueprintId && modeToggle(holdNavigation)}
            {engineState}
            <fieldset className="proof-save-guard" disabled={holdNavigation} aria-label="Project actions">
            <button id="open-export" type="button" className="button button--quiet" onClick={() => openPanel("export", { invokerId: "open-export" })}>
              Export
            </button>
            <button id="open-sources" type="button" className="button button--quiet" onClick={() => openPanel("sources", { invokerId: "open-sources" })}>
              Sources
            </button>
            <button id="open-fieldlog" disabled={rehearsal} type="button" className="button button--quiet" onClick={() => openPanel("fieldlog", { invokerId: "open-fieldlog" })}>
              Field log
            </button>
            <button id="open-trace" type="button" className="button button--quiet" onClick={() => openPanel("trace", { invokerId: "open-trace" })}>
              Trace
            </button>
            <button id="open-return" type="button" className="button button--quiet" onClick={() => openPanel("return", { invokerId: "open-return" })}>
              Return visit
            </button>
            {blueprintId && (
              <button id="open-intent" type="button" className="button button--quiet" onClick={() => openPanel("intent", { invokerId: "open-intent" })}>
                Intent
              </button>
            )}
            <button id="open-register" type="button" className="button button--quiet" onClick={() => openPanel("register", { invokerId: "open-register" })}>
              Register
            </button>
            <button id="open-drill" type="button" className="button button--quiet" onClick={() => openPanel("drill", { invokerId: "open-drill" })}>
              Drill
            </button>
            <button
              id="open-opportunities"
              type="button"
              className="button button--quiet"
              onClick={() => openPanel("opportunities", { invokerId: "open-opportunities" })}
            >
              Opportunities
            </button>
            <button id="open-actions" type="button" className="button button--quiet" onClick={() => openPanel("templates", { invokerId: "open-actions" })}>
              Templates
            </button>
            <button id="open-ai" type="button" className="button button--quiet" onClick={() => openPanel("ai", { invokerId: "open-ai" })}>
              AI actions
            </button>
            <button id="open-skills" type="button" className="button button--quiet" onClick={() => openPanel("skills", { invokerId: "open-skills" })}>
              Skills
            </button>
            <button id="open-friction" type="button" className="button button--quiet" onClick={() => openPanel("friction", { invokerId: "open-friction" })}>
              Friction
            </button>
            <button id="open-projects" type="button" className="button button--quiet" onClick={() => openPanel("projects", { invokerId: "open-projects" })}>
              Projects
            </button>
            {!rehearsal && <>
            <button id="open-trials" type="button" className="button button--quiet" onClick={() => openPanel("trials", { invokerId: "open-trials" })}>
              Trials
            </button>
            <button
              id="open-protocol"
              type="button"
              className="button button--quiet"
              onClick={() => openPanel("protocol", { invokerId: "open-protocol" })}
            >
              Field protocol
            </button>
            <button id="open-outcomes" type="button" className="button button--quiet" onClick={() => openPanel("outcomes", { invokerId: "open-outcomes" })}>
              Field outcomes
            </button>
            <button id="open-review" type="button" className="button button--quiet" onClick={() => openPanel("review", { invokerId: "open-review" })}>
              Review
            </button>
            <button
              id="open-field-records"
              type="button"
              className="button button--quiet"
              onClick={() => openPanel("field-records", { invokerId: "open-field-records" })}
            >
              Field records
            </button>
            <button id="open-import" type="button" className="button button--quiet" onClick={() => openPanel("import", { invokerId: "open-import" })}>
              Import
            </button>
            </>}
            {blueprintId && (
              <button id="open-library" type="button" className="button button--quiet" onClick={() => openPanel("library", { invokerId: "open-library" })}>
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
            </fieldset>
          </div>
        </header>
        )}

        {showReturnBanner && !previewing && !reviewing && !parked && (
          <div className="save-banner save-banner--return" role="status" id="return-banner">
            <span>
              {firstVisit
                ? "This case has no return marker yet. Open the return screen to record where you are."
                : `Welcome back. ${returnSummary(returnState)}`}
            </span>
            <button
              id="open-return-screen"
              type="button"
              className="button button--quiet"
              onClick={() => openPanel("returnScreen", { invokerId: "open-return-screen" })}
            >
              Open the return screen
            </button>
          </div>
        )}

        {sourceNotice && (
          <div className="save-banner" id="source-notice">
            <span role="status">{sourceNotice}</span>
            {pendingSource && <small>Keep this tab visible. Hiding or reloading clears unsaved text.</small>}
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
            {pendingSource && (
              <details id="pending-source-details">
                <summary>Show the text that is waiting to be saved</summary>
                <label className="mini-field" htmlFor="pending-source-text">
                  <span>
                    Unsaved source “{pendingSource.title}” ({pendingSource.shareScope}); kept only in this tab
                  </span>
                  <textarea id="pending-source-text" readOnly rows={5} value={pendingSource.text} />
                </label>
              </details>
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

        {parked && <SaveRecovery key={branchId} />}
        {!branchId && saveState === "error" && !proof && <div className="studio-warning" role="alert">
          The last project couldn’t be opened. Check your connection or choose a saved project.
          <button type="button" onClick={() => void hydrate()}>Try again</button>
        </div>}

        {proof && blueprintId && packRef && (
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

        {proof && blueprintId && (
          <div className="case-brief case-brief--intent" id="case-intent">
            <span className="chip chip--fixture">Intent</span>
            <p id="intent-summary" className="small">
              {intentSummary(intent)}
            </p>
          </div>
        )}

        {proof && blueprintId && (
          <div className="branchbar">
            <fieldset className="proof-save-guard" disabled={holdNavigation} aria-label="Branch actions">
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
              onClick={() => openPanel("compare", { invokerId: "compare-button" })}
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
            </fieldset>
            <span className="small muted">
              {branchName}
              {branches.find((branch) => branch.id === branchId)?.parent_id
                ? " · child of baseline"
                : " · baseline"}
            </span>
          </div>
        )}

        {previewing && <WhatIfBar locked={reviewing} />}
        {!proof && !readingCase && shortStudio && (player.controls ??
          (cue && <div className="studio-short-guide"><button type="button" id="studio-cue"
            className="button hud-trace" onClick={cue.run}>{cue.label}</button></div>))}
        {blueprintId && !proof && (
          <div className="studio-dock">
            {caseSource && <div role="group" aria-label="Case views" className="case-views">
              <button type="button" id="case-view" aria-pressed={readingCase}
                disabled={reviewing || previewing || holdNavigation} onClick={() => {
                  player.close(); setDetailsOpen(false); setLedger(null); setToolsOpen(false); setCaseBoard(null);
                }}>Case record</button>
              <button type="button" id="case-board" aria-pressed={!readingCase}
                disabled={reviewing || previewing || holdNavigation || caseBusy || (localReview.active && (!currentFrame || !reviewBoardSafe) && readingCase)} onClick={() => caseDraft.guard(() => setCaseBoard(branchId))}>Blueprint</button>
            </div>}
            {caseSource && !readingCase && <span className="case-no-estimate">A handoff is not an active-time estimate.</span>}
            {returnParent && <button type="button" id="studio-return-parent" className="button--quiet"
              onClick={activateCue(()=>caseDraft.guard(()=>{
                const scope=useBlueprint.getState();
                if(scope.blueprintId===blueprintId && scope.branchId===branchId && scope.rev===rev &&
                   scope.parentId===returnParent && scope.saveState==="saved" && !scope.saveUnconfirmed && !scope.whatIf)
                  void switchBranch(returnParent);
              }))}>Return to parent</button>}
            {!readingCase && <div role="group" aria-label="Board tools">
              <button type="button" id="studio-tools" disabled={previewing || reviewing || parked} aria-expanded={toolsOpen} aria-controls={toolsOpen ? "studio-rail" : undefined}
                onClick={() => { setLedger(null); setToolsOpen(!toolsOpen); }}><Icon name="tools" />Tools</button>
              <button type="button" id="undo-edit" disabled={reviewing || editingDisabled || (frozen && !previewing) || !history.length} onClick={() => undo()} aria-label="Undo" title="Undo"><Icon name="undo" /></button>
              <button type="button" id="redo-edit" disabled={reviewing || editingDisabled || (frozen && !previewing) || !future.length} onClick={() => redo()} aria-label="Redo" title="Redo"><Icon name="redo" /></button>
            </div>}
            {!readingCase && <StudioQuickBar key={branchId} frozen={frozen} probing={probe.active} synthesizing={synthesis.active} disabled={editingDisabled || masked || reviewing} onCommit={announceResult} />}
            {readingCase && <span className="case-privacy">Private · No AI or sharing. Hiding or reloading clears drafts.</span>}
            <div role="group" aria-label="Learn and verify">
              {!readingCase && <><button type="button" id="studio-xray" disabled={localReview.active || !diagnosticMode}
                aria-expanded={!!showLedger} aria-controls={showLedger ? "xray-ledger" : undefined}
                onClick={() => showLedger ? dismissLedger() : openLedger(null, "studio-xray")}>
                <Icon name="xray" />X-Ray{diagnosis.count > 0 && <span>{diagnosis.count}</span>}
              </button>
              <button type="button" id="studio-tour" disabled={localReview.active || reviewing || !player.tourReady} onClick={player.startTour}><Icon name="tour" />Tour</button></>}
              <button type="button" id="studio-sources" disabled={previewing || reviewing || parked || caseBusy || localReview.active} onClick={() => openPanel("sources", { invokerId: "studio-sources" })}><Icon name="evidence" />Evidence</button>
            </div>
          </div>
        )}
        <CaseGuardDialog draft={caseDraft} inspecting={inspectingCase}/>
        {readingCase && localReview.active && !panelOpen && !injector && <ReviewPanel review={localReview} boardSafe={reviewBoardSafe}/>}
        {readingCase && !localReview.active && caseSource && branchId && blueprintId && !panelOpen && !injector &&
          <PrivateCase key={JSON.stringify([blueprintId, branchId, rev, caseSource.id, caseSource.sha256])}
            draft={caseDraft} onReview={()=>caseDraft.edit && localReview.open(caseDraft.edit.packet)}
            onSource={(start,end) => {
              setSourceFocus({id:caseSource.id,start,end});
              openPanel("sources",{invokerId:"studio-sources"});
            }} />}
        {!readingCase && (!localReview.active || reviewBoardSafe) && (proof || blueprintId) && (
        <main className="workbench" inert={parked} data-tools={toolsOpen} data-inspecting={!!synthesis.inspector || !!showLedger || (!previewing && !reviewing && !!(selected || selectedEdge))}>
          {(proof || toolsOpen) && (
          <aside className="rail" id="studio-rail" aria-label="Inputs">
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
              <h2>Layer</h2>
              <div className="segmented segmented--three" role="group" aria-label="Board layer">
                <button
                  id="layer-work"
                  type="button"
                  aria-pressed={layer === "work"}
                  onClick={() => setLayer("work")}
                >
                  Work
                </button>
                <button
                  id="layer-decision"
                  type="button"
                  aria-pressed={layer === "decision"}
                  onClick={() => setLayer("decision")}
                >
                  Decision
                </button>
                <button
                  id="layer-money"
                  type="button"
                  aria-pressed={layer === "money"}
                  onClick={() => setLayer("money")}
                >
                  Money
                </button>
              </div>
              <p className="hint">
                Work shows cases, Decision shows authority and approvals, Money shows payer to
                receipt. The layer changes no number and enters no digest.
              </p>
            </section>

            {layer === "money" ? (
              <section aria-label="Money layer">
                <MoneyLayer
                  nodes={nodes}
                  summary={routedSummary}
                  projection={projection}
                />
              </section>
            ) : null}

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
                {connectArm ? (
                  <label htmlFor="connect-source-handle">
                    <span>Arm</span>
                    <select
                      id="connect-source-handle"
                      value={sourceHandle}
                      onChange={(event) => setSourceHandle(event.target.value)}
                    >
                      <option value="">First free arm</option>
                      <option value="standard_out">Standard arm</option>
                      <option value="exception_out">Exception arm</option>
                    </select>
                  </label>
                ) : null}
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
                      connectArm && sourceHandle ? sourceHandle : undefined,
                    )
                  }
                >
                  Connect
                </button>
              </div>
              <p className="hint">The form and a drag between ports run the same validator.</p>
            </section>

            <section>
              <h2>Outline</h2>
              <label className="mini-field" htmlFor="outline-search">
                <span>Search steps</span>
                <input
                  id="outline-search"
                  type="search"
                  value={outlineQuery}
                  onChange={(event) => setOutlineQuery(event.target.value)}
                  placeholder="Filter by title or type"
                />
              </label>
              {outlineRows.length > 0 ? (
                <ol
                  id="graph-outline"
                  className="outline-list"
                  aria-label="Graph outline"
                  onKeyDown={(event) => {
                    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
                    event.preventDefault();
                    const current = document.activeElement?.getAttribute("data-outline-id");
                    const index = outlineRows.findIndex((row) => row.id === current);
                    const nextRow = outlineRows[index + (event.key === "ArrowDown" ? 1 : -1)];
                    if (nextRow) document.getElementById(`outline-${nextRow.id}`)?.focus();
                  }}
                >
                  {outlineRows.map((row) => (
                    <li key={row.id}>
                      {/* One tab stop in the list: the row with the focus ring,
                          moved by ArrowUp/Down. Each row carries its own unit,
                          volume wires, issue and summary, so reading a row needs
                          no jump to the canvas (W4c). The description is the
                          row's accessible description, not part of its name. */}
                      <button
                        id={`outline-${row.id}`}
                        data-outline-id={row.id}
                        data-severity={row.issue?.severity ?? "none"}
                        type="button"
                        className="outline__row"
                        tabIndex={row.id === outlineFocusId ? 0 : -1}
                        aria-current={row.id === selectedId ? true : undefined}
                        aria-label={`${row.index + 1}. ${row.label}`}
                        aria-describedby={`outline-summary-${row.id}`}
                        onClick={() => useBlueprint.getState().select(row.id)}
                        onFocus={() => {
                          setOutlineActiveId(row.id);
                          setOutlineReturnId(null);
                        }}
                      >
                        <span className="outline__head">
                          <span className="outline__index" aria-hidden="true">
                            {row.index + 1}
                          </span>
                          <span className="outline__title">{row.label}</span>
                          <span className="outline__unit">
                            {row.unit ? `Unit: ${row.unit}` : "Unit: not stated"}
                          </span>
                        </span>
                        <span className="outline__volume">
                          {volumeLine(row, "in")} · {volumeLine(row, "out")}
                        </span>
                        <span
                          className={
                            row.issue
                              ? `outline__issue outline__issue--${row.issue.severity}`
                              : "outline__issue outline__issue--none"
                          }
                        >
                          {row.issue
                            ? `${row.issue.severity === "error" ? "Issue" : "Note"}: ${row.issue.text}`
                            : "No open issue"}
                        </span>
                        <span id={`outline-summary-${row.id}`} className="outline__desc">
                          {row.description}
                          {currentFrame?.at.targetId===row.id && <FrameSummary frame={currentFrame} place="text"/>}
                        </span>
                      </button>
                    </li>
                  ))}
                </ol>
              ) : null}
              {/* The empty/ filtered state is a live status, so the count and the
                  hidden selection are heard, not only seen (F-11). */}
              <p
                id="outline-empty"
                role="status"
                aria-live="polite"
                className={outlineRows.length === 0 ? "small muted" : "sr-only"}
              >
                {outlineRows.length === 0
                  ? `No steps match “${outlineQuery.trim()}”. 0 of ${outlineModel.rows.length} steps shown.`
                  : `${outlineRows.length} of ${outlineModel.rows.length} steps shown.` +
                    (outlineHiddenSelection ? " The selected step is hidden by the search." : "")}
              </p>
              {/* One action bar, outside the list, for the active row. A move
                  whose neighbour does not exist stays visible but unavailable,
                  and says what is missing. */}
              <div className="outline-actions">
                <div className="outline-actions__buttons" role="group" aria-label="Move through the route">
                  {outlineMoves.map((move) => (
                    <button
                      key={move.id}
                      id={move.id}
                      type="button"
                      className="button button--quiet"
                      aria-disabled={!move.target}
                      aria-describedby={move.target ? undefined : "outline-actions-note"}
                      title={
                        move.target
                          ? `${move.label} to ${outlineTitleOf(move.target)}`
                          : `${move.label} is unavailable: ${move.reason}.`
                      }
                      onClick={() => moveOutlineTo(move.key)}
                    >
                      {move.label}
                    </button>
                  ))}
                </div>
                <p className="hint" id="outline-actions-note">
                  {outlineMoveNote}
                </p>
              </div>
              {outlineModel.general.length > 0 && (
                <p className="small muted" id="outline-general">
                  {outlineModel.general.map((item) => item.message).join(" ")}
                </p>
              )}
            </section>

            <section>
              <h2 id="wires-heading" tabIndex={-1}>Wires</h2>
              <ul className="wire-list">
                {edges.map((edge, index) => (
                  <li key={edge.id} data-selected={edge.id === selectedEdgeId ? "true" : undefined}>
                    <span>{wireLabels[index]}</span>
                    <button
                      id={`select-${edge.id}`}
                      type="button"
                      className="quiet small"
                      aria-label={`Inspect wire: ${wireLabels[index]}`}
                      aria-current={edge.id === selectedEdgeId ? true : undefined}
                      aria-controls="edge-inspector"
                      onClick={() => useBlueprint.getState().selectEdge(edge.id)}
                    >
                      Inspect
                    </button>
                    <button
                      id={`delete-${edge.id}`}
                      type="button"
                      className="quiet small"
                      aria-label={`Remove wire: ${wireLabels[index]}`}
                      onClick={() => {
                        const wasSelected = useWorkspace.getState().selectedEdgeId === edge.id;
                        const index = edges.findIndex((candidate) => candidate.id === edge.id);
                        const next = edges[index + 1]?.id ?? edges[index - 1]?.id ?? null;
                        useBlueprint.getState().deleteEdge(edge.id);
                        // A selected wire has one owner: deleteEdge runs the rescue,
                        // focuses the survivor and announces it. The list handler
                        // only owns focus and text for an unselected wire.
                        if (wasSelected) return;
                        announce("Wire removed.");
                        // Focus moves in the same turn as the click, onto a control that
                        // outlives the removal (a sibling row's button or the heading).
                        // A deferred focus raced the row's disappearance: anything that
                        // read document.activeElement once the row was gone saw the body.
                        const target = next ? document.getElementById(`select-${next}`) : null;
                        (target ?? document.getElementById("wires-heading"))?.focus();
                      }}
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            </section>

            {!rehearsal && <section>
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
                        <label className="mini-field" htmlFor="assessment-learner">
                          <span>Your name (so an independent reviewer can be checked)</span>
                          <input
                            id="assessment-learner"
                            type="text"
                            maxLength={120}
                            value={assessmentLearner}
                            onChange={(event) => setAssessmentLearner(event.target.value)}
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
                                <span className="self-report">
                                  Self-report: score {row.score ?? "—"} ·{" "}
                                  {row.answer_label ?? row.answer} · {row.follow_up}
                                  {row.first_score !== null &&
                                  row.first_score !== undefined &&
                                  row.first_score !== row.score
                                    ? " · first score " + row.first_score
                                    : ""}
                                </span>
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
                                <AssessorDecision
                                  assessment={row}
                                  onRecorded={() => setAssessmentStatus("assessed")}
                                />
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </section>}

            <section className="assumptions">
              <h2>Assumptions</h2>
              <ul>
                {assumptions.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </section>
          </aside>
          )}

          <section className="canvas-column" aria-label="Blueprint canvas">
            {(proof || toolsOpen) && <div className="board-toolbar">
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
            </div>}
            {connectError && (
              <p id="connect-error" className="connect-error" role="alert">
                {connectError}
              </p>
            )}
            <LiveContext.Provider value={live}>
            <Board
              key={(proof ? "proof:" : "studio:") + (blueprintId ?? "no-blueprint")}
              routedSummary={routedSummary}
              diffOverlay={trialOverlay}
            />
            </LiveContext.Provider>
          </section>

          {synthesis.inspector}
          {showLedger && <DiagnosticLedger report={diagnosis} view={ledger}
            nodes={nodes} meta={studioMeta} hypothetical={previewing}
            onClose={dismissLedger} onSelect={(nodeId) => setLedger({ ...ledger, nodeId })}
            onProbe={openProbe} canProbe={probe.canOpen}
            onSynthesize={canSynthesize ? synthesis.openAt : undefined} />}
          {!showLedger && !reviewing && !previewing && (proof || selected || selectedEdge) && (
          <aside className="inspector" id="inspector" aria-label="Inspector" tabIndex={-1}>
            {!proof && <button type="button" className="studio-dismiss" aria-label="Close inspector"
              onClick={() => {
                useBlueprint.getState().select(null);
                useBlueprint.getState().selectEdge(null);
                document.getElementById("board")?.focus();
              }}>×</button>}
            <h2>Inspector</h2>
            {selected && currentFrame?.at.targetId===selected.id && <FrameSummary frame={currentFrame} place="selected"/>}
            {!cueBlocked && selected && player.shortfall &&
              (selected.id === player.shortfall.nodeId || selected.id === player.shortfall.poolNodeId) &&
              <section id="case-shortfall" aria-label="Why this case stopped">
                <strong>{player.shortfall.title}</strong>
                <span>{capacitySummary(player.shortfall.capacity)}</span>
                {inspectorCue && <button type="button" id="studio-cue" onClick={cue?.run}>{cue?.label}</button>}
              </section>}
            {localReview.active ? <p className="hint">Exit review to inspect unfiltered evidence.</p> : selected ? (
              <NodeInspector
                node={selected} showOrigin={!masked}
                planAction={selected.data.family === "decision" && !masked && !rehearsal &&
                  !editingDisabled && !trial && !trialBusy && !pendingSource && !panelOpen &&
                  !injector && !player.controls && graphVersion === 2 && saveState === "saved" &&
                  planSettings(nodes, edges, requestedUnits, graphVersion) &&
                  <button type="button" id="plan-open" className="button button--quiet"
                    onClick={() => planEntry(false)}>Model a second decision</button>}
                claimCheck={branchId && (selected.data.family === "process" || selected.data.family === "evidence") &&
                  saveState === "saved" && !masked && !rehearsal && !editingDisabled && !trial && !trialBusy &&
                  !pendingSource && !panelOpen && !injector && !player.controls &&
                  <ClaimCheck key={sessionKey + selected.id + proof} branchId={branchId} revision={rev}
                    blueprintId={!studioMeta?.practice && !sources.some(s=>s.source_type==="case_record") ? blueprintId ?? undefined : undefined}
                    board={board} nodes={nodes} edges={edges} selectedId={selected.id} sources={sources}
                    generation={previewEnvelope?.generation_id}
                    onLocate={(id) => {
                      useBlueprint.getState().select(id);
                      const inspector = document.getElementById("inspector");
                      if (inspector) { inspector.scrollTop = 0; inspector.focus({ preventScroll: true }); }
                    }} />}
                nodes={nodes}
                edges={edges}
                requestedUnits={requestedUnits}
                projection={projection}
                bindingPoolId={bindingPoolId}
                trialOpen={Boolean(trial && trial.candidateId === branchId)}
                trialBusy={trialBusy}
                onTryOnBranch={() => void startTrial()}
                onOpenDrill={() => openPanel("drill", { invokerId: "practice-open-drill" })}
                onOpenSources={() => openPanel("sources", { invokerId: "evidence-open-sources" })}
                onTrace={() => openPanel("trace", { invokerId: "trace-selected" })}
                onOpenClaimSource={(focus) => {
                  setSourceFocus(focus);
                  openPanel("sources");
                }}
              />
            ) : selectedEdge ? (
              <EdgeInspector
                detail={selectedEdge}
                layer={layer}
                nodes={nodes}
                edges={edges}
                summary={routedSummary}
                projection={projection}
                onRemove={() => useBlueprint.getState().deleteEdge(selectedEdge.id)}
                onSelectEnd={(nodeId) => useBlueprint.getState().select(nodeId)}
                onDeselect={() => useBlueprint.getState().selectEdge(null)}
                onSetContext={(label) =>
                  useBlueprint.getState().setEdgeContextLabel(selectedEdge.id, label)
                }
                onIsolateCohort={(arm) =>
                  useWorkspace.getState().setCaseArm({ edgeId: selectedEdge.id, arm })
                }
                onOpenSource={(focus, invokerId) => {
                  setSourceReturnEdge({ id: selectedEdge.id, label: selectedEdge.summary });
                  setSourceFocus(focus);
                  openPanel("sources", { invokerId });
                }}
              />
            ) : (
              <div className="inspector__empty">
                <p>Select a card to read and edit its inputs, owner and evidence, or a wire to read its contract.</p>
                <p className="hint">
                  Only the connected serial route enters the arithmetic. Dashed wires carry
                  evidence or a pool, never volume.
                </p>
              </div>
            )}
          </aside>
          )}
        </main>
        )}

        {blueprintId && !proof && !readingCase && (synthesis.active ? synthesis.controls : probe.active ? probe.controls : !shortStudio && player.controls)}
        {blueprintId && !proof && practiceSession.reviewed && !masked && !reviewing &&
          !previewing && !player.controls && !detailsOpen && !panelOpen && !injector &&
          saveState === "saved" && onBike && <APPracticeRail practice={practiceSession.practice} onBike={onBike} restoreBike={restoreBike}
            board={{ ...board, meta: studioMeta }} traceReady={player.traceReady} onTrace={player.startTrace} />}
        {!readingCase && currentFrame && <FrameSummary frame={currentFrame} place="board"/>}
        {!readingCase && !!caseSource && localReview.status==="blocked" &&
          <div role="status">Review unavailable. <button onClick={localReview.close}>Dismiss review</button></div>}
        {blueprintId && !proof && !readingCase && !localReview.active && (
          <AdaptiveHud derived={display.derived} meta={studioMeta} masked={masked} whatIf={previewing} saveParked={parked}
            probing={probe.active} injected={!!probe.preview} synthesizing={synthesis.active} liability={liability}
            audit={{ envelope: previewEnvelope, blueprintId, branchId, revision: rev, saved: saveState === "saved" }}
            onDetails={showDetails} traceLabel={player.traceLabel} traceReady={player.traceReady}
            cue={cue}
            cueQuestion={healthy} manualTrace={healthy}
            cueSuspended={!!player.controls || inspectorCue || (shortStudio && !!cue) || parked || panelOpen || injector || !!caseSource || !!showLedger}
            onTrace={activateCue(player.startTrace)}
            onTrust={() => { if (!previewing && !reviewing && !parked) openPanel("export", { invokerId: "open-export" }); }} />
        )}
        {(proof || (detailsOpen && !reviewing && !readingCase)) && <>
        {!proof && <button id="close-results" type="button" onClick={() => {
          setDetailsOpen(false);
          document.querySelector<HTMLElement>("#studio-hud button")?.focus();
        }}>Close details</button>}
        {!proof && !masked && <BuyerImpact board={board} meta={studioMeta} />}
        {routedSummary ? (
          <RoutedStatus
            summary={routedSummary}
            comparison={routedRun?.comparison ?? null}
            masked={masked}
            model={stripModel({
              mainMetric: packRef?.mainMetric ?? null,
              projection,
              routed: routedSummary,
              saveState,
              rev,
              fixedCosts: (economicsNode?.data.fixedWeeklyCents ?? 0) > 0,
              period: demand?.data.period ?? null,
            })}
          />
        ) : routed ? (
          <section className="scorebar" aria-label="Routed weekly result">
            <div className="scorebar__cell scorebar__cell--note">
              <strong id="feasible-units">Routed result not computed</strong>
              <span id="result-note">{masked ? "Predict before revealing the result." : routeProblem}</span>
            </div>
          </section>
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
            mainMetric={packRef?.mainMetric ?? null}
            period={demand?.data.period ?? null}
            saveState={saveState}
            rev={rev}
          />
        )}
        </>}
        <p id="result-announcement" role="status" aria-live="polite" className="sr-only">
          {readingCase ? "" : masked && announcement.result ? "Predict before revealing the result." : announcement.text}
        </p>

        {!hydrated && (
          <div className="start-gate" id="start-gate">
            <p>Loading the notebook…</p>
          </div>
        )}
        {hydrated && !proof && !blueprintId && <main className="studio-empty">{injectorBody}</main>}
        {!proof && injector && (
          <StudioDialog label="Open or create a blueprint" onDismiss={() => { if (!injecting) setInjector(false); }}>
            {injectorBody}
          </StudioDialog>
        )}
        {hydrated && proof && !blueprintId && (
          <div className="start-gate" id="start-gate">
            <div>
              {modeToggle()}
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

      <PanelHost
        render={(panel) => {
          if (parked) return null;
          if (rehearsal && ["sources", "fieldlog", "trials", "protocol", "outcomes", "review", "field-records", "import"].includes(panel.type)) {
            return <APEvidence key={practiceSession.practice.decisionId} session={practiceSession}
              onClose={() => closePanel(panel.type)} />;
          }
          switch (panel.type) {
            case "sources":
              return (
                <SourcesDrawer key={JSON.stringify([blueprintId, branchId])}
                  focus={sourceFocus} guard={caseDraft.guard} caseReceipt={caseDraft.edit?.packet.receipt}
                  returnTo={
                    sourceReturnEdge
                      ? {
                          label: sourceReturnEdge.label,
                          onReturn: () => {
                            const edgeId = sourceReturnEdge.id;
                            closePanel("sources");
                            setSourceFocus(null);
                            setSourceReturnEdge(null);
                            const stillThere = useBlueprint
                              .getState()
                              .edges.some((candidate) => candidate.id === edgeId);
                            if (stillThere) {
                              useBlueprint.getState().selectEdge(edgeId);
                              useWorkspace
                                .getState()
                                .setPendingAnnouncement(`Back on the connection ${sourceReturnEdge.label}.`);
                            } else {
                              useWorkspace
                                .getState()
                                .setPendingAnnouncement(
                                  "That connection is no longer on the board, so the selection was not restored.",
                                );
                            }
                          },
                        }
                      : null
                  }
                  onClose={() => {
                    closePanel("sources");
                    setSourceFocus(null);
                    setSourceReturnEdge(null);
                  }}
                />
              );
            case "fieldlog":
              return <FieldLogDrawer onClose={() => closePanel("fieldlog")} />;
            case "compare":
              return <ComparePanel onClose={() => closePanel("compare")} />;
            case "return":
              return <ReturnVisitPanel onClose={() => closePanel("return")} />;
            case "intent":
              return <IntentPanel onClose={() => closePanel("intent")} />;
            case "returnScreen":
              return (
                <ReturnScreen
                  nodes={nodes}
                  edges={edges}
                  requestedUnits={requestedUnits}
                  onClose={() => closePanel("returnScreen")}
                />
              );
            case "register":
              return <RegisterPanel nodes={nodes} onClose={() => closePanel("register")} />;
            case "trace":
              return (
                <TracePanel
                  nodes={nodes}
                  edges={edges}
                  focusId={selectedId}
                  onClose={() => closePanel("trace")}
                />
              );
            case "drill":
              return <DrillPanel onClose={() => closePanel("drill")} projection={projection} />;
            case "export":
              return (
                <ExportPanel
                  kind={docKind}
                  onKind={setDocKind}
                  envelope={previewEnvelope}
                  onReviewSource={(id) => {
                    setSourceFocus({ id, start: 0, end: 0 });
                    openPanel("sources", { invokerId: "open-export" });
                  }}
                  onReviewLogs={() => openPanel("fieldlog", { invokerId: "open-export" })}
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
                  onClose={() => closePanel("export")}
                />
              );
            case "opportunities":
              return <OpportunityPanel onClose={() => closePanel("opportunities")} />;
            case "templates":
              return (
                <TemplatePanel
                  onClose={() => closePanel("templates")}
                  onDrill={() => openPanel("drill")}
                  onBattleCard={() => void runLocalBattleCard()}
                />
              );
            case "ai":
              return <ActionPanel
                initialTarget={targeting && studioTarget?.branchId === branchId ? studioTarget : null}
                onTargetAccepted={() => {
                  setStudioTarget(null);
                  closePanel("ai");
                  const id = useBlueprint.getState().blueprintId;
                  if (id) setAutoTourFor(id);
                }}
                onClose={() => { setStudioTarget(null); closePanel("ai"); }}
              />;
            case "skills":
              return <SkillsPanel onClose={() => closePanel("skills")} />;
            case "friction":
              return <FrictionPanel onClose={() => closePanel("friction")} />;
            case "projects":
              return <ProjectsPanel onClose={() => closePanel("projects")} />;
            case "library":
              return <ScenarioLibrary onClose={() => closePanel("library")} />;
            case "import":
              return <ImportReview initialFile={csvFile?.file ?? null} destination={csvFile?.destination} onClose={() => closePanel("import")} />;
            case "trials":
              return <FieldTrialPanel onClose={() => closePanel("trials")} />;
            case "protocol":
              return <FieldProtocolPanel onClose={() => closePanel("protocol")} />;
            case "outcomes":
              return <OutcomeSearchPanel onClose={() => closePanel("outcomes")} />;
            case "review":
              return <ReviewDrawer onClose={() => closePanel("review")} />;
            case "field-records":
              return <FieldRecordsPanel onClose={() => closePanel("field-records")} />;
          }
        }}
      />

      {trial && !previewing && !reviewing ? (
        <CounterfactualPanel
          baselineId={trial.baselineId}
          baselineName={trialBaseline?.name ?? trial.baselineName}
          baseline={trialBaseline ? { nodes: trialBaseline.nodes, edges: trialBaseline.edges } : null}
          baselineReading={trialReading}
          baselineError={trialBaselineError}
          branchParked={saveState === "conflict" || saveState === "error"}
          candidateName={branchName}
          nodes={nodes}
          edges={edges}
          requestedUnits={requestedUnits}
          revision={rev}
          digest={digest}
          onClose={leaveTrial}
          onBackToBaseline={() => void backToBaseline()}
        />
      ) : null}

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

