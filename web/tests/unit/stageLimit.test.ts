import { describe, expect, it } from "vitest";
import { stageLimit } from "../../src/shell/stageLimit";
import type { PlanForm } from "../../src/shell/planInputs";
import type { JointForm } from "../../src/shell/jointInputs";

const route:PlanForm = {
  ss:"7", se:"1", es:"1", ee:"1", assignments:[], firstExceptionSeconds:"330", filingSeconds:"15",
  signerSeconds:"60", signerCapacity:"60", signerRateCentsPerHour:"4200",
  approval:"unknown", reviewer:"Private reviewer", secondOrder:"standard_first",
};
const joint:JointForm = {
  signerSeconds:"60", signerCapacity:"120", translatorSeconds:"20", translatorCapacity:"20",
  translatorRate:null, approval:"pass", choice:null, outcome:"",
  events:[{ordinal:8,caseId:"case-8",trigger:"verification_failed",secondOutcome:"unknown"}],
};

describe("staging a certified route limit", () => {
  it.each([
    [route,"signerCapacity",120,"plan-capacity"], [route,"signerSeconds",30,"plan-sign"],
    [route,"firstExceptionSeconds",329,"plan-exception"], [route,"filingSeconds",16,"plan-filing"],
    [joint,"signerCapacity",180,"plan-capacity"], [joint,"signerSeconds",59,"joint-signer-seconds"],
    [joint,"translatorSeconds",10,"joint-work-seconds"], [joint,"translatorCapacity",40,"joint-capacity"],
  ] as const)("only stages its editable field, case %#", (form,field,value,id)=>{
    const original=structuredClone(form);
    expect(stageLimit(form,field,value)).toEqual({next:{...original,[field]:String(value)},inputId:id});
    expect(form).toEqual(original);
  });

  it("rejects unrelated fields, identity changes, pending events or unsupported editor versions", () => {
    for(const field of ["approval","reviewer","secondOrder","events","ee","assignments","translatorRate","choice","constructor","__proto__"])
      for(const form of [route,joint]) expect(stageLimit(form,field,1)).toBeNull();
    expect(stageLimit(route,"translatorSeconds",1)).toBeNull();
    expect(stageLimit(joint,"firstExceptionSeconds",1)).toBeNull();
    expect(stageLimit(joint,"filingSeconds",1)).toBeNull();
    expect(stageLimit({...joint,choice:8},"translatorCapacity",40)).toBeNull();
  });

  it("does not fill in unknowns, fractional, bogus, unchanged or out-of-range seconds", () => {
    for(const value of [NaN, Infinity, -1, 1.5, 1000000001]) expect(stageLimit(route,"signerCapacity",value)).toBeNull();
    for(const value of [0,60,86401]) expect(stageLimit(route,"signerSeconds",value)).toBeNull();
    for(const prior of ["",null,"01","20e-1"]) expect(stageLimit({...joint,translatorCapacity:prior},"translatorCapacity",40)).toBeNull();
    expect(stageLimit({...route,signerCapacity:"0"},"signerCapacity",120)?.next.signerCapacity).toBe("120");
  });
});
