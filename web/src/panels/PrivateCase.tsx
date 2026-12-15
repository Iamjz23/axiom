import type { CaseDraft } from "../state/useCaseDraft";
import { isHandoff } from "../domain/statusHandoff";
import { StudioDialog } from "../shell/StudioChrome";
import { HandoffReceipt } from "./HandoffReceipt";
import { CaseMap } from "./CaseMap";
import "../styles/receipt.css";

type Props = { draft:CaseDraft; onReview:()=>void; onSource:(start:number,end:number)=>void };

export function PrivateCase({ draft, onSource, onReview }: Props) {
  const {phase,edit,saved} = draft;
  const packet = edit?.packet;
  return <main id="case-receipt" tabIndex={-1} aria-label="Private case record">
    {!saved || !packet || (phase !== "ready" && phase !== "saving")
      ? <div className="case-pending" role="status">
          {!saved ? "Waiting for the current board to save…" : phase === "unavailable"
            ? <>This record couldn’t be confirmed. Only saved links can be recovered. Refresh the saved version before relying on any links.
              <button type="button" id="case-refresh" onClick={draft.refresh}>Refresh record</button></>
            : phase === "retry" ? <Retry draft={draft}/> : "Checking access to your private record…"}
        </div>
      : isHandoff(packet.source.text)
        ? <HandoffReceipt packet={packet} branchId={packet.branch_id} revision={packet.base_rev} onSource={onSource} />
        : <CaseMap draft={draft} onReview={onReview} onSource={(start,end) => {draft.remember(); onSource(start,end);}} />}
  </main>;
}

function Retry({ draft }:{ draft:CaseDraft }) {
  return <div className="case-retry">
    <p>Save unconfirmed. Retry the same change, or abandon it and check the saved version.</p>
    <button type="button" id="case-retry-save" onClick={draft.retry}>Retry same save</button>
    <button type="button" id="case-refresh" onClick={draft.refresh}>Check saved version</button>
  </div>;
}

export function CaseGuardDialog({ draft, inspecting }:{draft:CaseDraft; inspecting:boolean}) {
  const {intent,edit} = draft;
  if (inspecting && draft.phase === "retry") return <StudioDialog label="Save unconfirmed" onDismiss={draft.refresh}>
    <Retry draft={draft}/>
  </StudioDialog>;
  if (!intent || !edit || draft.phase !== "ready") return null;
  if (intent.type === "clear") return <StudioDialog label="Clear saved links?" onDismiss={draft.dismiss}>
    <div className="case-confirm">
      <h2>Clear saved links?</h2>
      <p>Remove all links and amounts for this version, including unsaved changes. The original source and historical receipt versions stay intact.</p>
      <button id="case-cancel-clear" onClick={draft.dismiss}>Cancel</button>
      <button id="case-confirm-clear" onClick={draft.confirmClear}>Clear saved links</button>
    </div>
  </StudioDialog>;
  return <StudioDialog label="Leave the handoff?" onDismiss={draft.dismiss}>
    <div id="case-leave" className="case-confirm">
      <h2>{edit.dirty ? "Keep your links?" : "Change the board?"}</h2>
      <p>{intent.graphChange ? "This changes the board. Links stay on this version and won’t carry to a new revision."
        : "Save your links for this revision or discard the draft. The original source stays intact."}</p>
      {edit.dirty && draft.reason && <p>{draft.reason}</p>}
      <button id="case-leave-stay" onClick={draft.dismiss}>Stay</button>
      {edit.dirty && <button id="case-leave-save" disabled={!draft.canSave} onClick={draft.save}>Save links</button>}
      <button id="case-leave-discard" onClick={draft.discard}>{edit.dirty ? "Discard draft" : "Continue"}</button>
    </div>
  </StudioDialog>;
}
