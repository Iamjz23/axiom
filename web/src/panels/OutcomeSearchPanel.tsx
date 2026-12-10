import { useEffect, useState } from "react";
import { api, ApiError } from "../api/client";
import {
  EMPTY_DRAFT,
  EMPTY_FILTERS,
  draftBody,
  controlsAmendedNote,
  draftProblem,
  emptyMessage,
  pooledLabel,
  sampleLabel,
  searchQuery,
  type OutcomeFilters,
  type OutcomeSearchResult,
  type PatternDraft,
} from "../domain/outcomeSearch";
import {
  fetchValueLedger,
  ledgerModel,
  listBuyerEngagements,
  type EngagementOption,
  type ValueLedger,
} from "../api/valueLedger";
import { useBlueprint } from "../state/blueprint";

type Card = Awaited<ReturnType<typeof api.outcomeCard>>;

const FILTER_FIELDS: Array<[keyof OutcomeFilters, string]> = [
  ["q", "Any words"],
  ["mechanism", "Mechanism"],
  ["sector", "Sector"],
  ["cohort", "Eligible population"],
  ["scale", "Operating scale"],
  ["constraint", "Labor constraint"],
];

const DRAFT_FIELDS: Array<[keyof PatternDraft, string]> = [
  ["title", "Title"],
  ["mechanism", "Mechanism"],
  ["sector", "Sector"],
  ["cohort", "Eligible population"],
  ["unit", "Unit of work"],
  ["scale", "Operating scale"],
  ["constraint", "Labor constraint"],
];

/**
 * Handbook M6.3 / PROOF-3: find what happened elsewhere before testing it here.
 * The search is explicit (mechanism, population, scale, constraint, evidence
 * level), spans every notebook on this machine, and keeps failed and
 * inconclusive results beside favourable ones. Every match shows its context,
 * sample, period, adverse cases and portability limits. Two samples are pooled
 * only when they were counted the same way, as counts, never as averaged rates.
 */
