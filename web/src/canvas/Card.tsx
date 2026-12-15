import { useContext, useEffect, useRef, useState } from "react";
import { LiveContext } from "./liveBoard";
import { LiveFace } from "./LiveFace";
import { Icon } from "../shell/StudioChrome";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import type { BoardNode, CardData, Family, Lens } from "../domain/types";
import type { DiffMark } from "../domain/diff";
import { branchCurrency, formatMoney, formatMinutes, pluralUnit, unitNoun } from "../domain/format";
import { handleNamesFor, pinInfo, pinLabel } from "../domain/connections";
import { resolveVariableCost } from "../domain/variableCost";
import { useBlueprint } from "../state/blueprint";
import { useWorkspace } from "../state/workspace";

const FAMILY_LABEL: Record<Family, string> = {
  demand: "Demand",
  process: "Process",
  constraint: "Constraint",
  decision: "Split",
  economics: "Economics",
  evidence: "Evidence",
  action: "Action",
};

// Geometry mirrors function: input tray, process, shared pool, fork, output.
const glyphs: Record<Family,string> = {
  demand: "M3 12h12m-5-5 5 5-5 5M4 7V3h16v18H4v-4",
  process: "M4 5h16v14H4ZM1 12h3m16 0h3M9 10l3 2-3 2m5 0h2",
  constraint: "M3 6h18M3 12h11M3 18h15M18 9v6",
  decision: "M2 12h5c5 0 4-7 9-7h5m-4-3 4 3-4 3M7 12c5 0 4 7 9 7h5m-4-3 4 3-4 3",
  economics: "M3 20h18M5 16v-5m6 5V7m6 9V3",
  evidence: "M5 3h10l4 4v14H5ZM9 10h6m-6 4h6m-6 4h3",
  action: "M14 2 5 14h6l-1 8 9-13h-6Z",
};

function metrics(data: CardData, currency: "CAD" | "USD"): string[] {
  switch (data.family) {
    case "demand": {
      const units = data.requestedUnits;
      const unit = unitNoun(data.unitLabel);
      return [
        typeof units === "number"
          ? `${units} ${pluralUnit(unit)} / week`
          : "requested volume unknown",
        `${formatMoney(data.unitPriceCents, currency)} per ${unit}`,
      ];
    }
    case "process":
      return [
        typeof data.activeSeconds === "number"
          ? `${formatMinutes(data.activeSeconds * 10_000)} min active`
          : "active time unknown",
        data.batchSize && data.batchSize > 1 ? `batch of ${data.batchSize}` : "one per run",
        `${formatMoney(data.unitCents, currency)} materials`,
        typeof data.setupCents === "number" && data.setupCents > 0
          ? `${formatMoney(data.setupCents, currency)} / batch setup`
          : "",
      ].filter(Boolean);
    case "decision":
      return [
        `${data.standardCases ?? "?"} standard · ${data.exceptionCases ?? "?"} exception` +
          (data.missingCases ? ` · ${data.missingCases} unclassified` : ""),
        `on ${data.attribute || "an unnamed attribute"} = ${data.standardWhen || "?"}`,
      ];
    case "constraint":
      return [
        typeof data.availableSeconds === "number"
          ? `${formatMinutes(data.availableSeconds * 10_000)} min available`
          : "capacity unknown",
      ];
    case "economics": {
      const charge = resolveVariableCost(data);
      return [
        data.fixedWeeklyCents === null || data.fixedWeeklyCents === undefined
          ? "fixed cost unknown"
          : `fixed ${formatMoney(data.fixedWeeklyCents, currency)} / week`,
        charge.basis === "known"
          ? `${formatMoney(charge.cents, currency)} / ${unitNoun(data.unitLabel)} variable`
          : charge.basis === "unknown"
            ? "per-unit cost unknown"
            : charge.basis === "legacy_unspecified"
              ? "per-unit cost not stated"
              : "",
      ].filter(Boolean);
    }
    case "evidence":
      return [data.quote ? `“${data.quote}”` : "No quote attached"];
    case "action":
      return [data.detail ?? "A local action on this route"];
    default:
      return [];
  }
}

