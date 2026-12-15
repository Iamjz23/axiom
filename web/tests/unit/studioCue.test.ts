import { describe, expect, it } from "vitest";
import { studioCue, type CueAction, type CueFacts } from "../../src/domain/studioCue";

const actions: CueAction[] = ["recover","inspect","trace","probe","compare","check-evidence","revert","review-sharing"];
const facts = (patch: Partial<CueFacts> = {}): CueFacts => ({
  blocked:false, masked:false, recovery:false, displaced:false, reversal:false,
  enabled:new Set(actions), ...patch,
});
const shortage = facts({stop:"capacity", witnessed:true, ordinal:10, target:"ap-exception"});

describe("one checked next action", () => {
  it("discloses nothing while masked, suspended, or outside the checked scope", () => {
    for (const guard of [{masked:true}, {blocked:true}]) for (const recovery of [true,false]) {
      expect(studioCue({...shortage, recovery, ...guard})).toBeNull();
    }
  });
  it("never leaks a lower-priority target, ordinal, or fallback action", () => {
    const all = {...shortage, evidence:"conflict" as const, displaced:true, reversal:true};
    expect(studioCue({...all, recovery:true})).toEqual({message:"save",action:"recover"});
    expect(studioCue(all)).toEqual({message:"conflict",action:"check-evidence"});
    expect(studioCue({...all, evidence:"missing"})).toEqual({message:"missing",action:"check-evidence"});
    expect(studioCue({...shortage, displaced:true, reversal:true})).toEqual({message:"displaced",action:"compare"});
    expect(studioCue({...shortage, reversal:true})).toEqual({message:"fragile",action:"probe"});
    expect(studioCue({...shortage, reversal:true, mode:"advanced"})).toEqual({message:"fragile",action:"inspect"});
    expect(studioCue(facts())).toEqual({message:"review",action:"review-sharing"});
  });
  for (const stop of ["hold","refusal"] as const) it(stop+" beats optimization", () => {
    expect(studioCue(facts({stop,displaced:true,reversal:true,ordinal:10})))
      .toEqual({message:stop,action:"inspect"});
  });
  it("does not promote a disabled action to sharing or to an unrelated control", () => {
    const enabled = new Set<CueAction>(["review-sharing"]);
    for (const patch of [{recovery:true}, {evidence:"conflict"}, {stop:"hold"}, {displaced:true},
        {reversal:true}, {stop:"capacity",witnessed:true}, {mode:"experiment"}] as const) {
      expect(studioCue(facts({...patch,enabled}))).toBeNull();
    }
  });
  it("uses the current witness, never a cached number or an invented serial case", () => {
    expect(studioCue(shortage)).toEqual({message:"capacity",action:"trace",ordinal:10,target:"ap-exception"});
    expect(studioCue({...shortage,ordinal:3,mode:"trace",target:"ap-reviewer"}))
      .toEqual({message:"capacity",action:"probe",ordinal:3,target:"ap-reviewer"});
    for (const ordinal of [0, -1, NaN, 1.25, Infinity]) expect(studioCue({...shortage,ordinal})).toBeNull();
    expect(studioCue({...shortage,witnessed:false})).toBeNull();
    expect(studioCue(facts({stop:"capacity",witnessed:true,target:"print"})))
      .toEqual({message:"capacity",action:"trace",target:"print"});
    expect(studioCue(facts({stop:"capacity",mode:"trace",witnessed:true}))).toBeNull();
  });
  it("an experiment owns its controls, never a second analysis", () => {
    expect(studioCue({...shortage,mode:"experiment"})).toEqual({message:"review",action:"revert"});
    expect(studioCue({...shortage,mode:"experiment",enabled:new Set(["trace"])})).toBeNull();
  });
});
