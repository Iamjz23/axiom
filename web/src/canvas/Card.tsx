import { Handle, Position, type NodeProps } from "@xyflow/react";
import type { BoardNode, CardData, Family, Lens } from "../domain/types";
import { branchCurrency, formatMoney, formatMinutes, pluralUnit, unitNoun } from "../domain/format";
import { resolveVariableCost } from "../domain/variableCost";
import { useBlueprint } from "../state/blueprint";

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
        `${data.standardCases ?? "?"} standard · ${data.exceptionCases ?? "?"} exception`,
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
  return "Decision action";
}

export function CardNode({ id, data, selected }: NodeProps<BoardNode>) {
  const family = data.family;
  const review = data.review ?? "assumed";
  const lens = useBlueprint((state) => state.lens);
  const select = useBlueprint((state) => state.select);
  // The branch contract owns the currency on the canvas too. The selector
  // returns a primitive, so a card re-renders only when the currency changes.
  const currency = useBlueprint((state) => branchCurrency(state.nodes));
  return (
    <article
      className={`card card--${family}${selected ? " is-selected" : ""}`}
      aria-label={`${FAMILY_LABEL[family]}: ${data.title}`}
      aria-current={selected ? true : undefined}
      data-family={family}
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          select(id);
        }
      }}
    >
      {family === "demand" && (
        <>
          <Handle type="source" position={Position.Right} id="volume_out" className="port port--flow" />
          <Handle type="target" position={Position.Left} id="context_in" className="port port--context" style={{ top: "78%" }} />
          <Handle type="source" position={Position.Bottom} id="context_out" className="port port--context" />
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
          />
          <Handle
            type="source"
            position={Position.Right}
            id="standard_out"
            className="port port--flow"
            style={{ top: "28%" }}
          />
          <Handle
            type="source"
            position={Position.Right}
            id="exception_out"
            className="port port--flow"
            style={{ top: "72%" }}
          />
          <Handle type="target" position={Position.Bottom} id="context_in" className="port port--context" />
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
          />
          <Handle type="source" position={Position.Right} id="volume_out" className="port port--flow" style={{ top: "30%" }} />
          <Handle
            type="target"
            position={Position.Right}
            id="resource_in"
            className="port port--pool"
            style={{ top: "68%" }}
          />
          <Handle
            type="target"
            position={Position.Left}
            id="evidence_in"
            className="port port--evidence"
            style={{ top: "74%" }}
          />
          <Handle type="target" position={Position.Bottom} id="action_in" className="port port--action" />
          <Handle type="target" position={Position.Top} id="context_in" className="port port--context" style={{ left: "30%" }} />
          <Handle type="source" position={Position.Top} id="context_out" className="port port--context" style={{ left: "70%" }} />
        </>
      )}
      {family === "constraint" && (
        <>
          <Handle type="source" position={Position.Left} id="resource_out" className="port port--pool" />
          <Handle type="target" position={Position.Bottom} id="context_in" className="port port--context" style={{ left: "35%" }} />
          <Handle type="source" position={Position.Bottom} id="context_out" className="port port--context" style={{ left: "65%" }} />
        </>
      )}
      {family === "economics" && (
        <>
          <Handle type="target" position={Position.Left} id="volume_in" className="port port--flow" />
          <Handle type="target" position={Position.Top} id="context_in" className="port port--context" style={{ left: "35%" }} />
          <Handle type="source" position={Position.Top} id="context_out" className="port port--context" style={{ left: "65%" }} />
        </>
      )}
      {family === "evidence" && (
        <Handle type="source" position={Position.Right} id="evidence_out" className="port port--evidence" />
      )}
      {family === "action" && (
        <Handle type="source" position={Position.Top} id="action_out" className="port port--action" />
      )}

      <header className="card__head">
        <span className="card__family">{FAMILY_LABEL[family]}</span>
        {family === "evidence" && <span className={`badge badge--${review}`}>{review}</span>}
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
