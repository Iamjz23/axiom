import type {CasePacket} from "../api/caseIntake";
import {handoffLine, statusHandoff} from "../domain/statusHandoff";
import "../styles/handoff.css";

const reason = {
  format:"The handoff needs one scope and complete, labeled rows.",
  identity:"The entries don’t match this account and record.",
  missing:"There’s no usable status in the decision window.",
  stale:"The status wasn’t refreshed after the last change.",
  future:"The status arrived after the decision.",
  precision:"The event order is unclear. Use full UTC timestamps, including seconds.",
  contradictory:"Current entries disagree. Reconcile them with the record owner.",
  rule:"The status needs one matching rule, including an owner and a stop condition.",
};
const digest = /^[0-9a-f]{64}$/;

/** Display only a current checked readCaseReceipt packet. The parent handles
 * authorization refresh and expiry. No local cache, external links, writes or providers. */
export function HandoffReceipt({packet,branchId,revision,onSource}: {
  packet:CasePacket; branchId:string; revision:number; onSource?:(start:number,end:number)=>void;
}) {
  const {source} = packet;
  if (packet.version!==1 || packet.branch_id!==branchId || packet.base_rev!==revision ||
      !branchId || !Number.isSafeInteger(revision) || revision<0 || packet.target_id!=="case-handoff" ||
      !packet.source_id || source?.id!==packet.source_id || source.source_type!=="case_record" ||
      source.version!==1 || source.share_scope!=="private" || source.sha256!==packet.source_sha256 ||
      !digest.test(packet.source_sha256) || !digest.test(packet.receipt) || packet.choices!==null) return null;
  const receipt = statusHandoff(source.text);
  if (!receipt) return null;
  if (receipt.kind==="withheld") return (
    <section id="status-handoff" data-status="withheld" aria-label="Status review">
      <h3>Check the status first</h3>
      <p>{reason[receipt.reason]}</p>
      <small>Confirm a fresh status and its rule for this exact record before acting.</small>
    </section>
  );
  const line = (name:string, number:number) => !onSource ? "Line "+number :
    <button type="button" aria-label={"View "+name+" on line "+number} onClick={()=>{
      const span = handoffLine(source.text,number);
      if (span) onSource(span.start,span.end);
    }}>Line {number}</button>;
  return (
    <section id="status-handoff" data-status="matched" aria-label="Status review">
      <small>Observed · {line("status",receipt.statusLine)} at <time>{receipt.observedAt}</time></small>
      <h3><bdi>{receipt.status}</bdi></h3>
      <small>Scope · {line("scope",receipt.scopeLine)} through <time>{receipt.cutoff}</time></small>
      <dl>
        <dt>Owner</dt><dd><bdi>{receipt.owner}</bdi></dd>
        <dt>Next check</dt><dd><bdi>{receipt.next}</bdi></dd>
        <dt>Expected, not observed</dt><dd><bdi>{receipt.expected}</bdi></dd>
        <dt>Do not proceed</dt><dd><bdi>{receipt.noGo}</bdi></dd>
        <dt>Stop or roll back</dt><dd><bdi>{receipt.rollback}</bdi></dd>
      </dl>
      <small>Source rule · {line("rule",receipt.ruleLine)}. This record does not authorize an action.</small>
    </section>
  );
}
