import { useLayoutEffect, useMemo } from "react";
import { parseMoney, type CaseDraft } from "../state/useCaseDraft";
import { deriveReceipt, shiftReceipt, type ReceiptChoices } from "../domain/caseReceipt";
import { type Role, labels, roles, type CaseLine, roleHints, deadlineHint } from "./receiptHints";

type Props = {
  draft:CaseDraft;
  onReview:()=>void;
  onSource: (start: number, end: number) => void;
};
type Report = ReturnType<typeof deriveReceipt>;
function named(value: string) {
  return value.trim() === value && !!value && Array.from(value).length <= 64 && !value.includes("\0");
}
function outcomeText(result: Report) {
  if (result.outcome === "unknown") return "Timing unknown";
  if (result.outcome === "conflict") return "Conflicting times";
  if (result.outcome === "on_time") return "Within the cutoff";
  return result.minutesLate ? result.minutesLate + " min late" : "Late";
}

function Shift({ report, withEntry, draft }: { report:Report; withEntry:boolean; draft:CaseDraft }) {
  const {shift,event} = draft.edit!;
  const minutes = /^\d{1,4}$/.test(shift) ? Number(shift) : null;
  const missingEntry = event === "entry" && !withEntry;
  const test = !missingEntry && minutes && minutes <= 1439 ? shiftReceipt(report, event, minutes) : null;
  return <section className="receipt-test" aria-label="Test the timeline">
    <h3>What if it happened earlier?</h3>
    <small id="case-actual">Recorded · {report.approvalAt} → {report.submittedAt} → {report.receiptAt}</small>
    <div className="shift-controls">
      <select id="case-shift-event" value={event} aria-label="Move earlier" onChange={e => {
        draft.patch({event:e.target.value === "approval" ? "approval" : "entry",shift:""});
      }}>
        <option value="approval">Approval</option><option value="entry">Entry</option>
      </select>
      <label><input type="number" min={1} max={1439} id="case-shift" value={shift}
        placeholder="–" aria-label="Minutes earlier" onChange={e => draft.patch({shift:e.target.value})} /> min earlier</label>
    </div>
    <div id="case-shift-result" role="status">
      {test?.receiptAt && (test.outcome === "late" || test.outcome === "on_time")
        ? <><strong>{test.approvalAt} → {test.submittedAt} → {test.receiptAt}</strong>
          <span>{test.outcome === "late" ? "Still late" : "Meets timing only"} · conditional, not a forecast.</span></>
        : missingEntry ? "Link an entry time first." : shift ? "No supported result. Check the linked times and the shift." : "Conditional timing only. Actual events stay unchanged."}
    </div>
    <small>{event === "entry" ? "Assignment stays fixed." :
      "Handoff and transfer stay fixed at " + report.handoffMinutes + " + " + report.transmissionMinutes + " min."}</small>
  </section>;
}

function Commercial({ draft }: { draft:CaseDraft }) {
  const {form,money,amountsOpen} = draft.edit!;
  function update(next: typeof money) {
    draft.patch({money:next,form:{...form,terms:parseMoney(next)},dirty:true});
  }
  return <details className="case-money" open={amountsOpen}
    onToggle={event => { if (event.currentTarget.open !== amountsOpen) draft.patch({amountsOpen:event.currentTarget.open}); }}>
    <summary>Check amounts against the rule</summary>
    <p>Use integer cents and a threshold in basis points. 100 basis points = 1%. Complete all five to save.</p>
    <label>Currency <select value={money.currency} onChange={e => update({ ...money, currency: e.target.value })}>
      <option value="">Unknown</option><option>CAD</option><option>USD</option>
    </select></label>
    {([["price","Price · cents"],["net","Net cost · cents"],["freight","Freight · cents"],["floor_bps","Threshold · bp"]] as const)
      .map(([key, label]) => <label key={key}>{label}
        <input autoComplete="off" inputMode="numeric" id={"case-" + key} value={money[key]} onChange={e => update({ ...money, [key]: e.target.value })} />
      </label>)}
  </details>;
}

