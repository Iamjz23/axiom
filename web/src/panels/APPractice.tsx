import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AP_BRIEF, AP_INITIAL, AP_PREDICTIONS, AP_CAUSES, AP_CHECKS, AP_AUTHORITIES, AP_FLIPS,
  issuedPolicy, type APPolicy, type APCause, type APExcerpt, type APFeedback, type APRevision,
} from "../domain/apPractice";
import { practiceApi } from "../api/apPractice";
import { useAPPractice } from "../state/apPractice";
import { useBlueprint } from "../state/blueprint";
import { formatCentsExact } from "../domain/format";
import { decisionWitness, type DecisionWitness } from "../domain/decisionWitness";
import { capacitySummary, type PlaybackInput } from "../domain/traceTour";
import "../styles/apPractice.css";

type Choice = { value: string; label: string };
function label(options: readonly Choice[], answer: string) {
  return options.find((item) => item.value === answer)?.label ?? "Not available";
}

export function Choices<T extends string>({ id, question, options, choice, onChoose, busy }: {
  id: string; question: string; options: readonly { value: T; label: string }[];
  choice?: T; onChoose: (value: T) => void; busy: boolean;
}) {
  const title = useRef<HTMLLegendElement>(null);
  useLayoutEffect(() => { title.current?.focus({ preventScroll: true }); }, [id]);
  return <fieldset id={id} className="ap-choices" disabled={busy}>
    <legend ref={title} tabIndex={-1}>{question}</legend>
    {options.map(({ value, label }) => (
      <label key={value}>
        <input type="radio" id={id+"-"+value} name={id} value={value} checked={choice === value}
          onChange={() => onChoose(value)} />
        <span>{label}</span>
      </label>
    ))}
  </fieldset>;
}

/** There is no exercise, answer key or related graph on this screen yet. */
export function APPrediction({ busy, problem, onPredict, onBack }: {
  busy: boolean; problem: string; onBack: () => void; onPredict: (answer: APCause) => void;
}) {
  const [choice, choose] = useState<APCause>();
  return <section id="studio-injector" aria-labelledby="ap-title" aria-busy={busy}>
    <div id="ap-predict" className="ap-paper">
      <span className="ap-kicker">Guided case · Synthetic</span>
      <h1 id="ap-title">{AP_BRIEF.split(". ")[0]}.</h1>
      <p className="ap-note">{AP_BRIEF.split(". ")[1]}</p>
      <Exhibit rows={AP_INITIAL} />
      <Choices<APCause> id="ap-prediction" question="What’s your first explanation?"
        options={AP_PREDICTIONS} choice={choice} onChoose={choose} busy={busy} />
      <p className="ap-note">Your choice starts a separate local case. No AI request.</p>
      {problem && <p role="alert">{problem}</p>}
      <div className="ap-actions">
        <button type="button" disabled={busy} onClick={onBack}>Back</button>
        <button type="button" id="ap-begin" className="ap-primary" disabled={!choice || busy}
          onClick={() => choice && onPredict(choice)}>{busy ? "Opening…" : "Save & see evidence"}</button>
      </div>
    </div>
  </section>;
}

const prompts = [
  { key: "cause", question: "What best explains the flag now?", options: AP_CAUSES },
  { key: "check", question: "What would you check next?", options: AP_CHECKS },
  { key: "authority", question: "Who can release the invoice?", options: AP_AUTHORITIES },
  { key: "flip", question: "What would change your explanation?", options: AP_FLIPS },
] as const;

function complete(excerpts: APExcerpt[]) {
  return excerpts.map((row) => row.id).join(",") === "E1,E2,E3,E4,E5" &&
    excerpts.every((row) => !!row.label.trim() && !!row.quote.trim());
}

function Exhibit({ rows, review }: { rows: readonly APExcerpt[]; review?: APFeedback }) {
  return <dl className="ap-documents">
    {rows.map((row) => {
      const relation = review?.relations.find((r) => r.id === row.id)?.relation;
      return <div key={row.id} data-exhibit={row.id}>
        <dt>{row.id} · {row.label}</dt><dd>{row.quote}
          {relation && <small data-support={relation}>{{
            supports: "Supports", contradicts: "Contradicts", insufficient: "Not enough on its own",
            out_of_scope: "Outside this claim",
          }[relation]}</small>}</dd>
      </div>;
    })}
  </dl>;
}

