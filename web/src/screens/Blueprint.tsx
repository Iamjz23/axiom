import { useEffect, useMemo, useState } from "react";
import { Board } from "../canvas/Board";
import { formatMinutes, formatMoney, statusLabel } from "../domain/format";
import { projectGraph, type Projection } from "../domain/project";
import type { BoardNode } from "../domain/types";
import { useBlueprint, type Route } from "../state/blueprint";

type Health = { ok: boolean; version: string; mode: string };

export function BlueprintScreen() {
  const title = useBlueprint((state) => state.title);
  const route = useBlueprint((state) => state.route);
  const requestedUnits = useBlueprint((state) => state.requestedUnits);
  const nodes = useBlueprint((state) => state.nodes);
  const edges = useBlueprint((state) => state.edges);
  const selectedId = useBlueprint((state) => state.selectedId);
  const predictOpen = useBlueprint((state) => state.predictOpen);
  const prediction = useBlueprint((state) => state.prediction);
  const setRequestedUnits = useBlueprint((state) => state.setRequestedUnits);
  const setRoute = useBlueprint((state) => state.setRoute);
  const openPredict = useBlueprint((state) => state.openPredict);
  const answerPredict = useBlueprint((state) => state.answerPredict);

  const [health, setHealth] = useState<Health | null>(null);
  const [healthFailed, setHealthFailed] = useState(false);

  useEffect(() => {
    let live = true;
    fetch("/api/health")
      .then((response) => (response.ok ? response.json() : Promise.reject(response.status)))
      .then((body: Health) => {
        if (live) setHealth(body);
      })
      .catch(() => {
        if (live) setHealthFailed(true);
      });
    return () => {
      live = false;
    };
  }, []);

  const projection = useMemo(
    () => projectGraph(nodes, edges, requestedUnits),
    [nodes, edges, requestedUnits],
  );
  const selected = nodes.find((node) => node.id === selectedId) ?? null;
  const masked = predictOpen && prediction === null;

  return (
    <>
      <div className="app-shell">
        <header className="topbar">
        <div className="brand">
          <span className="brand__mark">AXIOM</span>
          <span className="brand__sub">decision notebook</span>
        </div>
        <div className="topbar__title">
          <h1>{title}</h1>
          <span
            className={`chip ${healthFailed ? "chip--offline" : "chip--fixture"}`}
            id="health-version"
          >
            {health ? `${health.mode} · v${health.version}` : healthFailed ? "API offline" : "connecting…"}
          </span>
        </div>
        <button id="print-card" type="button" className="button" onClick={() => window.print()}>
          Print card
        </button>
      </header>

      <main className="workbench">
        <aside className="rail" aria-label="Inputs">
          <section>
            <h2>Inputs</h2>
            <label className="field" htmlFor="orders-slider">
              <span>Compatible orders requested / week</span>
              <output htmlFor="orders-slider" className="field__value">
                {requestedUnits}
              </output>
            </label>
            <input
              id="orders-slider"
              className="slider"
              type="range"
              min={0}
              max={11}
              step={1}
              value={requestedUnits}
              onChange={(event) => setRequestedUnits(Number(event.target.value))}
            />
            <div className="scale" aria-hidden="true">
              {[0, 6, 8, 10].map((mark) => (
                <span key={mark}>{mark}</span>
              ))}
            </div>
          </section>

          <section>
            <h2>Route</h2>
            <div className="segmented" role="group" aria-label="Production route">
              <button
                id="route-individual"
                type="button"
                aria-pressed={route === "individual"}
                onClick={() => setRoute("individual")}
              >
                Individual
              </button>
              <button
                id="route-pooled"
                type="button"
                aria-pressed={route === "pooled"}
                onClick={() => setRoute("pooled")}
              >
                Pooled
              </button>
            </div>
            <p className="hint">
              The route is a hypothesis. Switching it changes the same operator pool, not the
              price or the buyer.
            </p>
          </section>

          <section>
            <h2>Predict</h2>
            {!predictOpen && (
              <button id="predict-button" type="button" className="button button--quiet" onClick={openPredict}>
                Predict the ten-order result
              </button>
            )}
            {predictOpen && (
              <div id="predict-panel" className="predict">
                {prediction === null ? (
                  <>
                    <p>At ten orders, which route can serve all ten?</p>
                    <div className="predict__choices">
                      <button type="button" onClick={() => answerPredict("individual")}>
                        Individual serves ten
                      </button>
                      <button type="button" onClick={() => answerPredict("pooled")}>
                        Pooled serves ten
                      </button>
                      <button type="button" onClick={() => answerPredict("neither")}>
                        Neither serves ten
                      </button>
                    </div>
                  </>
                ) : (
                  <div id="predict-result" role="status">
                    <p className={prediction === "pooled" ? "good" : "warn"}>
                      {prediction === "pooled"
                        ? "Correct."
                        : "Not this time — the cap binds the individual route."}
                    </p>
                    <p>
                      Individual printing needs 12 minutes an order, so ten requests ask for 120
                      of the 100 spare minutes and only eight fit. Pooling needs 8 minutes an
                      order plus one 16-minute setup: ten orders use 96 minutes, <em>if</em> the
                      buyers accept the longer promise.
                    </p>
                  </div>
                )}
              </div>
            )}
          </section>

          <section className="assumptions">
            <h2>Assumptions</h2>
            <ul>
              <li>CAD 48 per approved order.</li>
              <li>100 spare operator minutes this week.</li>
              <li>CAD 45/hour operator time; remake reserve already in materials.</li>
              <li>All amounts synthetic; contribution before unmodeled overhead.</li>
            </ul>
          </section>
        </aside>

        <section className="canvas-column" aria-label="Blueprint canvas">
          <Board />
        </section>

        <aside className="inspector" aria-label="Inspector">
          <h2>Inspector</h2>
          {selected ? (
            <Inspector node={selected} />
          ) : (
            <div className="inspector__empty">
              <p>Select a card to read its inputs, owner and evidence.</p>
              <p className="hint">
                Only the connected serial route enters the arithmetic. Dashed wires carry
                evidence or a pool, never volume.
              </p>
            </div>
          )}
        </aside>
      </main>

      <ScoreBar
        projection={projection}
        route={route}
        requestedUnits={requestedUnits}
        masked={masked}
      />

      </div>

      <PrintSheet
        projection={projection}
        route={route}
        requestedUnits={requestedUnits}
        title={title}
      />
    </>
  );
}

