import { useLayoutEffect, useRef, useState } from "react";
import { api, type LocateResult, type SourceSummary } from "../api/client";
import { readCaseReceipt } from "../api/caseIntake";
import { useBlueprint } from "../state/blueprint";

type State = ReturnType<typeof useBlueprint.getState>;
type Anchor = { start: number; end: number; quote: string };
type Match = { result: LocateResult; anchor: Anchor; generation: number; receipt?: string };
const claimable = (node: State["nodes"][number]) =>
  ["process", "demand", "economics"].includes(node.data.family);
const sameSource = (a: SourceSummary, b: SourceSummary) =>
  a.id === b.id && a.version === b.version && a.sha256 === b.sha256 &&
  a.source_type === b.source_type && a.source_key === b.source_key && a.share_scope === b.share_scope;

export function readSelection(body: string, area: HTMLTextAreaElement): Anchor | null {
  // Textareas expose LF and UTF-16. Anchors use code points in the original
  // immutable record, which may contain CRLF, astral characters, or both.
  const a = area.selectionStart, b = area.selectionEnd;
  if (a >= b || area.value !== body.replace(/\r\n?/g, "\n")) return null;
  const chars = Array.from(body);
  let units = 0, start = -1;
  for (let i = 0; i <= chars.length; ++i) {
    if (units === a) start = i;
    if (units === b) return start < 0 ? null : { start, end: i, quote: chars.slice(start, i).join("") };
    if (i === chars.length || units > b) break;
    if (chars[i] === "\r" && chars[i + 1] === "\n") i++;
    units += chars[i].length;
  }
  return null;
}

