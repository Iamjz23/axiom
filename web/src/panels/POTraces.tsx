import { useEffect, useLayoutEffect, useRef, useState } from "react";
import example from "../../../fixtures/recipes/bpi2019_lines.public.csv?raw";
import { api, ApiError, type ImportReceipt } from "../api/client";
import { poMapping, poTraces, type Line, type POReport, type Posting } from "../api/poTraces";
import { useBlueprint } from "../state/blueprint";
import "../styles/poTraces.css";

const policy: Record<Line["policy"], string> = {
  receipt_first: "Three-way · receipt first", invoice_first_permitted: "Invoice entry may come first",
  consignment: "Consignment · separate process", two_way: "Receipt not required", unknown: "Rule unknown",
};
const observation: Record<Line["relation"], string> = {
  before: "Receipt posted before invoice entry", after: "Receipt posted after invoice entry",
  ambiguous: "Cannot pair these postings", tied: "Same instant · order unknown",
  not_applicable: "Not applicable to this rule", missing: "Posting absent from this extract",
  not_yet_observable: "Not yet observable", unknown: "Order unknown",
};
const activity: Record<string, string> = {
  goods_receipt: "Goods receipt", invoice_record: "Invoice entry", invoice_reversal: "Invoice reversal",
  receipt_reversal: "Receipt reversal", subsequent_record: "Subsequent invoice entry",
  clearing_record: "Clearing entry", service_record: "Service entry", other: "Other recorded event",
};
function Attribution() {
  return <p className="small">BPI Challenge 2019 · Boudewijn van Dongen, 4TU.ResearchData.
    {" "}<a href="https://doi.org/10.4121/uuid:d06aff4b-79f0-45e6-8ec8-e19730c248f1" target="_blank" rel="noreferrer">Source</a>
    {" · "}<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a>.
    Coded subset, identifiers removed, UTC times. Not a representative sample.</p>;
}
function EventList({ rows }: { rows: Posting[] }) {
  return <ol>{rows.map((e) => <li key={e.ordinal} data-tied={e.tied}>
    {activity[e.activity] ?? e.activity.replaceAll("_", " ")}
    <small>Row {e.row} · {e.at?.replace("T", " ").replace(".000000Z", "Z") ?? "Unknown time"}
      {e.tied ? " · shared timestamp" : ""}</small>
  </li>)}</ol>;
}
function Report({ data }: { data: POReport }) {
  const [index, select] = useState(1);
  const line = data.lines[index - 1];
  const focus = line.events.filter((e) =>
    ["goods_receipt", "invoice_record", "receipt_reversal", "invoice_reversal", "subsequent_record"].includes(e.activity));
  return <section id="po-report" aria-label="Observed purchase line">
    <strong>{data.basis === "public" ? "Public sample" : "Synthetic exercise"} · {data.lines.length} PO lines · {data.event_count} events</strong>
    {data.basis === "public" && <Attribution />}
    <label className="mini-field"><span>Purchase order line</span>
      <select id="po-line" value={index} onChange={(e) => select(Number(e.target.value))}>
        {data.lines.map((l) => <option key={l.ordinal} value={l.ordinal}>Line {l.ordinal} · {policy[l.policy]}</option>)}
      </select>
    </label>
    <div key={index}>
      <h4>{observation[line.relation]}</h4>
      <p>{policy[line.policy]} · trace {line.trace} · coverage {line.coverage}</p>
      {focus.length > 0 && <EventList rows={focus.slice(0, 8)} />}
      {focus.length > 8 && <p>Showing 8 of {focus.length} relevant postings. Full sequence below.</p>}
      <p className="po-question"><strong>Check next</strong><br />{line.question}</p>
      <details id="po-all">
        <summary>All {line.events.length} events in source order</summary>
        <p>Shared timestamps do not establish sequence. Rows refer to this saved CSV.</p>
        <EventList rows={line.events} />
      </details>
    </div>
    <p>One line can have many postings. These times do not measure labor, approval, payment or cause.</p>
    <details><summary>Check the source</summary>
      <p>Local source v{data.source_version} · {data.scope}. SHA-256 (LF): {data.csv_sha256_lf}.</p>
      <p>Transform {data.version}. Nine receipt-first lines and one per other policy in the public sample.
        {" "}<a target="_blank" rel="noreferrer" href="https://icpmconference.org/2019/icpm-2019/contests-challenges/bpi-challenge-2019/">Matching rules</a></p>
    </details>
  </section>;
}

