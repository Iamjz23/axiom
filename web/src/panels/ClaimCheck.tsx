import {LocalInspection} from "./LocalInspection";
import type {SourceSummary} from "../api/client";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { checkEvidence, type EvidenceCheck } from "../api/evidenceCheck";
import type { BoardNode, BoardEdge } from "../domain/types";
import { DecisionCheck } from "./DecisionCheck";
import type { ProbeBoard } from "../domain/probe";
import "../styles/claimCheck.css";

type Props = {
  board?: ProbeBoard;
  nodes: BoardNode[]; edges: BoardEdge[]; selectedId: string;
  branchId: string; revision: number; sources?: readonly SourceSummary[]; blueprintId?:string;
  generation?: string; onLocate: (nodeId: string) => void;
};
type Run = "busy" | "unavailable" | EvidenceCheck;
const headlines = {
  counterevidence: "Recorded disagreement",
  reviewed_only: "Recorded support, not proof",
  insufficient: "Not enough evidence",
  out_of_scope: "Outside this scope",
  missing: "Source not verified",
};

function relation(item: EvidenceCheck["items"][number]) {
  if (item.anchor !== "located") return "Quote not located";
  if (item.relation === "out_of_scope") return "Different scope";
  if (item.reason_code === "scope_missing") return "Scope incomplete";
  if (item.reason_code === "review_conflict") return "Conflicting reviews";
  if (item.basis !== "recorded_review") return "No qualifying review";
  if (item.relation === "contradicts") return "Reviewer disputes it";
  if (item.relation === "supports") return "Reviewer supports it";
  return "Inconclusive review";
}

/** Only a selected, attached process/claim pair can be checked. Use local
 * ordinals, not possibly private excerpts, titles, authors or server IDs. */
function attachments(nodes: BoardNode[], edges: BoardEdge[], selectedId: string) {
  const families = new Map(nodes.map(node => [node.id, node.data.family]));
  const byClaim = families.get(selectedId) === "evidence";
  const attached = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.relation !== "attaches_evidence" || families.get(edge.source) !== "evidence" ||
      families.get(edge.target) !== "process") continue;
    const ids = attached.get(edge.target) ?? [];
    if (!ids.includes(edge.source)) ids.push(edge.source);
    attached.set(edge.target, ids);
  }
  const choices = byClaim ? [...attached].filter(([, ids]) => ids.includes(selectedId)).map(([id]) => id)
    : attached.get(selectedId) ?? [];
  return { byClaim, choices, attached };
}

