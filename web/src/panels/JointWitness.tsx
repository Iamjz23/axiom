import { claimedPool, dispositionReason, retryLabel } from "../domain/jointWitness";
import type { BoardNode } from "../domain/types";
import type { VectorClaim, VectorTrace } from "../engine/routedPlan.mjs";
import "../styles/jointWitness.css";

const status = {
  completed: "Completed", held: "Held", rejected: "Rejected",
  deferred: "Deferred", capacity_unknown: "Capacity unknown",
};
const note: Record<VectorClaim["status"], string> = {
  charged: "", deferred: "short", withheld: "withheld", capacity_unknown: "unknown",
};
const seconds = (n: number | null) => n === null ? "Unknown" : n.toLocaleString("en-CA") + " s";

/** Render only the attempts the engine reached. In particular, never reveal
 * a configured second result when resources or authorization prevented it. */
export function JointWitness({ row, nodes, masked = false }: {
  row: VectorTrace; nodes: BoardNode[]; masked?: boolean;
}) {
  if (masked) return null;
  const visits = row.visits.filter(v => v.claims.length > 1 || v.attempt === 2 || v.trigger ||
    v.claims.some(c => c.status !== "charged"));
  const retry = visits.find(v => v.attempt === 2);
  const step = visits.at(-1);
  const title = nodes.find(n => n.id === (row.stopNodeId ?? step?.nodeId))?.data.title;
  const work = row.attempts.reduce((sum, c) => sum + c.chargedSeconds, 0);
  const blocked = row.disposition === "deferred";
  const summary = [retry && "Verification failed → " + retryLabel(retry),
    !row.retryStop && dispositionReason(row)].filter(Boolean).join(" · ");
  const showStep = visits.some(v => v.nodeId !== step?.nodeId);
  return (
    <section id="joint-witness" aria-label="Case resource use" aria-live="polite" data-disposition={row.disposition}
      data-retry-stop={row.retryStop ?? undefined}>
      <div className="joint-heading">
        <strong>#{row.ordinal} {status[row.disposition]}</strong>
        {title && <span>{title}</span>}
        <span className="joint-total">{seconds(work)} {blocked ? "kept from earlier work" : "of work confirmed"}</span>
      </div>
      <div className="joint-summary">{summary}</div>
      {visits.length > 0 && (
        <table aria-label="Pool seconds by attempt, before each debit">
          <thead><tr>{retry && <th scope="col">Try</th>}<th scope="col">Pool</th>
            <th scope="col">Need</th><th scope="col">Left before</th><th scope="col">Charged</th></tr></thead>
          {visits.map((visit, i) => (
            <tbody key={i} data-attempt={visit.attempt}>
              {visit.claims.map((claim, j) => (
                <tr key={j} data-claim={claim.status}>
                  {retry && j === 0 && <th className="joint-attempt" scope="rowgroup" rowSpan={visit.claims.length}>
                    {visit.attempt}</th>}
                  <th scope="row">{showStep && nodes.find(n => n.id === visit.nodeId)?.data.title + " · "}
                    {claimedPool(nodes, claim)?.data.title || "Resource"}</th>
                  <td>{seconds(claim.requiredSeconds)}</td>
                  <td>{seconds(claim.remainingSeconds)}</td>
                  <td>{seconds(claim.chargedSeconds)}{note[claim.status] && <span> · {note[claim.status]}</span>}</td>
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      )}
    </section>
  );
}