/** The updated account is a draft until the last explicit action. No local
 * answer evaluation, hinted defaults, scores or guesses about the engine. */
export function APRevisionCard({ prediction, witnesses, policy, busy, onSubmit }: {
  prediction: APCause; witnesses: APExcerpt[]; policy?: APPolicy; busy: boolean; onSubmit: (answer: APRevision) => void;
}) {
  const [position, setPosition] = useState(0);
  const [answers, setAnswers] = useState<Partial<APRevision>>({});
  const { key, question, options } = prompts[position];
  const final = position === prompts.length - 1;
  const selected = answers[key];
  if (!complete(witnesses)) return <p role="alert">The case file is unavailable. Reopen the exercise.</p>;
  const instruction = issuedPolicy(policy);
  if (!instruction) return <p role="alert">The exercise policy is unavailable. Reopen the case before answering.</p>;
  return <section id="ap-reveal" className="ap-paper" aria-labelledby="ap-title" aria-busy={busy}>
    <div className="ap-file">
      <span className="ap-kicker">Invoice 10 · Synthetic case</span>
      <h1 id="ap-title">Three records arrived.</h1>
      <p className="ap-first"><span>First explanation</span> {label(AP_PREDICTIONS, prediction)}</p>
      <Exhibit rows={witnesses.slice(2)} />
      <p className="ap-first" id="ap-policy"><span>Synthetic exercise policy</span>{instruction.rule}</p>
      <details><summary>Original report · E1 &amp; E2</summary><Exhibit rows={witnesses.slice(0, 2)} /></details>
    </div>
    <div id="ap-revise">
      <p className="ap-kicker">Your decision · {position + 1} of {prompts.length}</p>
      <Choices<string> key={key} id={"ap-" + key} question={question} options={options}
        choice={selected} busy={busy} onChoose={(value) => setAnswers((all) => ({ ...all, [key]: value }))} />
      <div className="ap-actions">
        <button type="button" id="ap-back" disabled={!position || busy}
          onClick={() => setPosition(position - 1)}>Back</button>
        {final ? <button type="button" className="ap-primary" id="ap-submit" disabled={!selected || busy}
          onClick={() => {
            const { cause, check, authority, flip } = answers;
            if (cause && check && authority && flip) onSubmit({ cause, check, authority, flip });
          }}>Save & open model</button> :
          <button type="button" id="ap-next" className="ap-primary" disabled={!selected || busy}
            onClick={() => setPosition(position + 1)}>Continue</button>}
      </div>
      {final && <p className="ap-note">This saves all four choices. Use Back to revise them first.</p>}
    </div>
  </section>;
}

type PracticeState = ReturnType<typeof useAPPractice.getState>;

/** Marked records must be read afresh. A marker is a reason to withhold the
 * board, not permission to show a cached exercise or a source excerpt. */
export function usePracticeSession() {
  const id = useBlueprint((s) => s.blueprintId);
  const branch = useBlueprint((s) => s.branchId);
  const base = useBlueprint((s) => s.practiceBranchId);
  const marked = useBlueprint((s) => s.studioMeta?.practice === "ap-practice/1");
  const revision = useBlueprint((s) => s.rev);
  const sources = useBlueprint((s) => s.sources);
  const logs = useBlueprint((s) => s.logs);
  const privateCount = useBlueprint((s) => s.privateLogCount);
  const practice = useAPPractice();
  const original = !!id && (base ? base === branch : marked);
  const scope = useMemo(() => ({ id, branch, marked, base }), [id, branch, marked, base, sources, logs, privateCount]);
  const [requested, setRequested] = useState<typeof scope>();
  useLayoutEffect(() => {
    // resume clears earlier evidence synchronously before checking this scope.
    void useAPPractice.getState().resume(scope.marked ? scope.id : null);
    setRequested(scope);
  }, [scope]);
  const matches = requested === scope && !!id && practice.blueprintId === id &&
    !!base && practice.branchId === base && practice.baseRev === revision && !!practice.evidenceRevision;
  const ready = matches && !!practice.prediction && complete(practice.witnesses);
  const reviewed = ready && practice.stage === "review" && !!practice.revision && !!practice.review;
  return {
    practice, reviewed: original && reviewed, hold: original && !reviewed,
    revealing: ready && practice.stage === "reveal",
    waiting: requested !== scope || practice.stage === "loading",
  };
}