export function ClaimCheck({ blueprintId, board, nodes, edges, selectedId, branchId, revision, sources, generation, onLocate }: Props) {
  const links = useMemo(() => attachments(nodes, edges, selectedId), [nodes, edges, selectedId]);
  const { choices, byClaim } = links;
  const [choice, setChoice] = useState("");
  const value = choices.length === 1 ? "1" : choice;
  const targetId = byClaim ? choices[Number(value) - 1] : selectedId;
  const claimId = byClaim ? selectedId : choices[Number(value) - 1];
  const ids = links.attached.get(targetId) ?? [];
  const [run, setRun] = useState<Run | null>(null);
  const pending = useRef<AbortController | null>(null);
  const button = useRef<HTMLButtonElement>(null);

  function clear() {
    pending.current?.abort();
    pending.current = null;
    setRun(null);
  }
  // Never paint a previous pair's result, even for one frame. Abort is also
  // checked after await for adapters which ignore the signal during decoding.
  useLayoutEffect(() => {
    clear();
    return () => { pending.current?.abort(); pending.current = null; };
  }, [links, branchId, revision, sources, generation]);

  // Hydration can finish between picking a claim and pressing Check. Keep
  // that local ordinal only while it names the exact same attachment. The
  // first envelope fills a missing generation; a changed one revokes it.
  // Neither that choice nor a refreshed source authorizes any result above.
  const choiceKey = JSON.stringify([branchId, revision, selectedId, byClaim, choices]);
  const previousGeneration = useRef(generation);
  useLayoutEffect(() => { setChoice(""); }, [choiceKey]);
  useLayoutEffect(() => {
    if (previousGeneration.current !== undefined && previousGeneration.current !== generation)
      setChoice("");
    previousGeneration.current = generation;
  }, [generation]);

  useLayoutEffect(() => {
    if (!run) return;
    const hide = () => { if (document.hidden) clear(); };
    const expiry = window.setTimeout(() => {
      clear();
      setRun("unavailable");
    }, run === "busy" ? 15000 : 120000);
    document.addEventListener("visibilitychange", hide);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.clearTimeout(expiry);
    };
  }, [run]);

  const result = typeof run === "object" ? run : null;
  const selection=useMemo(()=>board && result && targetId && claimId
    ? Object.freeze({board,branchId,revision,targetId,claimId,evidence:result}) : null,
    [board,branchId,revision,targetId,claimId,result]);
  // Couple anonymous choices to the actual cards. This touches only ephemeral
  // labels on mounted view elements, never ReactFlow state or serialized data.
  useLayoutEffect(() => {
    if (!choices.length || run === "unavailable") return;
    const caption = byClaim ? "Process " : "Claim ";
    const labels = new Map(choices.map((id, i) => [id, caption + (i + 1)]));
    const refs = result && !byClaim ? result.items.map(item => item.claim_id) : null;
    const marked: HTMLElement[] = [];
    for (const el of document.querySelectorAll<HTMLElement>("#board .react-flow__node[data-id]")) {
      const id = el.dataset.id!;
      const pin = labels.get(id);
      if (!pin || (refs && !refs.includes(id))) continue;
      el.dataset.claimPin = pin;
      if (id === choices[Number(value) - 1]) el.dataset.claimCurrent = "true";
      marked.push(el);
    }
    return () => {
      for (const el of marked) { delete el.dataset.claimPin; delete el.dataset.claimCurrent; }
    };
  }, [choices, value, byClaim, run, result]);

  if (!choices.length) return null;
  async function check() {
    if (!claimId || !targetId || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setRun("busy");
    try {
      const response = await checkEvidence({
        branchId, baseRev: revision, targetId, claimId,
        ...(result ? { expectedReceipt: result.receipt } : {}),
      }, controller.signal);
      if (controller.signal.aborted) return;
      const linked = response.items[0]?.claim_id === claimId &&
        response.items.every(item => ids.includes(item.claim_id));
      setRun(linked ? response : "unavailable");
    } catch {
      if (!controller.signal.aborted) setRun("unavailable");
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }

  const label = byClaim ? "Process" : "Claim";
  function dismiss() {
    clear();
    button.current?.focus({preventScroll:true});
  }
  return <section id="claim-check" aria-label="Check attached evidence"
    onKeyDown={event => {
      if (event.key !== "Escape" || !run) return;
      event.preventDefault(); event.stopPropagation(); dismiss();
    }}>
    <div className="claim-check-row">
      {choices.length > 1 && <select id="claim-choice" aria-label={"Attached " + label.toLowerCase()}
        value={choice} onChange={event => { clear(); setChoice(event.currentTarget.value); }}>
        <option value="">Pick {byClaim ? "a process" : "a claim"}</option>
        {choices.map((id, index) => <option key={id} value={String(index + 1)}>{label} {index + 1}</option>)}
      </select>}
      <button type="button" id="claim-run" ref={button} disabled={!claimId || !targetId}
        aria-disabled={run === "busy"} onClick={() => void check()}>
        {run === "busy" ? "Checking…" : result ? "Recheck" : "Check this claim"}
      </button>
      {run && <button type="button" id="claim-clear" onClick={dismiss}>
        {run === "busy" ? "Cancel" : "Close"}
      </button>}
    </div>
    {run === "unavailable" && <p role="alert">Check unavailable. Verify source access and reload the saved version.</p>}
    <div aria-live="polite" aria-atomic="true">
      {result && <div id="claim-finding" data-finding={result.status}>
        <strong>{headlines[result.status]}</strong>
        <p>{result.items[0].anchor === "located" ? "Quote located. This verifies the text, not the claim." :
          "The selected quote could not be verified."}</p>
        <ul>{result.items.map(item => {
          const number = ids.indexOf(item.claim_id) + 1;
          return <li key={item.claim_id}>
            {item.claim_id === selectedId ? <span>Claim {number}</span> :
              <button type="button" aria-label={"Inspect claim " + number}
                onClick={() => onLocate(item.claim_id)}>Claim {number} ↗</button>}
            <span>{relation(item)}</span>
          </li>;
        })}</ul>
        {board && targetId && claimId ? <DecisionCheck key={result.receipt} board={board} branchId={branchId}
          revision={revision} targetId={targetId} claimId={claimId} evidence={result}
          onUnavailable={() => setRun(previous => previous === result ? "unavailable" : previous)} />
        : <div id="claim-next">
          <b>Ask next · {result.next_check.answerable_by}</b>
          <p>{result.next_check.question}</p>
          <p>{result.next_check.answer_that_changes}</p>
        </div>}
        {selection && blueprintId && sources && <LocalInspection selection={selection}
          blueprintId={blueprintId} sources={sources} onScopeInvalid={()=>void check()} />}
        <small>Up to three permitted records. Reviews are opinions, not authorization.</small>
      </div>}
    </div>
  </section>;
}
