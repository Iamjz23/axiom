import { Handle, Position, type NodeProps } from "@xyflow/react";
import type { BoardNode, CardData, Family } from "../domain/types";
import { formatMoney, formatMinutes } from "../domain/format";

const FAMILY_LABEL: Record<Family, string> = {
  demand: "Demand",
  process: "Process",
  constraint: "Constraint",
  economics: "Economics",
  evidence: "Evidence",
  action: "Action",
};

function metrics(data: CardData): string[] {
  switch (data.family) {
    case "demand": {
      const units = data.requestedUnits ?? 0;
      return [
        `${units} order${units === 1 ? "" : "s"} / week`,
        `${formatMoney(data.unitPriceCents, data.currency ?? "CAD")} per order`,
      ];
    }
    case "process":
      return [
        `${formatMinutes((data.activeSeconds ?? 0) * 10_000)} min active`,
        data.batchSize && data.batchSize > 1 ? `batch of ${data.batchSize}` : "one per run",
        `${formatMoney(data.unitCents, "CAD")} materials`,
      ];
    case "constraint":
      return [`${formatMinutes((data.availableSeconds ?? 0) * 10_000)} min available`];
    case "economics":
      return [`fixed ${formatMoney(data.fixedWeeklyCents, data.currency ?? "CAD")} / week`];
    case "evidence":
      return [data.quote ? `“${data.quote}”` : "No quote attached"];
    case "action":
      return [data.detail ?? "A local action on this route"];
    default:
      return [];
  }
}

export function CardNode({ data, selected }: NodeProps<BoardNode>) {
  const family = data.family;
  const review = data.review ?? "assumed";
  return (
    <article
      className={`card card--${family}${selected ? " is-selected" : ""}`}
      aria-label={`${FAMILY_LABEL[family]}: ${data.title}`}
      data-family={family}
    >
      {family === "demand" && (
        <Handle type="source" position={Position.Right} id="volume_out" className="port port--flow" />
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
        </>
      )}
      {family === "constraint" && (
        <Handle type="source" position={Position.Left} id="resource_out" className="port port--pool" />
      )}
      {family === "economics" && (
        <Handle type="target" position={Position.Left} id="volume_in" className="port port--flow" />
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
      <dl className="card__metrics">
        {metrics(data).map((line) => (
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