const pageSize = 40;
export function CaseMap({ draft, onSource, onReview }: Props) {
  const {form,packet,dirty,page,expanded,notice,issuesOpen,lookingForContents,missingContents} = draft.edit!;
  const {patch,canSave,reason} = draft;
  const writing = draft.phase === "saving";
  const expand = (start:number|null) => patch({expanded:start});
  const setPage = (next:number) => {
    patch({page:next,expanded:null});
    const lines = document.querySelector(".case-lines");
    if (lines) lines.scrollTop = 0;
  };
  const setNotice = (value:string) => patch({notice:value});
  useLayoutEffect(() => { draft.restore(); },[]);
  const source = useMemo(() => ({
    text: packet.source.text, sourceId: packet.source_id, sourceSha256: packet.source_sha256,
  }), [packet]);
  const base = useMemo(() => deriveReceipt(source), [source]);
  const { record, revision, clock, picks, cutoff, inclusive, terms } = form;
  const valid = named(record) && named(revision);
  const report = useMemo(() => valid ? deriveReceipt(source, form) : base, [base, form, source, valid]);
  const hints = useMemo(() => roleHints(base.lines, revision, record), [base, revision, record]);
  const possibleReceipts = useMemo(() => {
    if (!valid || Array.from(hints.values()).includes("receipt")) return false;
    let count = 0;
    for (const row of base.lines) if (row.time && /\b(receipt\s*#|received\b)/i.test(row.text) &&
      row.text.split(/[^\p{L}\p{N}_-]+/u).includes(revision) && ++count > 1) return true;
    return false;
  },[base,hints,valid,revision]);
  const selection = roles.filter(role => picks[role]);
  const hasLinks = selection.length > 0;
  const lineFor = (role: Role) => base.lines.find(row => row.start === picks[role]?.start && row.end === picks[role]?.end);
  const bound = (row: CaseLine) => selection.find(role => picks[role]!.start === row.start);
  const active = lineFor("approval");
  const update = (change: Partial<ReceiptChoices>) => {
    patch({dirty:true,form:{...form,...change},shift:"",
      ...("terms" in change ? {money:{price:"",net:"",freight:"",floor_bps:"",currency:""},amountsOpen:false} : {})});
  };
  const scope = (part: "record" | "revision", value: string) => {
    if (hasLinks) setNotice("Record changed. Link the lines for this revision again.");
    patch({lookingForContents:false,missingContents:false});
    update({ [part]: value, picks: {}, cutoff: null, inclusive: null, terms: null });
  };
  function choose(row: CaseLine, role: Role, remove = false) {
    if (!valid || writing) return;
    const next = { ...picks };
    const old = bound(row);
    if (old) delete next[old];
    if (!remove) next[role] = { start: row.start, end: row.end, revision };
    const change: Partial<ReceiptChoices> = { picks: next };
    if (role === "deadline" || old === "deadline") {
      const hint = !remove && role === "deadline" && deadlineHint(row.text);
      change.cutoff = hint ? hint.cutoff : null;
      change.inclusive = hint ? hint.inclusive : null;
    }
    if (old === "rule" || old === "terms" || role === "rule" || role === "terms") change.terms = null;
    update(change);
    patch({hadLinks:true,lookingForContents:false,missingContents:false});
    setNotice("");
    expand(null);
  }
  const first = page * pageSize;
  const rows = base.lines.slice(first, first + pageSize);
  const total = base.lines.length;
  const showTest = report.approval === "confirmed" && report.handoffMinutes != null &&
    report.transmissionMinutes != null && (report.outcome === "late" || report.outcome === "on_time");
  return <div className="case-map">
    <div className="case-compact">
      <strong>{outcomeText(report)}</strong>
      <span>{writing ? "Saving…" : dirty ? "Unsaved draft" : packet.choices ? "Links saved" : "Private"}</span>
      <button type="button" onClick={() => document.getElementById("case-explanation")?.focus()}>See why</button>
    </div>
    <section className="case-evidence" aria-label="Source timeline">
      <header><div><h2>Check the handoff</h2><p>Choose a record and revision. Link the lines that belong to them.</p></div>
        <span id="case-save-state" role="status">{writing ? "Saving…" : dirty ? "Unsaved draft" :
          packet.choices ? "Links saved" : "Private source"}</span></header>
      <div className="case-scope">
        <label>Record <input id="case-record" value={record} disabled={writing} autoComplete="off"
          placeholder="ID" onChange={e => scope("record", e.target.value)} /></label>
        <label>Revision <input id="case-revision" value={revision} disabled={writing} autoComplete="off"
          placeholder="Version" onChange={e => scope("revision", e.target.value)} /></label>
        <label><input type="checkbox" id="case-clock" checked={clock === "same_day"} disabled={writing}
          onChange={e => update({ clock: e.target.checked ? "same_day" : "unknown" })} />
          Same day, synchronized clocks</label>
      </div>
      {(notice || (!valid && (record.length > 64 || revision.length > 64))) &&
        <p role="status">{notice || "Use up to 64 characters per identifier, without leading or trailing spaces."}</p>}
      {!base.lines.some(line => line.time) && !!total && <p className="case-no-clock">
        No timestamped steps identified. Check who received the handoff and when.{" "}
        <button id="case-open-original" disabled={writing} type="button"
          onClick={() => onSource(base.lines[0].start,base.lines[0].end)}>Check the original</button>
      </p>}
      {draft.restoredOnly && <p>Only saved links were recovered. Hidden drafts were cleared.</p>}
      {possibleReceipts && !picks.receipt && <p>Several possible receipts. Which line belongs to this revision?</p>}
      {lookingForContents && <p>Choose the exact sent manifest below, then select “Sent contents”.{" "}
        <button type="button" onClick={() => patch({lookingForContents:false,missingContents:true})}>Evidence missing</button>
      </p>}
      <div className="case-lines" tabIndex={0} aria-label="Lines in source order">
        {rows.map((line, i) => {
          const current = bound(line);
          const role = current ?? hints.get(line.start);
          const no = i + first + 1;
          const hint = role === "deadline" ? deadlineHint(line.text) : null;
          return <div className="case-line" key={line.start} data-marked={!!current || undefined} data-start={line.start}>
            <button className="line-details" type="button" aria-expanded={expanded === line.start}
              onClick={() => expand(expanded === line.start ? null : line.start)} title="Choose a different role or open the original">
              <span className="line-marker">{line.time ?? "L" + no}</span>
              <span>{line.time && line.actor ? <><bdi>{line.actor}</bdi> · {line.fact}</> : line.text}</span>
            </button>
            {role && <button type="button" id={hints.get(line.start) === role ? "case-pick-" + role : undefined}
              className="case-link" disabled={!valid || writing} onClick={() => choose(line, role, !!current)} aria-pressed={!!current}>
              {current ? "Linked · " : "Suggested · "}{hint ? (hint.inclusive ? "≤ " : "< ") + hint.cutoff : labels[role]}
            </button>}
            {expanded === line.start && <div className="case-line-actions">
              <label>Line {no}
                <select aria-label={"Role of line " + no} disabled={!valid || writing} value={current ?? ""}
                  onChange={e => e.target.value ? choose(line, e.target.value as Role) : current && choose(line, current, true)}>
                  <option value="">Not linked</option>
                  {roles.map(slot => <option value={slot} key={slot}>{labels[slot]}{picks[slot] && current !== slot ? " · replace" : ""}</option>)}
                </select>
              </label>
              <button type="button" disabled={writing} onClick={() => onSource(line.start, line.end)}>Open original line</button>
            </div>}
          </div>;
        })}
        {!total && <p>No lines with a usable timestamp. Open Evidence for the full record.</p>}
      </div>
      {total > pageSize && <nav aria-label="Record pages">
        <button type="button" disabled={!page} onClick={() => setPage(page-1)}>Previous</button>
        <span>{first + 1}–{first + rows.length} of {total}</span>
        <button type="button" disabled={first + rows.length >= total} onClick={() => setPage(page+1)}>Next</button>
      </nav>}
    </section>
    <aside className="case-decision" aria-label="Handoff decision">
      <section className="case-readout" id="case-explanation" tabIndex={-1}>
        <div className="case-status"><span>{valid ? record + " / " + revision : "Timing check"}</span>
          <small>{writing ? "Saving" : dirty ? "Unsaved draft" : packet.choices ? "Saved" : "Private"} · {selection.length} linked</small></div>
        <div id="case-outcome" role="status" data-outcome={report.outcome}>
          <h2>{outcomeText(report)}</h2>
          {valid && picks.receipt && picks.deadline && cutoff && inclusive != null && clock === "same_day"
            ? <p>Received {report.receiptAt ?? "time unknown"} · {inclusive ? "by" : "before"} {cutoff}</p>
            : <p>{!valid ? "Enter both identifiers, then pick the receipt and cutoff." :
              clock !== "same_day" ? "Confirm the clock basis to compare times." :
              "Link the external receipt and cutoff. Upload alone isn’t receipt."}</p>}
        </div>
        {picks.deadline && !deadlineHint(lineFor("deadline")?.text ?? "") && <div className="case-cutoff">
          <label>Cutoff<input id="case-cutoff" type="time" value={cutoff ?? ""} disabled={writing}
            onChange={e => update({cutoff:e.target.value || null})}/></label>
          <select id="case-boundary" aria-label="Deadline comparison" value={inclusive === null ? "" : inclusive ? "by" : "before"}
            disabled={writing} onChange={e => update({inclusive:e.target.value ? e.target.value === "by" : null})}>
            <option value="">Boundary unknown</option><option value="by">By (inclusive)</option><option value="before">Before (strict)</option>
          </select>
        </div>}
        <dl>
          <div><dt>Approval</dt>
            <dd id="case-approval">{report.approval === "confirmed"
              ? <>{report.approvalAt} · {active?.actor || "recorded"}<small>Recorded, not permission to release.</small></>
              : report.approval === "after_submission" ? "After submission"
              : report.approval === "conflict" ? "Conflicting records" : "Unverified"}</dd>
          </div>
          <div><dt>Upload</dt><dd>{report.submittedAt ?? "Unknown"}</dd></div>
          <div><dt>Request to assignment</dt>
            <dd id="case-gap">{report.assignmentGap != null ? <>{report.assignmentGap} min elapsed<small>Not measured labor or queue time.</small></> : "Unknown"}</dd>
          </div>
          <div><dt>Sent contents</dt>
            <dd id="case-coverage">{report.coverage === "attested" ? "Linked to a contents record"
              : report.coverage === "conflict" ? "Conflicting records" : "Unverified"}
              {picks.requirements && report.coverage === "unknown" && <small>
                {missingContents && "Evidence missing. "}Compare the sent manifest with the requirements.{" "}
                <button className="case-next" id="case-find-contents" type="button"
                  onClick={() => {
                    patch({lookingForContents:true,missingContents:false});
                    document.querySelector<HTMLElement>(".case-lines")?.focus();
                  }}>Find the line</button>
                {!missingContents && <button className="case-next" id="case-missing-contents" type="button"
                  onClick={() => patch({lookingForContents:false,missingContents:true})}>Evidence missing</button>}
              </small>}</dd>
          </div>
        </dl>
        {report.margin && terms && <p id="case-margin">Margin {(report.margin.bps / 100).toFixed(2)}% · {report.margin.needsLead
          ? "Lead review required under this rule." : "Not below the linked threshold."}</p>}
        {picks.terms && picks.rule && <Commercial draft={draft} />}
        {showTest && <Shift draft={draft} report={report}
          withEntry={!!(lineFor("edited")?.time || lineFor("terms")?.time)} />}
        {report.issues.length > 0 && hasLinks && <details className="case-issues" open={issuesOpen}
          onToggle={e => { if (e.currentTarget.open !== issuesOpen) patch({issuesOpen:e.currentTarget.open}); }}>
          <summary>Check the links ({report.issues.length})</summary>
          <ul>{report.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>
        </details>}
        {packet.choices && !dirty && selection.length>0 &&
          <button type="button" id="case-review-open" disabled={writing} onClick={onReview}>Review what was known</button>}
        <p className="case-boundary">
          {packet.choices && "Retrospective record. "}
          {valid && hasLinks ? "This record only. Meeting the cutoff doesn’t establish eligibility, acceptance or a sale."
            : "Buttons suggest links, not findings. Select any source line to choose its role or see the original."}
        </p>
      </section>
      <footer className="case-links">
        <span role="status">{writing ? "Saving…" : dirty ? reason || "Draft · save before leaving" :
          packet.choices ? "Links saved for this version" : "Original saved privately"}</span>
        {packet.choices && <button type="button" id="case-clear-links" disabled={writing} onClick={draft.clear}>Clear saved links</button>}
        <button type="button" id="case-save-links" disabled={!canSave} onClick={draft.save}>Save links</button>
      </footer>
    </aside>
  </div>;
}