export function APReading({ session }: { session: ReturnType<typeof usePracticeSession> }) {
  const { practice, revealing, waiting } = session;
  const [error, setError] = useState(false);
  const id = useBlueprint((s) => s.blueprintId);
  const preview = useBlueprint((s) => s.whatIf);
  const leave = () => {
    if (waiting) return;
    if (!useBlueprint.getState().leavePractice()) { setError(true); return; }
    requestAnimationFrame(() => document.getElementById("studio-prompt")?.focus());
  };
  return <main className="app-shell studio-workspace ap-reading" data-hydrated={!waiting}>
    <header><strong>AXIOM</strong><span>Guided case</span>
      <button type="button" id="ap-leave" disabled={waiting} onClick={leave}>Exit case</button>
    </header>
    <div className="ap-canvas">
      {waiting ? <p role="status">Checking your case…</p> :
        revealing && practice.prediction ?
          <APRevisionCard key={practice.decisionId}
            prediction={practice.prediction} witnesses={practice.witnesses} policy={practice.policy} busy={waiting}
            onSubmit={(answers) => void practice.submit(answers)} /> :
          <section className="ap-problem">
            <h1>Case unavailable</h1>
            <p role="alert">{practice.error === "The exercise policy is unavailable."
              ? "The exercise policy is unavailable. Check again before answering."
              : "The saved exercise or its sharing permissions could not be verified. Evidence is hidden."}</p>
            {preview && <button type="button" disabled={preview.status === "saving"}
              onClick={() => useBlueprint.getState().revertWhatIf()}>Discard What-If</button>}
            <button type="button" className="ap-primary" id="ap-retry" onClick={() => void practice.resume(id)}>Check again</button>
          </section>}
      {error && <p role="alert">Finish any pending changes before leaving this case.</p>}
    </div>
  </main>;
}

/** Use the existing Evidence drawer for these records. A synthetic
 * rehearsal can never become a destination for customer documents. */
export function APEvidence({ session, onClose }: {
  session: ReturnType<typeof usePracticeSession>; onClose: () => void;
}) {
  const { practice, reviewed } = session;
  const { blueprintId, decisionId, evidenceRevision, branchId, baseRev } = practice;
  const [permission, setPermission] = useState<"pending" | "verified" | "denied">("pending");
  useEffect(() => {
    let live = true;
    if (!reviewed || !blueprintId) { setPermission("denied"); return; }
    setPermission("pending");
    void practiceApi.resume(blueprintId).then((record) => {
      if (live) setPermission(record.stage === "review" && record.blueprintId === blueprintId &&
        record.branchId === branchId && record.baseRev === baseRev && record.decisionId === decisionId &&
        record.evidenceRevision === evidenceRevision ? "verified" : "denied");
    }, () => { if (live) setPermission("denied"); });
    return () => { live = false; };
  }, [reviewed, blueprintId, branchId, baseRev, decisionId, evidenceRevision]);
  return <section className="drawer" id="ap-evidence" role="dialog" aria-modal="true" aria-labelledby="ap-file-title">
    <header className="drawer__head">
      <h2 id="ap-file-title">Invoice 10 · Practice only</h2>
      <button type="button" className="quiet small" onClick={onClose}>Close</button>
    </header>
    <div className="drawer__body">
      <p>This case uses synthetic records. Start a separate blueprint for field evidence.</p>
      {!reviewed ? <p>Review the original branch for the case evidence.</p> :
        permission === "pending" ? <p role="status">Checking the saved case…</p> :
        permission === "verified" && practice.review && practice.revision ?
          <>
            <p>Your updated view: {label(AP_CAUSES, practice.revision.cause)}.</p>
            <Exhibit rows={practice.witnesses} review={practice.review} />
            <p>{practice.review.finding}</p>
          </> : <p role="alert">Saved evidence could not be verified. Reopen the exercise.</p>}
    </div>
  </section>;
}

