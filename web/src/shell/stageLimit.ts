import { integer, type PlanForm } from "./planInputs";
import type { JointForm } from "./jointInputs";

type Form = PlanForm | JointForm;

/** A tested boundary is a local suggestion, never a graph patch. Only scalars
 * actually exposed on this editor can enter the ordinary preview path. */
export function stageLimit(form:Form, field:string, value:number):{next:Form;inputId:string}|null {
  if (!Number.isSafeInteger(value)) return null;
  const joint = "events" in form;
  if (joint && form.choice !== null) return null;
  const change = (prior:string|null, inputId:string, capacity=false) => {
    const min = capacity ? 0 : 1;
    const max = capacity ? 1_000_000_000 : 86_400;
    const previous = prior == null ? null : integer(prior,min);
    if (previous == null || previous>max || value<min || value>max || previous===value) return null;
    return {next:{...form,[field]:String(value)},inputId};
  };
  switch(field) {
    case "signerCapacity": return change(form.signerCapacity,"plan-capacity",true);
    case "signerSeconds": return change(form.signerSeconds,joint ? "joint-signer-seconds":"plan-sign");
    case "firstExceptionSeconds": return joint ? null : change(form.firstExceptionSeconds,"plan-exception");
    case "filingSeconds": return joint ? null : change(form.filingSeconds,"plan-filing");
    case "translatorCapacity": return joint ? change(form.translatorCapacity,"joint-capacity",true) : null;
    case "translatorSeconds": return joint ? change(form.translatorSeconds,"joint-work-seconds") : null;
    default: return null;
  }
}
