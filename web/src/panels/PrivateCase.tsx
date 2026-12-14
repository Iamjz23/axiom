import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { readCaseReceipt, saveCaseReceipt, type CasePacket } from "../api/caseIntake";
import type { SourceSummary } from "../api/client";
import type { ReceiptChoices } from "../domain/caseReceipt";
import { isHandoff } from "../domain/statusHandoff";
import { useBlueprint } from "../state/blueprint";
import { HandoffReceipt } from "./HandoffReceipt";
import { CaseMap } from "./CaseMap";
import "../styles/receipt.css";

type Props = {
  blueprintId: string; branchId: string; revision: number; source: SourceSummary; saved: boolean;
  onSource: (start: number, end: number) => void;
};

// No local cache of the record. Matching text alone isn't permission to
// reopen an earlier mapping. Revalidate on return and before any write.
export function PrivateCase({ blueprintId, branchId, revision, source, saved, onSource }: Props) {
  const serial = useRef(0);
  const [packet, setPacket] = useState<CasePacket | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState(false);
  const [writing, setWriting] = useState(false);
  const suspended = useRef(document.hidden);
  const [hidden, setHidden] = useState(document.hidden);
  const active = (id: number, response: CasePacket) => {
    const s = useBlueprint.getState();
    return id === serial.current && !document.hidden && !suspended.current && s.saveState === "saved" &&
      !s.whatIf && !s.deletingBranchId && s.blueprintId === blueprintId && s.branchId === branchId &&
      s.rev === revision && response.branch_id === branchId && response.base_rev === revision &&
      s.sources.some(x => x.id === source.id && x.sha256 === source.sha256 && x.share_scope === "private" &&
        x.source_type === "case_record" && x.version === 1) &&
      response.source_id === source.id && response.source_sha256 === source.sha256 &&
      response.target_id === "case-handoff" && (!isHandoff(response.source.text) || response.choices === null) &&
      s.nodes.some(n => n.id === response.target_id && n.data.family === "process");
  };
  function refuse(id: number) {
    if (id !== serial.current) return;
    ++serial.current;
    setPacket(null); setError(true); setWriting(false);
  }
  useLayoutEffect(() => {
    const id = ++serial.current;
    setError(false); setPacket(null); setWriting(false);
    if (!saved || hidden || document.hidden) return;
    void readCaseReceipt(branchId, revision).then(data => {
      if (active(id, data)) setPacket(data); else refuse(id);
    }).catch(() => refuse(id));
    return () => { ++serial.current; };
  }, [blueprintId, branchId, revision, source.id, source.sha256, saved, refresh, hidden]);

  useEffect(() => {
    function hide() {
      suspended.current = true;
      ++serial.current;
      setPacket(null);
      setHidden(true);
    }
    function show() {
      if (!suspended.current || document.hidden) return;
      suspended.current = false;
      setHidden(false);
      setRefresh(x => x + 1);
    }
    function visibility() { if (document.hidden) hide(); else show(); }
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", show);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", show);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);

  useEffect(() => {
    if (!packet || writing) return;
    const id = serial.current;
    const verify = () => {
      void readCaseReceipt(branchId, revision, packet.receipt).then(next => {
        if (!active(id, next)) refuse(id);
      }).catch(() => refuse(id));
    };
    const timer = window.setInterval(verify, 60_000);
    window.addEventListener("focus", verify);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", verify); };
  }, [branchId, revision, packet, writing]);

  async function save(choices: ReceiptChoices | null) {
    if (writing || !packet || !active(serial.current, packet)) return;
    const id = ++serial.current;
    setWriting(true);
    try {
      const current = await saveCaseReceipt(packet, choices);
      if (!active(id, current)) { refuse(id); return; }
      setPacket(current); setWriting(false);
    } catch { refuse(id); }
  }

  return <main id="case-receipt" tabIndex={-1} aria-label="Private case record">
    {!saved || hidden || !packet
      ? <div className="case-pending" role="status">
          {!saved ? "Waiting for the current board to save…" : error
            ? <>This record couldn’t be confirmed. Refresh the saved version before relying on any links.
                <button type="button" id="case-refresh" onClick={() => setRefresh(n => n + 1)}>Refresh record</button></>
            : "Checking access to your private record…"}
        </div>
      : isHandoff(packet.source.text)
        ? <HandoffReceipt packet={packet} branchId={branchId} revision={revision} onSource={onSource} />
        : <CaseMap packet={packet} writing={writing} onSave={save} onSource={onSource} />}
  </main>;
}