function DecisionRecord({ practice, shortfall, witness }: {
  practice: PracticeState; shortfall: string | null; witness: DecisionWitness | null;
}) {
  const { review, revision, prediction, witnesses } = practice;
  if (!review || !revision || !prediction) return null;
  const timing = witness?.inputs.find((field) => field.nodeId === witness.nodeId && field.field === "activeSeconds");
  return <div id="ap-defense">
    <div>
      <h3>Your decisions</h3>
      <dl className="ap-documents">
        <div><dt>First view</dt><dd>{label(AP_PREDICTIONS, prediction)}</dd></div>
        {prompts.map(({ key, options }, i) =>
          <div key={key}><dt>{["Now", "Next check", "Release", "Would reverse"][i]}</dt>
            <dd>{label(options, revision[key])}</dd></div>)}
      </dl>
      <details><summary>Evidence for your updated explanation</summary>
        <Exhibit rows={witnesses} review={review} />
      </details>
    </div>
    <div>
      <h3>How to defend it</h3>
      <p>{review.authority}</p>
      {issuedPolicy(practice.policy) && <p className="ap-note">Exercise policy · {practice.policy?.rule}</p>}
      <p><strong>Capacity, not permission. </strong>{shortfall ? "Invoice 10 was deferred. " + shortfall + "." :
        "The exact balance is unknown."} This model does not grant approval or establish savings.</p>
      <p>{review.next_check}</p>
      <p>{review.flip}</p>
      {witness && <details id="ap-witness">
        <summary>Show the calculation</summary>
        <p>Modeled work for this invoice: {witness.chargedSeconds} s · {witness.marginalCents == null ?
          "Cost unknown" : formatCentsExact(BigInt(witness.marginalCents), witness.currency)}.
          {witness.chargedAtStepSeconds != null && <> The stopped step charged {witness.chargedAtStepSeconds} s.</>}</p>
        <p>Step time: {timing?.status ?? "unverified"}. {witness.reviewer == null ?
          "No modeled approval gate. The reviewer rule belongs to the exercise." :
          "A named reviewer is not proof of sign-off."}</p>
      </details>}
    </div>
  </div>;
}

export function APPracticeRail({ practice, board, onTrace, traceReady, onBike, restoreBike }: {
  practice: PracticeState; board: PlaybackInput; onTrace: () => void; traceReady: boolean;
  onBike: () => void; restoreBike: {current:boolean};
}) {
  const { review, prediction, revision, branchId, baseRev, evidenceRevision } = practice;
  const [expanded, setExpanded] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  // Inputs and lengths are semantic. Moving a card never replays a decision.
  const latest = useRef(board);
  latest.current = board;
  const witness = useMemo(() => branchId && baseRev != null && evidenceRevision ?
    decisionWitness(latest.current, { ordinal: 10, branchId, rev: baseRev, layer: "practice", evidenceRevision }) :
    null, [branchId, baseRev, evidenceRevision, board.derived.routedRun, board.edges, board.meta]);
  const shortfall = witness && witness.ordinal === 10 && witness.disposition === "deferred" &&
    witness.requiredSeconds != null && witness.remainingSeconds != null ?
    capacitySummary({ required: witness.requiredSeconds, remaining: witness.remainingSeconds }) : null;
  useEffect(() => {
    // The preceding form was replaced by the board. Do not pull focus away
    // from a graph edit, an open panel or an active player.
    if (document.activeElement === document.body) {
      if (restoreBike.current) document.getElementById("ap-open-bike")?.focus();
      else trigger.current?.focus({ preventScroll: true });
    }
    restoreBike.current = false;
  }, [restoreBike]);
  if (!review || !prediction || !revision) return null;
  return <section id="ap-practice-rail" aria-label="Guided invoice case" data-verdict={review.status}
    onKeyDown={(event) => {
      if (event.key === "Escape" && expanded) {
        event.stopPropagation();
        setExpanded(false);
        trigger.current?.focus();
      }
    }}>
    <div className="ap-summary">
      <div>
        <strong>Invoice 10 · {{
          supported: "Supported hypothesis", needs_review: "Recheck your reasoning", abstained: "Still open",
        }[review.status]}</strong>
        <span>{review.finding}</span>
      </div>
      <button id="ap-read" type="button" ref={trigger} aria-expanded={expanded}
        aria-controls={expanded ? "ap-defense" : undefined} onClick={() => setExpanded(!expanded)}>
        {expanded ? "Close review" : "Defend your decision"}</button>
      <button type="button" id="ap-open-bike" onClick={onBike}>Practice · Bike shop</button>
      {traceReady && shortfall && <button id="ap-trace" type="button" className="ap-primary" onClick={onTrace}>
        Follow the delay
      </button>}
    </div>
    {expanded && <DecisionRecord practice={practice} shortfall={shortfall} witness={witness} />}
  </section>;
}