function Inspector({ node }: { node: BoardNode }) {
  const data = node.data;
  const rows: Array<[string, string]> = [];
  if (data.family === "demand") {
    rows.push(["Payer", data.actor ?? "unknown"]);
    rows.push(["Unit", "one approved label order"]);
    rows.push(["Price", formatMoney(data.unitPriceCents, data.currency ?? "CAD")]);
    rows.push(["Period", "one week"]);
  }
  if (data.family === "process") {
    rows.push(["Actor", data.actor ?? "unknown"]);
    rows.push(["Leverage", data.tag ?? "untagged"]);
    rows.push(["Input", data.artifactIn ?? "unknown"]);
    rows.push(["Output", data.artifactOut ?? "unknown"]);
    rows.push(["Owner", data.owner ?? "unknown"]);
    rows.push(["Active", `${formatMinutes((data.activeSeconds ?? 0) * 10_000)} min per order`]);
    rows.push(["Setup", `${formatMinutes((data.setupSeconds ?? 0) * 10_000)} min per batch`]);
    rows.push(["Batch", String(data.batchSize ?? 1)]);
    rows.push(["Rate", `${formatMoney(data.rateCentsPerHour, "CAD")} / hour`]);
    rows.push(["Gates", (data.gates ?? []).map((gate) => `${gate.id}: ${gate.state}`).join(", ") || "none"]);
  }
  if (data.family === "constraint") {
    rows.push(["Pool", data.resourceId ?? "unknown"]);
    rows.push(["Available", `${formatMinutes((data.availableSeconds ?? 0) * 10_000)} min`]);
  }
  if (data.family === "economics") {
    rows.push(["Metric", "weekly contribution"]);
    rows.push(["Currency", data.currency ?? "CAD"]);
    rows.push(["Fixed weekly", formatMoney(data.fixedWeeklyCents, data.currency ?? "CAD")]);
  }
  if (data.family === "evidence") {
    rows.push(["Claim", data.title]);
    rows.push(["Source", data.sourceTitle ?? "unknown"]);
    rows.push(["Review", data.review ?? "assumed"]);
  }
  if (data.family === "action") {
    rows.push(["Action", data.verb ?? "action"]);
    rows.push(["Detail", data.detail ?? "—"]);
  }
  return (
    <div className="inspector__body" data-testid="inspector-body">
      <p className="inspector__family">{data.family}</p>
      <h3>{data.title}</h3>
      {data.detail && <p className="inspector__detail">{data.detail}</p>}
      <dl className="rows">
        {rows.map(([label, value]) => (
          <div key={label} className="row">
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function ScoreBar({
  projection,
  route,
  requestedUnits,
  masked,
}: {
  projection: Projection;
  route: Route;
  requestedUnits: number;
  masked: boolean;
}) {
  const result = projection.result;
  if (!result) {
    return (
      <section className="scorebar scorebar--error" aria-label="Weekly result">
        <strong>No result yet.</strong>{" "}
        {projection.diagnostics.map((diagnostic) => diagnostic.message).join(" ")}
      </section>
    );
  }

  const pool = result.requested.pools.find((candidate) => candidate.id === "operator");
  const availableMinutes = pool?.availableSeconds
    ? formatMinutes(pool.availableSeconds * 10_000)
    : "unknown";
  const usedMinutes = formatMinutes(pool?.usedTicks);
  const feasible = result.feasible;
  const explanation =
    result.requested.status === "blocked"
      ? `At ${requestedUnits} orders this route asks for ${usedMinutes} minutes against ${availableMinutes}; the engine serves ${feasible?.units ?? 0}.`
      : result.requested.status === "unknown"
        ? "A gate or time input is unknown; no feasible quantity is guessed."
        : `The requested load fits in ${availableMinutes} minutes.`;

  return (
    <section className="scorebar" aria-label="Weekly result">
      <div className="scorebar__cell">
        <span className="scorebar__label">Requested</span>
        <strong id="requested-load">
          {masked ? "•••" : `${requestedUnits} orders · ${usedMinutes} of ${availableMinutes} min`}
        </strong>
        <span id="requested-state" className={`badge badge--${result.requested.status}`}>
          {masked ? "hidden" : statusLabel(result.requested.status)}
        </span>
      </div>
      <div className="scorebar__cell">
        <span className="scorebar__label">Feasible</span>
        <strong id="feasible-units">
          {masked ? "•••" : feasible ? `${feasible.units} served` : "unknown"}
        </strong>
        <span id="contribution">
          {masked ? "•••" : formatMoney(feasible?.profitCents ?? null, result.currency)}
        </span>
      </div>
      <div className="scorebar__cell scorebar__cell--note">
        <span className="scorebar__label">{route === "pooled" ? "Pooled route" : "Individual route"}</span>
        <span id="result-note">{masked ? "Predict before revealing the result." : explanation}</span>
      </div>
      {projection.diagnostics.length > 0 && (
        <ul className="scorebar__diagnostics">
          {projection.diagnostics.map((diagnostic) => (
            <li key={`${diagnostic.code}-${diagnostic.message}`}>{diagnostic.message}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

function PrintSheet({
  projection,
  route,
  requestedUnits,
  title,
}: {
  projection: Projection;
  route: Route;
  requestedUnits: number;
  title: string;
}) {
  const result = projection.result;
  const pool = result?.requested.pools.find((candidate) => candidate.id === "operator");
  const feasible = result?.feasible ?? null;
  const used = formatMinutes(pool?.usedTicks);
  const available = pool?.availableSeconds
    ? formatMinutes(pool.availableSeconds * 10_000)
    : "unknown";
  const status = result ? statusLabel(result.requested.status) : "not computed";
  const contribution = formatMoney(feasible?.profitCents ?? null, result?.currency ?? "CAD");
  const today = new Date().toLocaleDateString("en-CA", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });

  return (
    <article className="print-sheet" id="print-sheet" aria-label="Printable interview card">
      <header>
        <p className="print-kicker">AXIOM · interview card · independent practice case</p>
        <h1>{title}</h1>
        <p className="print-meta">{today} · synthetic weekly shop contribution before unmodeled overhead</p>
      </header>

      <section>
        <h2>Decision</h2>
        <p>
          Can the shop quote {requestedUnits} compatible shelf-label orders this week at CAD 48
          each, on the {route} route, without promising a date it cannot keep?
        </p>
      </section>

      <section>
        <h2>What the week asks for</h2>
        <p>
          {requestedUnits} requested · {used} of {available} operator minutes ·{" "}
          <strong>{status}</strong>.
        </p>
      </section>

      <section>
        <h2>What is feasible</h2>
        <p>
          <strong>{feasible ? `${feasible.units} served` : "unknown"}</strong> · {contribution} modeled
          contribution · {formatMinutes(feasible?.pools[0]?.usedTicks)} operator minutes.
        </p>
      </section>

      <section>
        <h2>Assumption and source</h2>
        <p>
          100 spare operator minutes; CAD 45/hour; materials per the training fixture. All inputs
          are synthetic. A source saying approval is required does not establish paid volume.
        </p>
      </section>

      <section>
        <h2>Question for the operator</h2>
        <p>
          How many paid, compatible orders can wait for the pooled cutoff — and would the buyer
          accept delivery up to five business days out?
        </p>
      </section>

      <section>
        <h2>Gap to resolve before quoting</h2>
        <p>
          Paid volume, the buyer&apos;s deadline and the real exception rate are unmeasured here.
          Record one recent order and one refusal before comparing this model with the shop.
        </p>
      </section>
    </article>
  );
}