export function useQuoteAttachment(
  source: SourceSummary | null, body: string, report: (text: string | null) => void,
  closePrivate: () => void, opened: { revision: number; receipt: string } | null,
) {
  const area = useRef<HTMLTextAreaElement>(null);
  const generation = useRef(0);
  const nodes = useBlueprint(s => s.nodes);
  const sources = useBlueprint(s => s.sources);
  const branchId = useBlueprint(s => s.branchId);
  const blueprintId = useBlueprint(s => s.blueprintId);
  const rev = useBlueprint(s => s.rev);
  const saved = useBlueprint(s => s.saveState === "saved" && !s.whatIf && !s.deletingBranchId && !s.saveUnconfirmed);
  const locked = useBlueprint(s => s.graphVersion > 2 || s.branchId === s.groundTruthBranchId || s.branchId === s.practiceBranchId);
  const eligible = nodes.filter(claimable);
  // Changing the board's selection to a just-created evidence card must never
  // retarget the next quote. A non-eligible selection means standalone.
  const [target, setTarget] = useState(() => eligible.find(n => n.id === useBlueprint.getState().selectedId)?.id ?? "");
  const recipient = eligible.find(n => n.id === target);
  const [pending, setPending] = useState(false);
  const [match, setMatch] = useState<Match | null>(null);
  const [attached, setAttached] = useState<string | null>(null);
  const unchanged = !!source && sources.some(s => sameSource(source, s));
  const reset = (clearNote = true) => {
    ++generation.current;
    setMatch(null);
    setPending(false);
    if (clearNote) setAttached(null);
  };
  useLayoutEffect(() => {
    reset(false);
    return () => { ++generation.current; };
  }, [branchId, blueprintId, rev, source, body, target, saved, locked, unchanged, recipient?.data.title]);

  const active = (ticket: number, anchor: Anchor) => {
    const current = useBlueprint.getState();
    if (document.hidden || generation.current !== ticket || !source || !area.current || !branchId ||
        current.branchId !== branchId || current.blueprintId !== blueprintId || current.rev !== rev ||
        !current.sources.some(s => sameSource(source, s))) return false;
    const now = readSelection(body, area.current);
    return now?.start === anchor.start && now.end === anchor.end && now.quote === anchor.quote;
  };
  const check = async () => {
    if (!source || !area.current || pending || !unchanged) return;
    reset();
    const anchor = readSelection(body, area.current);
    if (!anchor) return report("Select a sentence in the source text first.");
    if (anchor.end - anchor.start > 240 || Array.from(anchor.quote.trim()).length < 8)
      return report("Select 8 to 240 characters of the original text.");
    const ticket = generation.current;
    report(null);
    setPending(true);
    try {
      if (source.source_type === "case_record" && (!opened || opened.revision !== rev)) throw new Error();
      const receipt = source.source_type === "case_record" && branchId
        ? await readCaseReceipt(branchId, rev, opened?.revision === rev ? opened.receipt : undefined)
        : null;
      if (!active(ticket, anchor)) return;
      if (source.source_type === "case_record" && (!receipt || !sameSource(source, receipt.source))) throw new Error();
      const result = await api.locate(source.id, anchor);
      if (!active(ticket, anchor)) return;
      if (receipt && branchId) {
        const confirmed = await readCaseReceipt(branchId,rev,receipt.receipt);
        if (!active(ticket,anchor)) return;
        if (confirmed.receipt !== receipt.receipt || !sameSource(source,confirmed.source) ||
            confirmed.source.text !== body) throw new Error();
      }
      const points = Array.from(body);
      if (result.context && (result.status !== "matched" ||
          !points.slice(0,anchor.start).join("").endsWith(result.context.prefix) ||
          !points.slice(anchor.end).join("").startsWith(result.context.suffix))) throw new Error();
      if (result.source_id !== source.id || result.source_sha256 !== source.sha256 ||
          (result.status === "matched" && (result.context?.match !== anchor.quote ||
            result.span?.start !== anchor.start || result.span?.end !== anchor.end))) {
        return report("The returned quote is different. Reopen the source and check again.");
      }
      setMatch({ result, anchor, generation: ticket, receipt: receipt?.receipt });
    } catch {
      if (active(ticket, anchor)) {
        if (source.source_type === "case_record") closePrivate();
        report("Could not check this selection. Reopen the source and try again.");
      }
    } finally {
      if (ticket === generation.current) setPending(false);
    }
  };

  const attach = async (confirmedReceipt?:string) => {
    if (pending || !match || !source || !branchId || locked || !saved || (target && !recipient)) return;
    const { anchor, result, generation: ticket } = match;
    const context = result.context;
    if (!context || result.status !== "matched" || !active(ticket, anchor)) {
      reset();
      return report("The selection changed. Check the quote again.");
    }
    setPending(true);
    try {
      const [board, latest] = await Promise.all([
        api.readBranch(branchId),
        source.source_type === "case_record"
          ? readCaseReceipt(branchId, rev, confirmedReceipt ?? match.receipt).then(packet => packet.source)
          : api.readSource(source.id),
      ]);
      if (!active(ticket, anchor)) return;
      if (board.id !== branchId || board.blueprint_id !== blueprintId || board.rev !== rev ||
          !sameSource(source, latest) || latest.text !== body ||
          (target && !board.graph.nodes.some(n => n.id === target &&
            n.data.family === recipient?.data.family && n.data.title === recipient.data.title))) {
        throw new Error();
      }
      const id = useBlueprint.getState().addEvidence({
        title: Array.from(source.title).length <= 113 ? source.title + ": claim" : "Source claim",
        quote: anchor.quote, sourceId: source.id, sourceTitle: source.title, sourceStart: anchor.start,
        sourceEnd: anchor.end, sourceSha256: source.sha256,
        quoteContext: source.source_type === "case_record" ? anchor.quote : context.prefix + context.match + context.suffix, attachTo: target || null,
      });
      if (!id) throw new Error();
      reset();
      setAttached("Attached as " + (recipient ? "a claim on " + recipient.data.title : "a standalone claim") +
        " · source v" + source.version + " and exact span retained.");
    } catch {
      if (generation.current !== ticket) return;
      reset();
      if (source.source_type === "case_record") closePrivate();
      report("The saved board or source could not be confirmed. Reopen it and check the quote again.");
    } finally {
      if (generation.current === ticket) setPending(false);
    }
  };

  return { area, eligible, recipient, target, setTarget, pending, attached, check, attach, reset,
    result: match?.result, locked, saved, unchanged,
    onSelect: () => {
      if (match && !active(match.generation, match.anchor)) reset();
    },
  };
}