export function OutcomeSearchPanel({ onClose }: { onClose: () => void }) {
  const blueprintId = useBlueprint((state) => state.blueprintId);
  const [filters, setFilters] = useState<OutcomeFilters>(EMPTY_FILTERS);
  const [result, setResult] = useState<OutcomeSearchResult | null>(null);
  const [cards, setCards] = useState<Record<string, Card>>({});
  const [draft, setDraft] = useState<PatternDraft>(EMPTY_DRAFT);
  const [reviewer, setReviewer] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** F-08: the read-only value ledger of this notebook's buyer engagements. */
  const [engagements, setEngagements] = useState<EngagementOption[]>([]);
  const [engagementId, setEngagementId] = useState("");
  const [ledger, setLedger] = useState<ValueLedger | null>(null);
  const [ledgerError, setLedgerError] = useState<string | null>(null);

  const fail = (problem: unknown) =>
    setError(
      problem instanceof ApiError || problem instanceof Error ? problem.message : "That did not work.",
    );

  const run = async (next: OutcomeFilters = filters) => {
    setBusy(true);
    setError(null);
    try {
      setResult(await api.searchOutcomes(searchQuery(next, blueprintId)));
    } catch (problem) {
      fail(problem);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void run(EMPTY_FILTERS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blueprintId]);

  const loadLedger = async (id: string) => {
    if (!id) return;
    setLedgerError(null);
    try {
      setLedger(await fetchValueLedger(id));
    } catch (problem) {
      setLedger(null);
      setLedgerError(
        problem instanceof Error ? problem.message : "The value ledger could not be read.",
      );
    }
  };

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      if (!blueprintId) return;
      try {
        const found = await listBuyerEngagements(blueprintId);
        if (cancelled) return;
        setEngagements(found);
        const latest = found.length > 0 ? found[found.length - 1].id : "";
        setEngagementId(latest);
        if (latest) await loadLedger(latest);
        else setLedger(null);
      } catch (problem) {
        if (!cancelled) {
          setLedgerError(
            problem instanceof Error
              ? problem.message
              : "The buyer engagements could not be read.",
          );
        }
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blueprintId]);

  const setFilter = <K extends keyof OutcomeFilters>(key: K, value: OutcomeFilters[K]) =>
    setFilters((current) => ({ ...current, [key]: value }));
  const setField = <K extends keyof PatternDraft>(key: K, value: PatternDraft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const create = async () => {
    if (!blueprintId) return;
    const problem = draftProblem(draft);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const created = await api.createOutcomePattern(blueprintId, draftBody(draft));
      setDraft(EMPTY_DRAFT);
      setNotice(`Pattern “${created.title}” saved as a draft. Review it before it can seed a hypothesis.`);
      await run();
    } catch (problem) {
      fail(problem);
    } finally {
      setBusy(false);
    }
  };

  const review = async (patternId: string) => {
    setError(null);
    try {
      await api.reviewOutcomePattern(patternId, reviewer.trim());
      setNotice("Reviewed.");
      await run();
    } catch (problem) {
      fail(problem);
    }
  };

  const showCard = async (patternId: string) => {
    setError(null);
    try {
      const card = await api.outcomeCard(patternId);
      setCards((current) => ({ ...current, [patternId]: card }));
    } catch (problem) {
      fail(problem);
    }
  };

  const seed = async (patternId: string) => {
    if (!blueprintId) return;
    setError(null);
    try {
      const hypothesis = await api.seedHypothesis(blueprintId, patternId);
      setNotice(`Hypothesis added to this notebook: ${hypothesis.question}`);
    } catch (problem) {
      fail(problem);
    }
  };

  const empty = result ? emptyMessage(result) : null;
  const ledgerView = ledger ? ledgerModel(ledger) : null;

  return (
    <div className="drawer" role="dialog" aria-modal="true" aria-label="Field outcomes" id="outcome-panel">
      <header className="drawer__head">
        <h2>Field outcomes</h2>
        <button type="button" className="quiet small" onClick={onClose}>
          Close
        </button>
      </header>
      <section className="drawer__body">
        <h3>Search every notebook</h3>
        <p className="hint">
          Results are redacted abstractions from notebooks on this machine. Answer the local
          questions first; a result elsewhere is a question here, not a saving.
        </p>
        <form
          id="outcome-search-form"
          onSubmit={(event) => {
            event.preventDefault();
            void run();
          }}
        >
          <div className="two-up">
            {FILTER_FIELDS.map(([key, label]) => (
              <label className="mini-field" key={key} htmlFor={`outcome-${key === "q" ? "q" : key}`}>
                <span>{label}</span>
                <input
                  id={`outcome-${key === "q" ? "q" : key}`}
                  value={String(filters[key])}
                  onChange={(event) => setFilter(key, event.target.value as never)}
                />
              </label>
            ))}
            <label className="mini-field" htmlFor="outcome-proof">
              <span>Evidence level</span>
              <select
                id="outcome-proof"
                value={filters.proof_level}
                onChange={(event) => setFilter("proof_level", event.target.value)}
              >
                <option value="">any</option>
                <option value="reviewed">reviewed</option>
                <option value="observed">observed</option>
                <option value="inferred">inferred</option>
                <option value="assumed">assumed</option>
              </select>
            </label>
            <label className="mini-field" htmlFor="outcome-outcome">
              <span>Result</span>
              <select
                id="outcome-outcome"
                value={filters.outcome}
                onChange={(event) => setFilter("outcome", event.target.value)}
              >
                <option value="">failed, inconclusive and favorable</option>
                <option value="failed">failed</option>
                <option value="inconclusive">inconclusive</option>
                <option value="favorable">favorable</option>
              </select>
            </label>
          </div>
          <label className="check" htmlFor="outcome-reviewed-only">
            <input
              id="outcome-reviewed-only"
              type="checkbox"
              checked={filters.reviewed_only}
              onChange={(event) => setFilter("reviewed_only", event.target.checked)}
            />{" "}
            Reviewed patterns only
          </label>
          <div className="row">
            <button id="outcome-search-run" type="submit" className="button" disabled={busy}>
              Search
            </button>
            <button
              id="outcome-search-clear"
              type="button"
              className="button button--quiet"
              onClick={() => {
                setFilters(EMPTY_FILTERS);
                void run(EMPTY_FILTERS);
              }}
            >
              Clear
            </button>
          </div>
        </form>

        {error && (
          <p id="outcome-error" role="alert" className="error-text">
            {error}
          </p>
        )}
        {notice && (
          <p id="outcome-notice" role="status" className="small">
            {notice}
          </p>
        )}

        <section id="outcome-results" aria-live="polite">
          {result && (
            <p id="outcome-counts" className="small muted">
              {result.total} result(s): {result.counts.failed} failed, {result.counts.inconclusive}{" "}
              inconclusive, {result.counts.favorable} favorable
              {result.truncated ? ` · showing the first ${result.items.length}` : ""}
              {result.withdrawn_excluded > 0 ? ` · ${result.withdrawn_excluded} withdrawn and left out` : ""}
            </p>
          )}
          {empty && (
            <p id="outcome-empty" className="hint">
              {empty}
            </p>
          )}
          <ul className="log-list">
            {(result?.items ?? []).map((item) => (
              <li key={item.id} data-pattern={item.id} data-outcome={item.outcome}>
                <strong>{item.title}</strong>{" "}
                <span className="badge" data-outcome={item.outcome}>
                  {item.outcome}
                </span>{" "}
                <span className="small muted">
                  {item.proof_level} · {item.review_status}
                  {item.own_notebook ? " · this notebook" : " · another notebook"}
                </span>
                <p className="small">
                  {item.context.mechanism} · {item.context.sector} · {item.context.cohort} ·{" "}
                  {item.context.scale} · {item.context.constraint} · per {item.context.unit}
                </p>
                <p className="small" data-field="sample">
                  Sample: {sampleLabel(item.sample)}
                  {item.sample.period ? ` · period ${item.sample.period}` : ""}
                  {item.sample.measure_key ? ` · counted as “${item.sample.measure_key}”` : ""}
                </p>
                {item.adverse_cases && (
                  <p className="small" data-field="adverse">
                    Adverse cases: {item.adverse_cases}
                  </p>
                )}
                {controlsAmendedNote(item) && (
                  <p className="small" data-field="controls-amended-after-data">
                    {controlsAmendedNote(item)}
                  </p>
                )}
                <p className="small muted" data-field="portability">
                  {item.portability.transferable ? "May transfer. " : "Not shown to transfer. "}
                  {item.portability.limitations}
                </p>
                <div className="row">
                  <button
                    id={`outcome-card-${item.id}`}
                    type="button"
                    className="button button--quiet"
                    onClick={() => void showCard(item.id)}
                  >
                    Mechanism card
                  </button>
                  {item.review_status === "reviewed" && !item.own_notebook && (
                    <button
                      id={`outcome-seed-${item.id}`}
                      type="button"
                      className="button button--quiet"
                      onClick={() => void seed(item.id)}
                    >
                      Test it here
                    </button>
                  )}
                  {item.review_status === "draft" && (
                    <button
                      id={`outcome-review-${item.id}`}
                      type="button"
                      className="button button--quiet"
                      disabled={!reviewer.trim()}
                      onClick={() => void review(item.id)}
                    >
                      Mark reviewed
                    </button>
                  )}
                </div>
                {cards[item.id] && (
                  <div id={`outcome-card-body-${item.id}`} className="small">
                    <p>{cards[item.id].pattern}</p>
                    <ul>
                      {cards[item.id].applicability_questions.map((question) => (
                        <li key={question}>{question}</li>
                      ))}
                    </ul>
                    <p className="muted">
                      Left out: {cards[item.id].redacted.join(", ")}. {cards[item.id].note}
                    </p>
                  </div>
                )}
              </li>
            ))}
          </ul>
          {result && result.pooled.groups.length > 0 && (
            <div id="outcome-pooled">
              <h4>Counted the same way</h4>
              <ul>
                {result.pooled.groups.map((group) => (
                  <li key={group.ids.join("+")}>{pooledLabel(group)}</li>
                ))}
              </ul>
              <p className="small muted">
                Counts are added; rates are never averaged. Results with another definition,
                period, unit or cohort stay separate.
              </p>
            </div>
          )}
          <label className="mini-field" htmlFor="outcome-reviewer">
            <span>Reviewer name (to mark a draft reviewed)</span>
            <input id="outcome-reviewer" value={reviewer} onChange={(event) => setReviewer(event.target.value)} />
          </label>
        </section>

        <section id="outcome-create">
          <h3>Record an outcome from this notebook</h3>
          <p className="hint">
            Write it without prices, buyer or worker names, or a claim of achieved savings; the
            server refuses a pattern that carries one.
          </p>
          <div className="two-up">
            {DRAFT_FIELDS.map(([key, label]) => (
              <label className="mini-field" key={key} htmlFor={`outcome-create-${key}`}>
                <span>{label}</span>
                <input
                  id={`outcome-create-${key}`}
                  value={String(draft[key])}
                  onChange={(event) => setField(key, event.target.value as never)}
                />
              </label>
            ))}
            <label className="mini-field" htmlFor="outcome-create-outcome">
              <span>Result</span>
              <select
                id="outcome-create-outcome"
                value={draft.outcome}
                onChange={(event) => setField("outcome", event.target.value as PatternDraft["outcome"])}
              >
                <option value="failed">failed</option>
                <option value="inconclusive">inconclusive</option>
                <option value="favorable">favorable</option>
              </select>
            </label>
            <label className="mini-field" htmlFor="outcome-create-proof">
              <span>Evidence level</span>
              <select
                id="outcome-create-proof"
                value={draft.proof_level}
                onChange={(event) => setField("proof_level", event.target.value as PatternDraft["proof_level"])}
              >
                <option value="reviewed">reviewed</option>
                <option value="observed">observed</option>
                <option value="inferred">inferred</option>
                <option value="assumed">assumed</option>
              </select>
            </label>
          </div>
          <label className="mini-field" htmlFor="outcome-create-pattern">
            <span>What happened</span>
            <textarea
              id="outcome-create-pattern"
              rows={2}
              value={draft.pattern}
              onChange={(event) => setField("pattern", event.target.value)}
            />
          </label>
          <label className="mini-field" htmlFor="outcome-create-limitations">
            <span>Why it may not transfer</span>
            <textarea
              id="outcome-create-limitations"
              rows={2}
              value={draft.limitations}
              onChange={(event) => setField("limitations", event.target.value)}
            />
          </label>
          <label className="mini-field" htmlFor="outcome-create-adverse_cases">
            <span>Adverse cases</span>
            <textarea
              id="outcome-create-adverse_cases"
              rows={2}
              value={draft.adverse_cases}
              onChange={(event) => setField("adverse_cases", event.target.value)}
            />
          </label>
          <div className="two-up">
            <label className="mini-field" htmlFor="outcome-create-numerator">
              <span>Numerator (cases with the result)</span>
              <input
                id="outcome-create-numerator"
                inputMode="numeric"
                value={draft.numerator}
                onChange={(event) => setField("numerator", event.target.value)}
              />
            </label>
            <label className="mini-field" htmlFor="outcome-create-denominator">
              <span>Denominator (cases counted)</span>
              <input
                id="outcome-create-denominator"
                inputMode="numeric"
                value={draft.denominator}
                onChange={(event) => setField("denominator", event.target.value)}
              />
            </label>
            <label className="mini-field" htmlFor="outcome-create-measure_key">
              <span>Counted as (definition)</span>
              <input
                id="outcome-create-measure_key"
                value={draft.measure_key}
                onChange={(event) => setField("measure_key", event.target.value)}
              />
            </label>
            <label className="mini-field" htmlFor="outcome-create-period">
              <span>Period</span>
              <input
                id="outcome-create-period"
                value={draft.period}
                onChange={(event) => setField("period", event.target.value)}
              />
            </label>
          </div>
          <label className="check" htmlFor="outcome-create-transferable">
            <input
              id="outcome-create-transferable"
              type="checkbox"
              checked={draft.transferable}
              onChange={(event) => setField("transferable", event.target.checked)}
            />{" "}
            The evidence supports transfer to another company
          </label>
          <div className="row">
            <button
              id="outcome-create-submit"
              type="button"
              className="button"
              disabled={busy || !blueprintId}
              onClick={() => void create()}
            >
              Save as a draft pattern
            </button>
          </div>
        </section>

        <section id="value-ledger">
          <h3>Value ledger</h3>
          <p className="hint">
            The cash bridge of one buyer engagement, read from its own records. An invoice is not
            cash, an agreement is not cash, and imputed labour is an assumption. No total can be
            typed here; a cost or an assumption is recorded through the API.
          </p>
          {ledgerError && (
            <p id="value-ledger-error" role="alert" className="error-text">
              {ledgerError}
            </p>
          )}
          {engagements.length === 0 ? (
            <p id="value-ledger-empty" className="hint">
              No buyer engagement in this notebook yet.
            </p>
          ) : (
            <>
              <label className="mini-field" htmlFor="value-ledger-engagement">
                <span>Buyer engagement</span>
                <select
                  id="value-ledger-engagement"
                  value={engagementId}
                  onChange={(event) => {
                    setEngagementId(event.target.value);
                    void loadLedger(event.target.value);
                  }}
                >
                  {engagements.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.id} ({entry.state.replaceAll("_", " ")})
                    </option>
                  ))}
                </select>
              </label>
              {ledger && ledgerView && (
                <div id="value-ledger-bridge">
                  <p
                    className="small"
                    id="value-ledger-synthetic"
                    data-synthetic={ledger.synthetic ? "yes" : "no"}
                  >
                    {ledgerView.synthetic.line}
                  </p>
                  <ul className="log-list">
                    {ledgerView.rows.map((row) => (
                      <li key={row.metric_id} data-metric={row.metric_id} data-status={row.status}>
                        {row.label}: <strong>{row.value}</strong>
                        {row.note ? <span className="small muted"> · {row.note}</span> : null}
                      </li>
                    ))}
                  </ul>
                  <p className="small muted" id="value-ledger-display">
                    {ledger.bridge.display}
                  </p>
                  <p
                    className="small"
                    id="value-ledger-metric-ids"
                    data-metrics={ledgerView.metric_ids.join(",")}
                  >
                    Distinct metric IDs: {ledgerView.metric_ids.join(", ")}
                  </p>
                  {ledger.warnings.map((warning) => (
                    <p key={warning} className="small muted" data-ledger-warning>
                      {warning}
                    </p>
                  ))}
                </div>
              )}
            </>
          )}
        </section>
      </section>
    </div>
  );
}
