import type { PlanSettings } from "../domain/planUpgrade";

type OrderedRow = NonNullable<PlanSettings["secondObserved"]>[number];
export type PlanGroup = { standard: number; exception: number; rows: OrderedRow[] };
export type PlanForm = {
  ss: string; se: string; es: string; ee: string;
  firstExceptionSeconds: string; filingSeconds: string; signerSeconds: string;
  signerCapacity: string | null; signerRateCentsPerHour: string | null;
  approval: PlanSettings["approval"]; reviewer: string; secondOrder: PlanSettings["secondOrder"];
  assignments: Array<OrderedRow["route"] | "">;
};

const text = (value?: number | null) => value == null ? "" : String(value);
export function formForPlan(base: PlanSettings, example: boolean): PlanForm {
  // Only the opt-in, newly imported AP example has a declared overlap.
  const pair = example ? { ss: 7, se: 1, es: 1, ee: 1 } : base.jointCounts;
  return {
    ss: text(pair?.ss), se: text(pair?.se), es: text(pair?.es), ee: text(pair?.ee),
    firstExceptionSeconds: example ? "330" : text(base.firstExceptionSeconds),
    filingSeconds: example ? "15" : text(base.filingSeconds),
    signerSeconds: example ? "60" : text(base.signerSeconds),
    signerCapacity: example ? "60" : text(base.signerCapacity) || null,
    signerRateCentsPerHour: example ? "4200" : text(base.signerRateCentsPerHour) || null,
    approval: example ? "unknown" : base.approval,
    reviewer: example ? "AP reviewer" : base.reviewer,
    secondOrder: example ? "standard_first" : base.secondOrder,
    assignments: base.secondObserved?.map(row => row.route) ?? [],
  };
}

export function integer(raw: string, min = 0): number | null {
  if (!/^(0|[1-9]\d*)$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= min ? value : null;
}

function paired(form: PlanForm, group: PlanGroup) {
  const ss = integer(form.ss), se = integer(form.se), es = integer(form.es), ee = integer(form.ee);
  if (ss == null || se == null || es == null || ee == null || ss + se !== group.standard ||
      es + ee !== group.exception || group.rows.length) return null;
  return { ss, se, es, ee };
}

export function boundedOverlap(form: PlanForm, group: PlanGroup) {
  const counts = paired(form, group);
  if (!counts) return null;
  const signatures = counts.se + counts.ee;
  return { min: Math.max(0, signatures - group.standard), max: Math.min(group.exception, signatures) };
}

/** Vary only the intersection, keeping both user-entered margins fixed. */
export function editOverlap(form: PlanForm, group: PlanGroup, both: number): PlanForm {
  const bounds = boundedOverlap(form, group);
  if (!bounds || !Number.isInteger(both) || both < bounds.min || both > bounds.max) return form;
  const se = Number(form.se) + Number(form.ee) - both;
  return { ...form, ee: text(both), se: text(se), ss: text(group.standard - se), es: text(group.exception - both) };
}

export function readPlanForm(form: PlanForm, group: PlanGroup, base: PlanSettings):
  { value: PlanSettings | null; error: string } {
  const invalid = (error: string) => ({ value: null, error });
  const jointCounts = paired(form, group);
  let secondObserved: OrderedRow[] | undefined;
  if (base.secondOrder === "observed") {
    if (!group.rows.length || form.assignments.length !== group.rows.length)
      return invalid("Classify every case in its original order. Choose Unknown if the record is missing.");
    secondObserved = [];
    for (const [index, row] of group.rows.entries()) {
      const route = form.assignments[index];
      if (!route || !["standard","exception","unknown"].includes(route)) return invalid("Choose an outcome for case #" + (index + 1) + ".");
      const original = base.secondObserved?.[index];
      if (original && (original.id !== row.id || original.route !== route)) return invalid("Stored classifications cannot be changed.");
      secondObserved.push(original ?? { id: row.id, route });
    }
  } else if (!jointCounts) {
    return invalid("Enter all four case counts, including zeros. Rows must total " +
      group.standard + " and " + group.exception + " in that order.");
  }
  const firstExceptionSeconds = integer(form.firstExceptionSeconds, 1);
  const filingSeconds = integer(form.filingSeconds, 1);
  const signerSeconds = integer(form.signerSeconds, 1);
  const signerCapacity = form.signerCapacity == null ? null : integer(form.signerCapacity);
  const signerRateCentsPerHour = form.signerRateCentsPerHour == null ? null : integer(form.signerRateCentsPerHour);
  if (firstExceptionSeconds == null || filingSeconds == null || signerSeconds == null)
    return invalid("Enter whole, positive seconds for each task.");
  if ((form.signerCapacity != null && signerCapacity == null) ||
      (form.signerRateCentsPerHour != null && signerRateCentsPerHour == null))
    return invalid("Enter a whole, non-negative value or mark it unknown.");
  if (!form.reviewer.trim()) return invalid("Name the review role. This does not give permission.");
  return { value: {
    firstExceptionSeconds, filingSeconds, signerSeconds, signerCapacity, signerRateCentsPerHour,
    jointCounts, ...(secondObserved ? {secondObserved} : {}), secondOrder: form.secondOrder,
    reviewer: form.reviewer.trim(), approval: form.approval,
  }, error: "" };
}
