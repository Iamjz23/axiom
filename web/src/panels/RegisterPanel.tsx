import { useState } from "react";
import { assumedShare, assumedShareLine, observedMix, observedMixLine } from "../domain/cohortShare";
import { branchCurrency, formatMoney } from "../domain/format";
import { packById } from "../domain/packs";
import { registerSummary, validRow, type ExceptionRow } from "../domain/register";
import type { BoardNode } from "../domain/types";
import { useBlueprint } from "../state/blueprint";

const TODAY = () => new Date().toISOString().slice(0, 10);

/**
 * The invoice-exception register (handbook section 7, playbook 7).
 *
 * The register is branch data on the economics card, so adding a case is an
 * ordinary edit: it is saved, forked and exported like any other input. The
 * summary above the table is the same one the disposition memo prints, so the
 * two can never disagree about what the register says.
 */
export function RegisterPanel({ nodes, onClose }: { nodes: BoardNode[]; onClose: () => void }) {
  const updateNodeData = useBlueprint((state) => state.updateNodeData);
  const packRef = useBlueprint((state) => state.pack);
  const economics = nodes.find((node) => node.data.family === "economics") ?? null;
  const rows: ExceptionRow[] = economics?.data.exceptionRegister ?? [];
  const currency = branchCurrency(nodes);
  const summary = registerSummary(rows, TODAY());
  // D-32: the pack's assumed share is displayed apart from the register's
  // observed mix, with the neighbouring integer counts a small cohort supports.
  const pack = packRef ? packById(packRef.id) : undefined;
  const entity = pack ? pack.unit + "s" : "cases";
  const assumed = (pack?.assumedShares ?? []).map((share) => assumedShare(share));
  const fallback = pack?.manualFallback ?? null;
  const observed = observedMix(rows, "duplicate candidates");

  const [caseKey, setCaseKey] = useState("");
  const [duplicate, setDuplicate] = useState(false);
  const [receipt, setReceipt] = useState("");
  const [amount, setAmount] = useState("");
  const [path, setPath] = useState<"standard" | "exception">("standard");
  const [verifier, setVerifier] = useState("");
  const [decidedAt, setDecidedAt] = useState(TODAY());
  const [outcome, setOutcome] = useState<"released" | "held" | "escalated">("held");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);

  const write = (next: ExceptionRow[]) => {
    if (!economics) return;
    updateNodeData(economics.id, { exceptionRegister: next });
  };

  const add = () => {
    if (!economics) {
      setError("This branch has no economics card to hold the register.");
      return;
    }
    const parsed = amount.trim() === "" ? null : Number(amount);
    if (parsed !== null && (!Number.isFinite(parsed) || parsed < 0)) {
      setError("The amount must be a number of major units, or empty.");
      return;
    }
    const row = validRow({
      id: `case-${caseKey.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      caseKey,
      duplicateCandidate: duplicate,
      receiptReference: receipt,
      amountMinor: parsed === null ? null : Math.round(parsed * 100),
      currency,
      path,
      verifier,
      decidedAt,
      outcome,
      note,
    });
    if (!row) {
      setError("A case needs a case key before it can join the register.");
      return;
    }
    setError(null);
    write([...rows, row]);
    setCaseKey("");
    setDuplicate(false);
    setReceipt("");
    setAmount("");
    setPath("standard");
    setVerifier("");
    setDecidedAt(TODAY());
    setOutcome("held");
    setNote("");
  };

  const remove = (id: string) => write(rows.filter((row) => row.id !== id));

  return (
    <div className="drawer" role="dialog" aria-modal="true" aria-label="Exception register" id="register-panel">
      <header className="drawer__head">
        <h2>Exception register</h2>
        <button type="button" className="quiet small" onClick={onClose}>
          Close
        </button>
      </header>
      <section className="drawer__body">
        <p className="hint">
          One row per adjudicated exception. The disposition memo prints this table and its
          summary; a confirmed duplicate must never be released.
        </p>

        <p id="register-summary" className="small">
          {summary.rows.length} case(s): {summary.released} released, {summary.held} held,{" "}
          {summary.escalated} escalated · {summary.duplicates} duplicate candidate(s) ·{" "}
          {summary.totals.length > 0
            ? summary.totals.map((entry) => formatMoney(entry.amountMinor, entry.currency)).join(" · ")
            : "no amount recorded"}
        </p>
        {assumed.length > 0 && (
          <section
            id="register-assumed-share"
            data-basis="assumption"
            className="banner"
            aria-label="Assumed share, not an observed mix"
          >
            <strong>Assumption, not an observed mix.</strong>
            {assumed.map((share) => (
              <p key={share.label} id={`register-assumed-${share.label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`} className="small">
                {assumedShareLine(share, entity)}
              </p>
            ))}
          </section>
        )}
        {observed && (
          <p id="register-observed-share" data-basis="observed" className="small">
            {observedMixLine(observed)}
          </p>
        )}
        {fallback && (
          <p id="register-manual-fallback" data-basis="optional" className="small muted">
            <strong>Optional manual fallback (not modeled):</strong> {fallback.owner} redoes the
            work in {Math.round(fallback.seconds / 60)} minute(s) when {fallback.condition}.{" "}
            {fallback.detail}
          </p>
        )}
        {summary.inappropriateReleases.length > 0 && (
          <p id="register-stop" className="banner" role="alert">
            {summary.inappropriateReleases.length} duplicate candidate(s) were released:{" "}
            {summary.inappropriateReleases.map((row) => row.caseKey).join(", ")}. Reopen them.
          </p>
        )}
        {summary.ambiguousPair && (
          <p id="register-pair" className="small muted">
            {summary.ambiguousPair[0].caseKey} and {summary.ambiguousPair[1].caseKey} share receipt{" "}
            {summary.ambiguousPair[0].receiptReference}: explain which invoice it matches.
          </p>
        )}

        <ul id="register-rows" className="trace-steps">
          {rows.map((row) => (
            <li
              key={row.id}
              id={`register-row-${row.id}`}
              data-case={row.caseKey}
              data-outcome={row.outcome}
              data-duplicate={row.duplicateCandidate ? "true" : "false"}
              className={`trace-step${row.duplicateCandidate ? " trace-step--focus" : ""}`}
            >
              <div className="trace-step__head">
                <strong>{row.caseKey}</strong>
                <span className="badge" data-verdict={row.outcome}>
                  {row.outcome}
                </span>
                <span className="small muted">{row.path} path</span>
              </div>
              <p className="small">
                Receipt {row.receiptReference || "unrecorded"} ·{" "}
                {row.amountMinor === null ? "amount unrecorded" : formatMoney(row.amountMinor, row.currency)} ·{" "}
                {row.verifier || "verifier unrecorded"} · {row.decidedAt || "date unrecorded"}
                {row.duplicateCandidate ? " · duplicate candidate" : ""}
              </p>
              {row.note && <p className="small muted">{row.note}</p>}
              <button
                id={`register-remove-${row.id}`}
                type="button"
                className="quiet small"
                onClick={() => remove(row.id)}
              >
                Remove
              </button>
            </li>
          ))}
          {rows.length === 0 && (
            <li id="register-empty" className="hint">
              No case is on the register yet.
            </li>
          )}
        </ul>

        <h3>Add a case</h3>
        <div className="two-up">
          <label className="mini-field" htmlFor="register-case">
            <span>Case key</span>
            <input id="register-case" type="text" value={caseKey} onChange={(event) => setCaseKey(event.target.value)} />
          </label>
          <label className="mini-field" htmlFor="register-receipt">
            <span>Receipt reference</span>
            <input id="register-receipt" type="text" value={receipt} onChange={(event) => setReceipt(event.target.value)} />
          </label>
        </div>
        <div className="two-up">
          <label className="mini-field" htmlFor="register-amount">
            <span>Amount ({currency})</span>
            <input
              id="register-amount"
              type="number"
              min={0}
              step="0.01"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
            />
          </label>
          <label className="mini-field" htmlFor="register-verifier">
            <span>Verifier</span>
            <input id="register-verifier" type="text" value={verifier} onChange={(event) => setVerifier(event.target.value)} />
          </label>
        </div>
        <div className="two-up">
          <label className="mini-field" htmlFor="register-path">
            <span>Path</span>
            <select id="register-path" value={path} onChange={(event) => setPath(event.target.value as typeof path)}>
              <option value="standard">standard</option>
              <option value="exception">exception</option>
            </select>
          </label>
          <label className="mini-field" htmlFor="register-outcome">
            <span>Outcome</span>
            <select id="register-outcome" value={outcome} onChange={(event) => setOutcome(event.target.value as typeof outcome)}>
              <option value="released">released</option>
              <option value="held">held</option>
              <option value="escalated">escalated</option>
            </select>
          </label>
        </div>
        <div className="two-up">
          <label className="mini-field" htmlFor="register-decided">
            <span>Decision date</span>
            <input id="register-decided" type="date" value={decidedAt} onChange={(event) => setDecidedAt(event.target.value)} />
          </label>
          <label className="row" htmlFor="register-duplicate">
            <input
              id="register-duplicate"
              type="checkbox"
              checked={duplicate}
              onChange={(event) => setDuplicate(event.target.checked)}
            />
            <span className="small">Duplicate candidate</span>
          </label>
        </div>
        <label className="mini-field" htmlFor="register-note">
          <span>Note</span>
          <input id="register-note" type="text" value={note} onChange={(event) => setNote(event.target.value)} />
        </label>
        <button id="register-add" type="button" className="button" disabled={!caseKey.trim()} onClick={add}>
          Add to register
        </button>
        {error && (
          <p id="register-error" role="alert" className="error-text">
            {error}
          </p>
        )}
      </section>
    </div>
  );
}
