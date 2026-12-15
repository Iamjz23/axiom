import { useEffect, useLayoutEffect, useRef, useState } from "react";
import example from "../../../fixtures/studio/ap-cutoff.synthetic.csv?raw";
import { api, ApiError, type ImportMapping, type ImportReceipt } from "../api/client";
import { apOutcomes, type APCheck, type APMetric, type APReport, type APResult } from "../api/apOutcomes";
import { useBlueprint } from "../state/blueprint";
import "../styles/apOutcomes.css";

export const AP_COLUMNS = ["invoice_id", "activity", "at", "role", "policy_id", "required_role", "basis"];
export const AP_MAPPING = {
  case_key: "invoice_id", activity: "activity", timestamp: "at", role: "role",
  time_format: "%Y-%m-%dT%H:%M:%S%z",
};

export function invoiceMapping(mapping: ImportMapping) {
  return Object.entries(AP_MAPPING).every(([k, value]) => mapping[k as keyof ImportMapping] === value)
    && !mapping.quantity && !mapping.unit_price && !mapping.grain && !mapping.item_key &&
    !mapping.time_zone && !mapping.parent_key && !Object.keys(mapping.object_keys ?? {}).length;
}

function metric(m: APMetric) {
  if (m.denominator === 0 && !m.unknown) return "No cases in this group";
  if (m.numerator === null || m.denominator === null) {
    return "Unknown · " + m.confirmed + " confirmed · " + m.unknown + " unresolved" +
      (m.denominator !== null ? " of " + m.denominator : " · total unknown");
  }
  return m.numerator + " / " + m.denominator;
}

export function APResultCard({ report, reference = false }: { report: APReport; reference?: boolean }) {
  const prefix = reference ? "ap-reference-" : "ap-";
  return <div className="ap-outcome-card" data-status={report.status}>
    <strong>{report.status === "stop" ? "STOP · Review the unsafe advance" :
      report.status === "unknown" ? "Incomplete · Check the evidence" : "Recorded events only"}</strong>
    <dl>
      <div><dt>Eligible invoices open at cutoff</dt><dd id={prefix + "open"}>{metric(report.open)}</dd></div>
      <div><dt>Advanced without required proof</dt><dd id={prefix + "unsafe"}>{metric(report.unsafe)}</dd></div>
    </dl>
    <p>{report.invoices} invoices · {report.excluded} excluded from cutoff · {report.records} rows · {report.duplicates} duplicates · {report.unassigned_rows} unassigned</p>
    <p>All advanced invoices count for proof, even excluded ones. {report.authority_unknown} with unverified sign-off.</p>
    {!!Object.keys(report.issues).length && <ul>{Object.entries(report.issues).map(([reason, count]) =>
      <li key={reason}>{reason} ({count})</li>)}</ul>}
    {report.witnesses.length > 0 && <details>
      <summary>Check source lines · version {report.source_version}</summary>
      <p>First eight exceptions, control failures first. Numbers refer to the selected file only.</p>
      {report.witnesses.map((w) => <p key={w.invoice}>
        <b>Invoice {w.invoice}</b> · {w.reasons.join("; ")}. Lines {w.lines.join(", ")}.
      </p>)}
    </details>}
  </div>;
}

function Results({ result }: { result: APResult }) {
  const pair = result.comparison;
  return <section id="ap-result" role="status">
    <h4>{result.basis === "synthetic" ? "Synthetic example" : "Redacted local extract"} · private check</h4>
    <APResultCard report={result.current} />
    {result.reference && pair && <>
      <h4>Reference receipt</h4><APResultCard report={result.reference} reference />
      {pair.state === "different_cohort" ? <p>Different invoices, eligibility or intake times. Not comparable.</p>
        : pair.state === "blocked" ? <p>Comparison withheld. Resolve missing facts or control failures first.</p>
        : <p>{pair.newly_cleared} newly cleared · {pair.newly_open} newly open.
          {pair.state === "displaced" && " Previously cleared invoices are now open."}
          {!pair.same_advances && " The advanced invoices differ. Proof rates are not like-for-like."}</p>}
    </>}
    <p>Open does not mean late payment. An advance is not approval. These counts do not measure labor, money or causal impact.</p>
  </section>;
}

