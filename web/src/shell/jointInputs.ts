import type { VectorSettings } from "../domain/planUpgrade";
import type { PlanCase } from "../engine/routedPlan.mjs";
import { integer } from "./planInputs";

type Retry = VectorSettings["retryEvents"][number];
export type JointForm = {
  signerSeconds: string; translatorSeconds: string;
  signerCapacity: string | null; translatorCapacity: string | null;
  translatorRate: string | null; approval: VectorSettings["approval"];
  events: Retry[]; choice: number | null; outcome: Retry["secondOutcome"] | "";
};
export type SignedRow = { ordinal:number; id:string };

/** Identity never comes from an input. Picker values are 1-based queue
 * positions; only the original saved cohort supplies the opaque identity. */
export function eventChoices(rows: readonly PlanCase[], missing: "hold" | "exception"): SignedRow[] {
  return rows.flatMap((row,index) => row.second === "exception" &&
    (row.first !== "unknown" || missing !== "hold") ? [{ordinal:index+1,id:row.id}] : []);
}

const str = (n:number|null) => n == null ? null : String(n);
export function jointForm(base: VectorSettings): JointForm {
  return {
    signerCapacity: str(base.signerCapacity), signerSeconds: String(base.signerSeconds),
    translatorCapacity: str(base.translatorCapacity), translatorSeconds: String(base.translatorSeconds),
    translatorRate: str(base.translatorRateCentsPerHour), approval: base.approval,
    events: base.retryEvents, choice: null, outcome: "",
  };
}

export function editRetry(form: JointForm, choice: number | null): JointForm {
  return { ...form, choice, outcome: form.events.find(item => item.ordinal === choice)?.secondOutcome ?? "" };
}

export function stageRetry(form: JointForm, choices: SignedRow[]): JointForm | null {
  const row = choices.find(item => item.ordinal === form.choice);
  if (!form.outcome || !row) return null;
  const event: Retry = { ordinal:row.ordinal, caseId:row.id, trigger:"verification_failed", secondOutcome:form.outcome };
  const events = [...form.events.filter(item => item.ordinal !== row.ordinal),event].sort((a,b)=>a.ordinal-b.ordinal);
  return { ...form, events, choice:null, outcome:"" };
}

export function readJointForm(form: JointForm, base: VectorSettings, choices: SignedRow[]):
  {value: VectorSettings | null; error:string} {
  const invalid = (error:string) => ({ value:null, error });
  if (form.choice !== null) return invalid("Add the retry or cancel it to see the result.");
  const seen = new Set<number>();
  const allowed = new Map(choices.map(row => [row.ordinal, row.id]));
  for (const event of form.events) {
    if (seen.has(event.ordinal) || !allowed.has(event.ordinal) || allowed.get(event.ordinal) !== event.caseId ||
        event.trigger !== "verification_failed" || !["pass","fail","unknown"].includes(event.secondOutcome)) {
      return invalid("These retries no longer match the original cases. Revert before continuing.");
    }
    seen.add(event.ordinal);
  }
  const signerSeconds = integer(form.signerSeconds, 1);
  const translatorSeconds = integer(form.translatorSeconds, 1);
  const signerCapacity = form.signerCapacity == null ? null : integer(form.signerCapacity);
  const translatorCapacity = form.translatorCapacity == null ? null : integer(form.translatorCapacity);
  const translatorRateCentsPerHour = form.translatorRate == null ? null : integer(form.translatorRate);
  if (!signerSeconds || !translatorSeconds || signerSeconds > 86400 || translatorSeconds > 86400)
    return invalid("Both tasks need between 1 and 86,400 whole seconds per attempt.");
  if ((form.signerCapacity != null && signerCapacity == null) ||
      (form.translatorCapacity != null && translatorCapacity == null) ||
      (form.translatorRate != null && translatorRateCentsPerHour == null))
    return invalid("Enter whole, non-negative budgets and rates, or mark them unknown.");
  // Deliberately no field binding for order, pairing, source proofs or role.
  return { value: { ...base, signerSeconds, translatorSeconds, signerCapacity, translatorCapacity,
    translatorRateCentsPerHour, approval:form.approval, retryEvents:form.events }, error:"" };
}