type Props = { receipt?: ImportReceipt; loadExample?: (text: string) => void };
function Review({ receipt, loadExample, project, branch, rev }: Props & { project: string; branch: string; rev: number }) {
  const [items, setItems] = useState<ImportReceipt[] | null>(null);
  const [current, select] = useState(receipt?.id ?? "");
  const [line, confirmLine] = useState(false);
  const [authorized, authorize] = useState(false);
  const [report, show] = useState<POReport | null>(null);
  const [error, fail] = useState("");
  const [busy, working] = useState(false);
  const active = useRef<AbortController | null>(null);
  const selected = items?.find((item) => item.id === current);
  useEffect(() => {
    let alive = true;
    api.listImports(project).then(({ items }) => {
      if (alive) setItems(items.filter((i) => i.blueprint_id === project && i.status === "committed" && poMapping(i.mapping)));
    }).catch(() => { if (alive) fail("Reopen the saved file list to retry."); });
    return () => { alive = false; };
  }, [project]);
  function reset() {
    active.current?.abort(); working(false); show(null); fail(""); authorize(false); confirmLine(false);
  }
  useLayoutEffect(() => {
    const hide = () => { if (document.hidden) reset(); };
    document.addEventListener("visibilitychange", hide);
    return () => { active.current?.abort(); document.removeEventListener("visibilitychange", hide); };
  }, []);
  useEffect(() => {
    if (!report) return;
    const timer = window.setTimeout(() => { reset(); fail("Check expired. Confirm permission and recheck."); }, 60_000);
    return () => window.clearTimeout(timer);
  }, [report]);

  async function inspect() {
    if (!selected || !line || !authorized || busy) return;
    const controller = new AbortController();
    active.current?.abort(); active.current = controller;
    working(true); show(null); fail("");
    try {
      const result = await poTraces.read(branch, {
        base_rev: rev, current: { import_id: selected.id, fingerprint: selected.fingerprint },
        confirmed_authorized: authorized, confirmed_line: line, expected_receipt: report?.receipt,
      }, controller.signal);
      if (controller.signal.aborted) return;
      if (result.version !== "bpi2019-lines/1" || !result.local_only || !/^[a-f0-9]{64}$/.test(result.receipt) ||
          (report && report.receipt !== result.receipt) || result.lines.length !== 12 ||
          result.lines.reduce((n, l) => n + l.events.length, 0) !== result.event_count ||
          result.event_count !== selected.totals.rows) throw new Error();
      show(result);
    } catch (e) {
      if (!controller.signal.aborted) {
        reset();
        fail(e instanceof ApiError ? e.message : "This receipt cannot be verified. Reopen the saved file.");
      }
    } finally {
      if (!controller.signal.aborted) working(false);
    }
  }

  return <div>
    {loadExample && <>
      <button id="po-example" type="button" className="button button--quiet" onClick={() => loadExample(example)}>
        Load 12 public PO lines
      </button>
      <p>Review before saving. Use a separate project for public examples.</p>
      <Attribution />
    </>}
    {error && <p role="alert" className="error-text">{error}</p>}
    {!!items?.length && <>
      <label className="mini-field"><span>Saved purchase lines</span>
        <select id="po-current" value={current} onChange={(e) => { reset(); select(e.target.value); }}>
          <option value="">Choose a receipt</option>
          {items.map((i) => <option key={i.id} value={i.id}>
            {i.created_at.slice(0, 10)} · {i.totals.rows} rows · {i.id.slice(-6)}
          </option>)}
        </select>
      </label>
      <label><input type="checkbox" id="po-grain" disabled={busy} checked={line}
        onChange={(e) => { show(null); confirmLine(e.target.checked); }} /> Each case is a purchase order line, not an invoice.</label>
      <label><input type="checkbox" id="po-auth" disabled={busy} checked={authorized}
        onChange={(e) => { show(null); authorize(e.target.checked); }} /> I can review this public or synthetic file locally.</label>
      <button id="po-inspect" type="button" className="button" disabled={!selected || busy || !authorized || !line}
        onClick={() => void inspect()}>{busy ? "Checking..." : report ? "Recheck receipt" : "Inspect postings"}</button>
      {report && <Report data={report} />}
    </>}
  </div>;
}

export function POTraces(props: Props) {
  const [open, toggle] = useState(false);
  const project = useBlueprint((s) => s.blueprintId);
  const branch = useBlueprint((s) => s.branchId);
  const rev = useBlueprint((s) => s.rev);
  const allowed = useBlueprint((s) => !s.practiceBranchId && !s.whatIf && s.saveState === "saved");
  const sources = useBlueprint((s) => s.sources);
  if (!allowed || !project || !branch) return null;
  const key = JSON.stringify([project, branch, rev, props.receipt?.id, sources.map((s) => [s.id, s.version, s.share_scope])]);
  return <section className="po-trace">
    <button type="button" className="quiet small" id="po-open" aria-expanded={open}
      onClick={() => toggle(!open)}>{open ? "Hide purchase lines" : "Inspect purchase order lines"}</button>
    {open && <Review key={key} project={project} branch={branch} rev={rev} {...props} />}
  </section>;
}