const emptyFields = { policy_id: "", required_role: "", window_start: "", cutoff: "", observed_through: "" };
const exampleFields = { policy_id: "AP-1", required_role: "reviewer", window_start: "2026-02-06T09:00:00-05:00",
  cutoff: "2026-02-06T17:00:00-05:00", observed_through: "2026-02-06T17:00:00-05:00" };
const selection = ({ id, fingerprint }: ImportReceipt) => ({ import_id: id, fingerprint });

function Review({ project, branch, rev, receipt }: {
  project: string; branch: string; rev: number; receipt: ImportReceipt | null;
}) {
  const [items, setItems] = useState<ImportReceipt[] | null>(null);
  const [current, setCurrent] = useState(receipt?.id ?? "");
  const [reference, setReference] = useState("");
  const [basis, setBasis] = useState<APCheck["basis"] | "">("");
  const [values, setValues] = useState(emptyFields);
  const [invoice, confirmInvoice] = useState(false);
  const [authorized, authorize] = useState(false);
  const [result, show] = useState<APResult | null>(null);
  const [busy, working] = useState(false);
  const [error, setError] = useState("");
  const running = useRef<AbortController | null>(null);

  useEffect(() => {
    let active = true;
    api.listImports(project).then(({ items }) => {
      if (active) setItems(items.filter((i) => i.blueprint_id === project && i.status === "committed" && invoiceMapping(i.mapping)));
    }).catch(() => { if (active) setError("Could not verify the receipt list. Close the check and reopen it."); });
    return () => { active = false; };
  }, [project]);

  function invalidate() {
    running.current?.abort();
    show(null); working(false); setError(""); authorize(false); confirmInvoice(false);
  }
  useLayoutEffect(() => {
    const hide = () => { if (document.hidden) invalidate(); };
    document.addEventListener("visibilitychange", hide);
    return () => { document.removeEventListener("visibilitychange", hide); running.current?.abort(); };
  }, []);
  useEffect(() => {
    if (!result) return;
    const timer = window.setTimeout(() => {
      invalidate();
      setError("This check expired. Confirm the scope and check the saved file again.");
    }, 60_000);
    return () => window.clearTimeout(timer);
  }, [result]);

  const chosen = items?.find((i) => i.id === current);
  const prior = items?.find((i) => i.id === reference);
  const ready = chosen && basis && invoice && authorized && (!reference || prior) &&
    Object.values(values).every((value) => !!value.trim());

  async function check() {
    if (!chosen || !basis || !ready || busy) return;
    const controller = new AbortController();
    running.current?.abort();
    running.current = controller;
    working(true); show(null); setError("");
    try {
      const data = await apOutcomes.check(branch, {
        ...values, basis, base_rev: rev, current: selection(chosen),
        ...(prior ? { reference: selection(prior) } : {}),
        confirmed_invoice: invoice, confirmed_authorized: authorized,
        ...(result ? { expected_receipt: result.receipt } : {}),
      }, controller.signal);
      if (controller.signal.aborted) return;
      if (data.version !== "ap-cutoff/1" || data.basis !== basis || data.local_only !== true ||
          !/^[a-f0-9]{64}$/.test(data.receipt) || (result && data.receipt !== result.receipt) ||
          !!data.reference !== !!prior || !!data.comparison !== !!prior) throw new Error();
      show(data);
    } catch (problem) {
      if (!controller.signal.aborted) {
        authorize(false); confirmInvoice(false);
        setError(problem instanceof ApiError ? problem.message : "No verified result. Reopen the receipt and check again.");
      }
    } finally {
      if (!controller.signal.aborted) working(false);
    }
  }

  const entry = (key: keyof typeof values, id: string, label: string) =>
    <label className="mini-field" htmlFor={id}><span>{label}</span>
      <input id={id} autoComplete="off" value={values[key]} placeholder={exampleFields[key]}
        onChange={(e) => { invalidate(); setValues({ ...values, [key]: e.target.value }); }} />
    </label>;

  const option = (item: ImportReceipt) => <option key={item.id} value={item.id}>
    {item.created_at.slice(0, 10)} · {item.totals.rows} rows · {item.id.slice(-6)}
  </option>;
  return <>
    <details>
      <summary>Which records do I need?</summary>
      <p>One row per event, one invoice policy. Use invoice IDs, never PO lines or payments.
        Map invoice_id, activity, at and role. Include policy_id, required_role and basis (synthetic or redacted).</p>
      <p>Use ELIGIBLE or EXCLUDED. For each eligible invoice, record OPEN_AT_CUTOFF or CLEARED_AT_CUTOFF
        at the deadline. Include ADVANCED or NOT_ADVANCED at cutoff if it did not advance.
        An advance needs an earlier PROOF_PRESENT or PROOF_MISSING, and APPROVED by the required role.</p>
      <p>Use ISO timestamps with seconds and offsets. No amounts. Repeated decisions need separate review.</p>
      <a href={"data:text/csv;charset=utf-8," + encodeURIComponent(example)} download="ap-cutoff.synthetic.csv">
        Download synthetic CSV</a> · Use a separate practice file, not a customer project.
    </details>
    {error && <p role="alert" className="error-text">{error}</p>}
    {items?.length ? <>
      <label className="mini-field"><span>Saved invoice file</span>
        <select id="ap-current" value={current} onChange={(e) => {
          invalidate(); setCurrent(e.target.value); setReference("");
        }}>
          <option value="">Choose a receipt</option>{items.map(option)}
        </select>
      </label>
      {items.length > 1 && <label className="mini-field"><span>Reference · same invoices and policy</span>
        <select id="ap-reference" value={reference} onChange={(e) => { invalidate(); setReference(e.target.value); }}>
          <option value="">No comparison</option>{items.filter((i) => i.id !== current).map(option)}
        </select>
      </label>}
      <label className="mini-field"><span>File basis</span>
        <select id="ap-basis" value={basis} onChange={(e) => {
          invalidate(); setBasis(e.target.value as typeof basis); setValues(emptyFields);
        }}>
          <option value="">Choose basis</option><option value="synthetic">Synthetic</option>
          <option value="redacted">Authorized redacted records</option>
        </select>
      </label>
      {basis === "synthetic" && <button type="button" id="ap-example-clock" className="quiet small"
        onClick={() => { invalidate(); setValues(exampleFields); }}>Use example policy and clock</button>}
      <div className="two-up">
        {entry("policy_id", "ap-policy", "Policy code")}{entry("required_role", "ap-role", "Approver role")}
      </div>
      {entry("window_start", "ap-start", "Window opens (inclusive)")}
      {entry("cutoff", "ap-cutoff", "Review cutoff (inclusive)")}
      {entry("observed_through", "ap-through", "Records complete through")}
      <label><input type="checkbox" id="ap-invoice" checked={invoice} disabled={busy}
        onChange={(e) => { show(null); confirmInvoice(e.target.checked); }} /> One stable ID per invoice, same policy and clock.</label>
      <label><input type="checkbox" id="ap-authorized" checked={authorized} disabled={busy}
        onChange={(e) => { show(null); authorize(e.target.checked); }} /> I can review these complete, redacted or synthetic records locally.</label>
      <button type="button" id="ap-check" className="button" disabled={busy || !ready} onClick={() => void check()}>
        {busy ? "Checking…" : result ? "Recheck saved records" : "Check cutoff & sign-off"}
      </button>
      {result && <Results result={result} />}
    </> : !error && <p>{items ? "Map and commit an invoice file first. A preview is not evidence." : "Checking saved receipts…"}</p>}
  </>;
}

export function APOutcomes({ receipt }: { receipt: ImportReceipt | null }) {
  const [open, toggle] = useState(false);
  const project = useBlueprint((s) => s.blueprintId);
  const branch = useBlueprint((s) => s.branchId);
  const rev = useBlueprint((s) => s.rev);
  const allowed = useBlueprint((s) => !s.practiceBranchId && !s.whatIf && s.saveState === "saved");
  const sources = useBlueprint((s) => s.sources);
  if (!project || !branch || !allowed) return null;
  const key = JSON.stringify([project, branch, rev, receipt?.id, sources.map((s) => [s.id, s.version, s.share_scope])]);
  return <section className="ap-outcomes">
    <button type="button" id="ap-cutoff-open" aria-expanded={open} className="quiet small"
      onClick={() => toggle(!open)}>{open ? "Hide invoice check" : "Check invoice cutoff & sign-off"}</button>
    {open && <Review key={key} project={project} branch={branch} rev={rev} receipt={receipt} />}
  </section>;
}
