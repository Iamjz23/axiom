import { formatCentsExact } from "../domain/format";
import type { PlanAxis, PlanLimits, PlanTrial } from "../domain/planLimits";
import type { PlanSetback } from "../domain/planProbe";

export type Report = PlanLimits | PlanSetback;
const served = (t: PlanTrial) => t.served == null ? t.completed + " confirmed / " + t.arrived : t.served + "/" + t.arrived;
const time = (n: number | null) => n == null ? "Unknown" : n + " s";
const states = { charged: "charged", withheld: "withheld", deferred: "short", capacity_unknown: "unknown" };
const stop = { held: "held", rejected: "rejected", deferred: "deferred", capacity_unknown: "unresolved", completed: "completed" };

export function candidate(report: Report) {
  const { current } = report;
  if (current.value == null || current.served == null || current.held || current.rejected) return null;
  if ("fault" in report) {
    if (report.fault.kind !== "capacity" && report.fault.kind !== "seconds") return null;
    const t = report.changed;
    return t.served != null && !t.held && !t.rejected && t.value != null && t.value !== current.value ? t : null;
  }
  const { proof, met, miss, target, axis } = report;
  return proof === "certified" && target === current.arrived && met?.value != null && met.value !== current.value &&
    met.served === target && met.arrived === target && !met.held && !met.rejected && !met.capacityUnknown &&
    miss?.served != null && miss.served < target && miss.arrived === target && miss.value != null &&
    miss.value === met.value + (axis.kind === "capacity" ? -1 : 1) && miss.witness?.disposition === "deferred" ? met : null;
}

function Stop({ trial, label, scope }: { trial: PlanTrial; label: (poolId:string) => string; scope: string }) {
  const row = trial.witness;
  if (!row || row.disposition === "completed") return null;
  return <div className="limit-witness">
    <b>{scope} · #{row.ordinal} {stop[row.disposition]}{row.attempt && " · attempt " + row.attempt}</b>
    <span>{time(row.chargedSeconds)} of work kept</span>
    {row.claims.map(c => <span key={c.poolId}>
      {label(c.poolId)}: {time(c.requiredSeconds)} needed · {time(c.remainingSeconds)} left · {states[c.status]}
    </span>)}
    {row.retryStop ? <span>Retry {row.retryStop}. No third attempt.</span>
      : row.claims.length > 1 && <span>No partial charge on this attempt.</span>}
  </div>;
}

export function PlanLimitReport({ report, pool, currency, scenario }: {
  report: Report; pool:(id:string)=>string; currency:string; scenario:string;
}) {
  const { current } = report;
  const trial = "fault" in report ? report.changed : report.met;
  const adverse = "fault" in report;
  const failed = adverse ? report.changed : report.miss ?? current;
  const money = (amount:string|null) => amount == null ? "unknown" : formatCentsExact(BigInt(amount), currency);
  function trialLine(t:PlanTrial, axis:PlanAxis, title:string) {
    return <div className="limit-line"><span>{title} · {time(t.value)} {axis.kind === "seconds" ? "per visit" : "capacity"}</span><b>{served(t)}</b></div>;
  }
  return <>
    {adverse ? <>
      <strong>{scenario}</strong>
      {report.fault.kind === "seconds" || report.fault.kind === "capacity"
        ? <span>{time(current.value)} → {time(report.changed.value)} · {served(current)} → {served(report.changed)}</span>
        : <span>Different rule or outcome · {served(current)} → {served(report.changed)} completed</span>}
      {report.fault.kind==="capacity" && <small data-recipe="retained_floor_v1">Round retained 95% down · retained_floor_v1</small>}
      <span>{failed.deferred} deferred · {failed.held} held · {failed.rejected} rejected
        {failed.capacityUnknown > 0 && " · " + failed.capacityUnknown + " unresolved"}</span>
    </> : <>
      <strong>{report.proof === "certified" ? "Certified in this model" : report.proof === "adjacent"
        ? "Adjacent tests only" : report.proof === "sampled" ? "Sample only" : report.proof === "blocked" ? "Blocked" : "Unknown"}</strong>
      {trialLine(current,report.axis,"Now")}
      {report.met && trialLine(report.met,report.axis,"Meets")}
      {trial && trial.gained != null && trial.lost != null &&
        <span>At {time(trial.value)}: {trial.gained} gained · {trial.lost} lost vs current</span>}
      {report.miss && report.proof !== "blocked" && trialLine(report.miss,report.axis,"Misses")}
      {report.proof !== "certified" && <span>{report.reason}</span>}
    </>}
    <Stop trial={failed} label={pool} scope={adverse ? "Setback" :
      failed === current || failed.value == null ? "Current" : "At " + time(failed.value)} />
    {adverse && trial && trial.gained != null && trial.lost != null &&
      <span>Setback: {trial.gained} gained · {trial.lost} lost vs current</span>}
    {!adverse && report.miss && report.miss.gained != null && report.miss.lost != null &&
      (report.miss.gained > 0 || report.miss.lost > 0) && <span>At {time(report.miss.value)}: {report.miss.gained} gained · {report.miss.lost} lost vs current</span>}
    {!adverse && report.reduced && report.load &&
      <span data-recipe="retained_floor_v1">Capacity −5% from {time(report.load.capacity)} (rounded down) · {time(report.reduced.availableSeconds)} → {served(report.reduced)}
        <small>Round retained 95% down · retained_floor_v1</small></span>}
    {!adverse && report.alternative && <>
      {trialLine(report.alternative.trial, report.alternative.axis, "Instead")}
      <span>{report.alternative.axis.kind === "seconds"
          ? "Could a checklist shorten this step? Time it before relying on the estimate."
          : "Extra capacity instead of faster work. Check staffing and cost."}</span>
    </>}
    <details className="limit-economics">
      <summary>Work and modeled cost</summary>
      <span>Current labour: {money(current.labourCents)}</span>
      {trial && <>
        <span>{adverse ? "Setback" : "At target"} labour: {money(trial.labourCents)}</span>
        <span>Contribution: {money(trial.contributionCents)}</span>
        <span>Selected pool: {time(trial.demandSeconds)} planned · {time(trial.usedSeconds)} confirmed</span>
      </>}
      {!adverse && report.alternative && <span>Alternative labour: {money(report.alternative.trial.labourCents)}</span>}
      <span>No implementation costs or measured savings. Actual approval is separate.</span>
    </details>
    {!adverse && <small>{report.tested.length} values tested · {report.proof === "certified"
      ? "Both sides of the limit replayed. Same cases and rules, not an exhaustive search."
      : report.omitted.toLocaleString("en-CA") + " untested."}</small>}
  </>;
}
