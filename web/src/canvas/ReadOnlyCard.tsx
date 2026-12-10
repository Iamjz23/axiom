import type { NodeProps } from "@xyflow/react";
import type { BoardNode, CardData, Family } from "../domain/types";
import { formatMoney, formatMinutes, pluralUnit, unitNoun } from "../domain/format";

/**
 * W5c.1: a read-only card. The baseline beside the trial and the ghost of a card
 * the trial removed are both this component: no handles, no store actions, no
 * selection, and a role that cannot be confused with an editable card.
 */

const FAMILY_LABEL: Record<Family, string> = {
  demand: "Demand",
  process: "Process",
  constraint: "Constraint",
  decision: "Split",
  economics: "Economics",
  evidence: "Evidence",
  action: "Action",
};

function linesOf(data: CardData): string[] {
  const currency = data.currency ?? "CAD";
  switch (data.family) {
    case "demand":
      return [
        typeof data.requestedUnits === "number"
          ? `${data.requestedUnits} ${pluralUnit(unitNoun(data.unitLabel))} / week`
          : "requested volume unknown",
        `${formatMoney(data.unitPriceCents, currency)} per ${unitNoun(data.unitLabel)}`,
      ];
    case "process":
      return [
        typeof data.activeSeconds === "number"
          ? `${formatMinutes(data.activeSeconds * 10_000)} active`
          : "active time unknown",
        data.resourceId ? `pool ${data.resourceId}` : "no pool",
      ];
    case "constraint":
      return [
        typeof data.availableSeconds === "number"
          ? `${formatMinutes(data.availableSeconds * 10_000)} available`
          : "capacity unknown",
      ];
    case "decision":
      return [
        `${data.standardCases ?? "?"} standard · ${data.exceptionCases ?? "?"} exception` +
          (data.missingCases ? ` · ${data.missingCases} unclassified` : ""),
      ];
    case "economics":
      return [data.perspective ? `${data.perspective} perspective` : "no perspective"];
    case "evidence":
      return [data.review ?? "assumed"];
    case "action":
      return [data.detail ?? "action"];
    default:
      return [];
  }
}

export function ReadOnlyCard({ id, data }: NodeProps<BoardNode>) {
  const internal = data as CardData & { __ghost?: boolean; __diffFields?: string[] };
  const ghost = internal.__ghost === true;
  return (
    <div
      className={`readonly-card readonly-card--${data.family}${ghost ? " readonly-card--ghost" : ""}`}
      role="note"
      aria-label={`${ghost ? "Removed" : "Baseline"} ${FAMILY_LABEL[data.family]}: ${data.title}`}
      data-readonly-id={id}
      data-ghost={ghost ? "true" : undefined}
    >
      <span className="readonly-card__head">
        <span className="readonly-card__family">{FAMILY_LABEL[data.family]}</span>
        {ghost ? (
          <span className="readonly-card__badge" data-ghost-badge="removed">
            Removed
          </span>
        ) : (
          <span className="readonly-card__badge">Baseline</span>
        )}
      </span>
      <strong className="readonly-card__title">{data.title}</strong>
      {linesOf(data).map((line) => (
        <span key={line} className="readonly-card__line">
          {line}
        </span>
      ))}
    </div>
  );
}
