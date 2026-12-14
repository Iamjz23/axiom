import { useEffect, useRef } from "react";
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
      handle.tabIndex = 0;
      handle.setAttribute("role", "button");
      const handleId = handle.getAttribute("data-handleid");
      if (!handleId) continue;
      const isPending = pending?.nodeId === id && pending.handle === handleId;
      if (isPending) handle.setAttribute("aria-pressed", "true");
      else handle.removeAttribute("aria-pressed");
      handle.classList.toggle("is-pending", isPending);
    }
  }, [family, pending, id]);

  const activatePin = (handleId: string) => {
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
      aria-current={selected ? true : undefined}
      aria-describedby={diffMark ? `card-diff-${id}` : undefined}
      data-family={family}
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
        if (!handleId) return;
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
            style={{ top: "30%" }}
            aria-label={pinName("volume_in")}
          />
          <Handle
            type="source"
            position={Position.Right}
            id="volume_out"
            className="port port--flow"
            style={{ top: "30%" }}
            aria-label={pinName("volume_out")}
          />
          <Handle
            type="target"
            position={Position.Right}
            id="resource_in"
            className="port port--pool"
            style={{ top: "68%" }}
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
            position={Position.Left}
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
        <span className="card__family">{FAMILY_LABEL[family]}</span>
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
    </article>
  );
}