function lensLine(data: CardData, lens: Lens): string {
  if (lens === "role") {
    if (data.family === "demand") return `Buyer: ${data.actor ?? "unknown"}`;
    if (data.family === "process") return `Owner: ${data.owner || data.actor || "unknown"}`;
    if (data.family === "constraint") return `Pool: ${data.resourceLabel ?? data.resourceId ?? "unknown"}`;
    if (data.family === "economics") return `Perspective: ${data.perspective ?? "shop"}`;
    if (data.family === "evidence") return `Reviewer decision: ${data.review ?? "assumed"}`;
    if (data.family === "decision") return `Attribute: ${data.attribute ?? "triage rule"}`;
    return "Accountable action";
  }
  if (lens === "workflow") {
    if (data.family === "demand") return "Trigger: a compatible request arrives";
    if (data.family === "process") {
      return `${data.artifactIn || "unknown input"} → ${data.artifactOut || "unknown output"}`;
    }
    if (data.family === "constraint") return "Scarce time shared across steps";
    if (data.family === "economics") return "Accepted outcome, measured weekly";
    if (data.family === "evidence") return "Attached to a specific claim";
    if (data.family === "decision") {
      return data.observedCases?.length
        ? `${data.observedCases.length} observed cases (list order)`
        : `${data.standardCases ?? "?"} standard · ${data.exceptionCases ?? "?"} exception`;
    }
    return "Intervention on the route";
  }
  if (data.family === "demand") {
    return `${data.actor ?? "unknown payer"} pays ${formatMoney(data.unitPriceCents, data.currency ?? "CAD")}`;
  }
  if (data.family === "process") {
    return `${data.tag ?? "untagged"} · earns ${data.artifactOut || "the output"}`;
  }
  if (data.family === "constraint") {
    return typeof data.availableSeconds === "number"
      ? `${formatMinutes(data.availableSeconds * 10_000)} minutes available`
      : "capacity unknown";
  }
  if (data.family === "economics") return `Payer perspective: ${data.perspective ?? "shop"}`;
  if (data.family === "evidence") return `Claim status: ${data.review ?? "assumed"}`;
  if (data.family === "decision") return `Missing attribute: ${data.missing ?? "hold"}`;
  return "Decision action";
}

