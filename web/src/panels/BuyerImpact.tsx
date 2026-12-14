import type { ProbeBoard } from "../domain/probe";
import type { StudioMeta } from "../domain/studio";
import { formatWorkSeconds } from "../domain/telemetry";
import { buyerWorkload } from "../engine/simulate.mjs";
import "../styles/buyerImpact.css";

type Props = { board: ProbeBoard; meta: StudioMeta | null };

/** A local read of requested load. A payment clock, hiring decision, or quote
 * handoff cannot be inferred from the hours a team occupies. */
export function BuyerImpact({ board: { nodes, derived }, meta }: Props) {
  const { routed, routedRun, projection } = derived;
  const staffing = meta?.staffing;
  const team = nodes.find((n) => n.id === staffing?.constraint_id && n.data.family === "constraint");
  const id = team?.data.resourceId ?? team?.id;
  const pools = routed ? routedRun?.result.requested.pools : projection.result?.requested.pools;
  const disputed = nodes.some(({ data }) => ["activeSeconds", "reworkBps", "setupSeconds", "batchSize",
    "requestedUnits", "availableSeconds", "observedCases", "standardCases", "exceptionCases", "missingCases"]
    .some((key) => data.provenance?.[key] === "disputed" ||
      (data[key] != null && data.provenance?.[key] === "unknown")));
  const { extraCover, reworkTicks } = buyerWorkload(
    disputed ? undefined : pools?.find((p) => p.id === id), staffing?.seconds_per_person,
    routed || disputed || !projection.result ? null : projection.scenario,
  );
  const demand = nodes.find((n) => n.data.family === "demand");
  const days = demand?.data.elapsedDays;
  const basis = demand && meta?.confidence[demand.id]?.elapsedDays;
  const quoted = basis?.kind === "quoted" && !!basis.source_id && demand?.data.provenance?.elapsedDays === "observed";
  return (
    <details id="buyer-impact">
      <summary>Buyer impact</summary>
      <dl>
        <div><dt>Extra cover · {team?.data.title || "team"}</dt>
          <dd>{extraCover == null ? "Unknown" : extraCover.toString() +
            (extraCover === 1n ? " person" : " people") + " at " + staffing?.seconds_per_person + " s each"}</dd></div>
        <div><dt>Repeat work · full demand</dt><dd>{reworkTicks == null ? "Unknown" : formatWorkSeconds(reworkTicks)}</dd></div>
        <div><dt>Request to release</dt>
          <dd>{quoted && days != null ? days + (days === 1 ? " day" : " days") + " · quoted" : "Unknown"}</dd></div>
      </dl>
      <p>Coverage models workload, not hires or cash savings. Payment delay and quote speed need their own records.</p>
    </details>
  );
}