export function CardNode({ id, data, selected }: NodeProps<BoardNode>) {
  const family = data.family;
  const live = useContext(LiveContext);
  const signal = live?.nodes.get(id);
  const tools = live && !live.masked ? live.tools : null;
  const path = tools?.path;
  const prior = tools?.lane?.targetId === id ? tools.lane.seconds : null;
  const fault = path?.rootIds.includes(id);
  const jam = path?.jamId === id;
  const loss = path?.lossId === id;
  const marker = [fault && "Fault", jam && "Jam", loss && "Loss"].filter(Boolean).join(" · ");
  const flags = !tools?.reviewing && tools?.diagnosis.flags.get(id);
  const trace = live?.trace;
  // In a serial workflow the pool feeds all its steps from a separate lane.
  // Keep its pins off the horizontal work channel; pin IDs stay canonical.
  const serial = !!live && !live.routed;
  const traced = trace?.nodeId === id ? "current" : (trace?.poolNodeId === id || trace?.poolNodeIds?.includes(id)) ? "resource"
    : trace?.visitedNodeIds.includes(id) ? "past" : trace?.dependentNodeIds?.includes(id) ? "dependent" : undefined;
  const [hint, setHint] = useState(false);
  // W5c.1: the canvas marks a card the trial added or changed. It is a reading,
  // injected on the drawn node only; it never enters the saved card data.
  const diffMark = (data as CardData & { __diff?: DiffMark }).__diff;
  const review = data.review ?? "assumed";
  const articleRef = useRef<HTMLElement | null>(null);
  const pointerStart = useRef<{ handle: string; x: number; y: number } | null>(null);
  const pending = useWorkspace((state) => state.pendingConnection);
  const startPending = useWorkspace((state) => state.startPendingConnection);
  const connectPins = useBlueprint((state) => state.connectPins);
  const announce = useWorkspace((state) => state.setPendingAnnouncement);
  const lens = useBlueprint((state) => state.lens);
  const select = useBlueprint((state) => state.select);
  // The branch contract owns the currency on the canvas too. The selector
  // returns a primitive, so a card re-renders only when the currency changes.
  const currency = useBlueprint((state) => branchCurrency(state.nodes));
  const sourceScope = useBlueprint((state) =>
    data.family === "evidence" && data.sourceId
      ? state.sources.find((item) => item.id === data.sourceId)?.share_scope ?? null
      : null,
  );
  // Every pin is named by its relation and, when a wire already reaches it, by
  // the card at the other end (W4c). The map holds a stable object per card, so
  // a drag does not re-render every card to rename a pin.
  const wiredPins = useBlueprint((state) => handleNamesFor(state.nodes, state.edges, id));
  const pinName = (handleId: string) => wiredPins[handleId] ?? pinLabel(handleId, null) ?? handleId;
  const announceSelection = useWorkspace((state) => state.setPendingAnnouncement);

  // W5a: Handles are real keyboard stops. React Flow renders them as divs and
  // does not name the Tab order for us, so the card marks them after each
  // render; the click and key handlers below are the same gesture.
  useEffect(() => {
    const card = articleRef.current;
    if (!card) return;
    for (const handle of card.querySelectorAll<HTMLElement>(".react-flow__handle")) {
      handle.tabIndex = tools?.reviewing ? -1 : 0;
      if (tools?.reviewing) handle.setAttribute("aria-disabled", "true");
      else handle.removeAttribute("aria-disabled");
      handle.setAttribute("role", "button");
      const handleId = handle.getAttribute("data-handleid");
      if (!handleId) continue;
      const isPending = pending?.nodeId === id && pending.handle === handleId;
      if (isPending) handle.setAttribute("aria-pressed", "true");
      else handle.removeAttribute("aria-pressed");
      handle.classList.toggle("is-pending", isPending);
    }
  }, [family, pending, id, tools?.reviewing]);

  const activatePin = (handleId: string) => {
    if (tools?.reviewing) { announce("Close the preview before changing connections."); return; }
    if (live?.sandbox) { announce("Save this variant or revert before changing connections."); return; }
    const info = pinInfo(handleId);
    if (!info) return;
    const pin = {
      nodeId: id,
      handle: handleId,
      title: data.title,
      relation: info.relation,
      direction: info.direction,
    };
    const current = useWorkspace.getState().pendingConnection;
    if (!current) {
      startPending(pin);
      announce(
        `Connecting from “${data.title}” (${pinName(handleId)}). Choose a target pin, or press Escape to cancel.`,
      );
      return;
    }
    if (current.nodeId === id && current.handle === handleId) {
      useWorkspace.getState().clearPendingConnection();
      announce("Connection cancelled. Nothing was saved.");
      return;
    }
    connectPins(current, pin);
  };

  const handleAt = (target: EventTarget | null): HTMLElement | null =>
    target instanceof Element ? target.closest<HTMLElement>(".react-flow__handle") : null;
  return (
    <article
      ref={articleRef}
      className={`card card--${family}${selected ? " is-selected" : ""}${diffMark ? ` card--diff-${diffMark.status}` : ""}`}
      aria-label={`${FAMILY_LABEL[family]}: ${data.title}`}
      aria-current={selected || tools?.inspected === id ? true : undefined}
      aria-keyshortcuts={tools?.inspectPlan ? "Enter Space" : undefined}
      data-plan-inspect={tools?.inspectPlan ? true : undefined}
      title={tools?.inspectPlan ? "Show this card’s setting or case details" : undefined}
      aria-describedby={diffMark ? `card-diff-${id}` : undefined}
      data-family={family}
      data-live={signal ? "true" : undefined}
      data-load={signal?.pool?.state}
      data-resource-breakdown={signal?.resourceBreakdown || undefined}
      data-private={signal?.private || undefined}
      data-modified={signal?.modified || undefined}
      data-trace={traced}
      data-diagnosed={tools?.inspected === id || undefined}
      data-ghost-old={prior != null || undefined}
      data-probe-target={tools?.target === id || undefined}
      data-probe-path={path?.nodeIds.includes(id) || undefined}
      data-probe-root={fault || undefined}
      data-probe-jam={jam || undefined}
      data-probe-loss={loss || undefined}
      data-diff-status={diffMark ? diffMark.status : undefined}
      tabIndex={0}
      onPointerDown={(event) => {
        const handle = handleAt(event.target);
        const handleId = handle?.getAttribute("data-handleid");
        if (handleId) {
          pointerStart.current = { handle: handleId, x: event.clientX, y: event.clientY };
        }
      }}
      onClick={(event) => {
        const handle = handleAt(event.target);
        const handleId = handle?.getAttribute("data-handleid");
        if (!handleId) {
          if (tools?.inspectPlan) {
            event.stopPropagation();
            tools.inspectPlan(id);
          }
          return;
        }
        event.stopPropagation();
        const start = pointerStart.current;
        pointerStart.current = null;
        // A drag connection ends on the target, not on this card; ignore the
        // synthetic click that follows a real drag.
        if (start && start.handle === handleId && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6) {
          return;
        }
        activatePin(handleId);
      }}
      onKeyDown={(event) => {
        if (event.target instanceof Element && event.target.closest("[data-live-input]")) return;
        if (tools?.reviewing) {
          if (event.target === event.currentTarget && tools.inspectPlan &&
              (event.key === "Enter" || event.key === " ")) {
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) tools.inspectPlan(id);
          }
          return;
        }
        const handle = handleAt(event.target);
        const handleId = handle?.getAttribute("data-handleid");
        if (handle && handleId) {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            event.stopPropagation();
            activatePin(handleId);
          }
          return;
        }
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          select(id);
          // An <article> is announced by nothing when the selection changes, so
          // the workspace live region says it once: no result message rides
          // along, because selecting a card computes nothing (W4c).
          announceSelection(
            `Selected ${FAMILY_LABEL[family]}: ${data.title}. Inspector shows its inputs.`,
          );
        }
      }}
    >
      {family === "demand" && (
        <>
          <Handle
            type="source"
            position={Position.Right}
            id="volume_out"
            className="port port--flow"
            aria-label={pinName("volume_out")}
          />
          <Handle
            type="target"
            position={Position.Left}
            id="context_in"
            className="port port--context"
            style={{ top: "78%" }}
            aria-label={pinName("context_in")}
          />
          <Handle
            type="source"
            position={Position.Bottom}
            id="context_out"
            className="port port--context"
            aria-label={pinName("context_out")}
          />
        </>
      )}
      {family === "decision" && (
        <>
          <Handle
            type="target"
            position={Position.Left}
            id="volume_in"
            className="port port--flow"
            style={{ top: "45%" }}
            aria-label={pinName("volume_in")}
          />
          <Handle
            type="source"
            position={Position.Right}
            id="standard_out"
            className="port port--flow"
            style={{ top: "28%" }}
            aria-label={pinName("standard_out")}
          />
          <Handle
            type="source"
            position={Position.Right}
            id="exception_out"
            className="port port--flow"
            style={{ top: "72%" }}
            aria-label={pinName("exception_out")}
          />
          <Handle
            type="target"
            position={Position.Bottom}
            id="context_in"
            className="port port--context"
            aria-label={pinName("context_in")}
          />
        </>
      )}
      {family === "process" && (
        <>
          <Handle
            type="target"
            position={Position.Left}
            id="volume_in"
            className="port port--flow"
            style={serial ? undefined : { top: "30%" }}
            aria-label={pinName("volume_in")}
          />
          <Handle
            type="source"
            position={Position.Right}
            id="volume_out"
            className="port port--flow"
            style={serial ? undefined : { top: "30%" }}
            aria-label={pinName("volume_out")}
          />
          <Handle
            type="target"
            position={serial ? Position.Bottom : Position.Right}
            id="resource_in"
            className="port port--pool"
            style={serial ? undefined : { top: "68%" }}
            aria-label={pinName("resource_in")}
          />
          <Handle
            type="target"
            position={Position.Left}
            id="evidence_in"
            className="port port--evidence"
            style={{ top: "74%" }}
            aria-label={pinName("evidence_in")}
          />
          <Handle
            type="target"
            position={Position.Bottom}
            id="action_in"
            className="port port--action"
            style={serial ? { left: "78%" } : undefined}
            aria-label={pinName("action_in")}
          />
          <Handle
            type="target"
            position={Position.Top}
            id="context_in"
            className="port port--context"
            style={{ left: "30%" }}
            aria-label={pinName("context_in")}
          />
          <Handle
            type="source"
            position={Position.Top}
            id="context_out"
            className="port port--context"
            style={{ left: "70%" }}
            aria-label={pinName("context_out")}
          />
        </>
      )}
      {family === "constraint" && (
        <>
          <Handle
            type="source"
            position={serial ? Position.Top : Position.Left}
            id="resource_out"
            className="port port--pool"
            aria-label={pinName("resource_out")}
          />
          <Handle
            type="target"
            position={Position.Bottom}
            id="context_in"
            className="port port--context"
            style={{ left: "35%" }}
            aria-label={pinName("context_in")}
          />
          <Handle
            type="source"
            position={Position.Bottom}
            id="context_out"
            className="port port--context"
            style={{ left: "65%" }}
            aria-label={pinName("context_out")}
          />
        </>
      )}
      {family === "economics" && (
        <>
          <Handle
            type="target"
            position={Position.Left}
            id="volume_in"
            className="port port--flow"
            aria-label={pinName("volume_in")}
          />
          <Handle
            type="target"
            position={Position.Top}
            id="context_in"
            className="port port--context"
            style={{ left: "35%" }}
            aria-label={pinName("context_in")}
          />
          <Handle
            type="source"
            position={Position.Top}
            id="context_out"
            className="port port--context"
            style={{ left: "65%" }}
            aria-label={pinName("context_out")}
          />
        </>
      )}
      {family === "evidence" && (
        <Handle
          type="source"
          position={Position.Right}
          id="evidence_out"
          className="port port--evidence"
          aria-label={pinName("evidence_out")}
        />
      )}
      {family === "action" && (
        <Handle
          type="source"
          position={Position.Top}
          id="action_out"
          className="port port--action"
          aria-label={pinName("action_out")}
        />
      )}

      <header className="card__head">
        <span className="card__family">
          {signal && <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={glyphs[family]} /></svg>}
          {FAMILY_LABEL[family]}
        </span>
        {signal?.private && <span className="live-private" title="Private">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <rect x="3" y="7" width="10" height="7" rx="2" /><path d="M5 7V5a3 3 0 0 1 6 0v2"/>
          </svg><span className="sr-only">Private</span>
        </span>}
        {signal?.modified && <span className="live-modified" title="Modified"><span className="sr-only">Modified</span></span>}
        {prior == null && signal?.pool && <span className="live-health-dot" title={signal.pool.state} aria-label={"Pool: " + signal.pool.state} />}
        {marker && <span className="probe-marker">{marker}</span>}
        {tools && !tools.synthesizing && <span className="node-instruments nodrag nopan" data-live-input=""
          onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}>
          {flags && flags.length > 0 && <button type="button" className="xray-node" id={"xray-node-" + id}
            aria-label={"X-Ray: " + data.title + ", " + flags.length + " flagged"}
            title={flags.map((item) => item.title).join(" · ")}
            onClick={() => tools.discover(id, "xray-node-" + id)}>
            <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true">
              <path d="M10 2 19 18H1ZM10 7v5m0 2v1"/>
            </svg>
          </button>}
          {!tools.reviewing && <span className="live-hint" onMouseLeave={() => setHint(false)}>
            <button id={"discover-" + id} type="button" aria-label={"Why keep " + data.title + "?"}
              aria-describedby={hint && signal?.why ? "why-" + id : undefined}
              onMouseEnter={() => setHint(true)} onClick={() => tools.discover(id, "discover-" + id)}
              onFocus={() => setHint(true)} onBlur={() => setHint(false)}
              onKeyDown={(e) => { if (e.key === "Escape") setHint(false); }}>?</button>
            {hint && signal?.why && signal.tax && <span id={"why-" + id} role="tooltip">
              <b>Why insiders keep it</b>{signal.why}<b>Hidden tax</b>{signal.tax}
            </span>}
          </span>}
          {family === "process" && !tools.reviewing && <button type="button"
            className="node-probe node-synthesize" id={"synthesize-" + id}
            disabled={!tools.canSynthesize || !data.activeSeconds || data.activeSeconds < 2}
            aria-label={"Synthesize alternatives for " + data.title}
            title={!tools.canSynthesize ? "Save the model before comparing alternatives." : "Synthesize modeled alternatives"}
            onClick={() => tools.synthesize(id)}>
            <Icon name="synthesize" /><span>Synthesize</span>
          </button>}
          {tools.canProbe(id) && <button type="button" className="node-probe" id={"probe-node-" + id}
            data-probe-node={id} aria-pressed={tools.target === id} aria-label={"Probe " + data.title}
            title={"Probe " + data.title} onClick={() => tools.probe(id)}>
            <Icon name="probe" /><span>Probe</span>
          </button>}
        </span>}
        {diffMark && (
          <span
            id={`card-diff-${id}`}
            className={`card__diff card__diff--${diffMark.status}`}
            data-diff-status={diffMark.status}
            data-diff-fields={(diffMark.fields ?? []).join(",")}
            title={diffMark.fields?.length ? `Fields changed: ${diffMark.fields.join(", ")}` : undefined}
          >
            {diffMark.status === "added"
              ? "Added"
              : `Changed${diffMark.fields?.length ? ` · ${diffMark.fields.length}` : ""}`}
          </span>
        )}
        {family === "evidence" && (
          <>
            {sourceScope && (
              <span className="chip" data-share-scope={sourceScope}>
                {sourceScope}
              </span>
            )}
            <span className={`badge badge--${review}`}>{review}</span>
          </>
        )}
      </header>
      <h3 className="card__title">{data.title}</h3>
      {prior != null ? <p className="ghost-old-value">Before · {prior} s / case</p>
        : signal && live && (signal.control || signal.metric || live.masked)
        ? <LiveFace id={id} title={data.title} signal={signal} disabled={live.disabled} masked={live.masked} />
        : <>
      {data.subtitle && <p className="card__subtitle">{data.subtitle}</p>}
      <p className="card__lens">{lensLine(data, lens)}</p>
      <dl className="card__metrics">
        {metrics(data, currency).map((line) => (
          <div key={line} className="card__metric">
            {line}
          </div>
        ))}
      </dl>
      {(data.actor || data.tag) && (
        <footer className="card__foot">
          {data.actor && <span>{data.actor}</span>}
          {data.tag && <span className="tag">{data.tag}</span>}
        </footer>
      )}
      </>}
    </article>
  );
}
