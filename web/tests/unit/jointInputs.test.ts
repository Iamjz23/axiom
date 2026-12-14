import { describe, expect, it } from "vitest";
import { editRetry, eventChoices, jointForm, readJointForm, stageRetry } from "../../src/shell/jointInputs";
import type { VectorSettings } from "../../src/domain/planUpgrade";

const initial: VectorSettings = {
  signerCapacity: 60, signerSeconds: 60, signerRateCentsPerHour: 4200,
  translatorCapacity: null, translatorRateCentsPerHour: null, translatorSeconds: 20,
  jointCounts: { ss:7,se:1,es:1,ee:1 }, firstExceptionSeconds:330, filingSeconds:15,
  secondOrder:"standard_first", reviewer:"AP reviewer", approval:"unknown", retryEvents:[],
};
const cases = [
  { id:"ss-1", first:"standard", second:"standard" },
  { id:"se-1", first:"standard", second:"exception" },
  { id:"es-1", first:"exception", second:"standard" },
  { id:"ee-1", first:"exception", second:"exception" },
  { id:"ue-1", first:"unknown", second:"exception" },
] as const;
const eligible = eventChoices(cases, "hold");
const form = jointForm(initial);

describe("paired claims and one bounded retry", () => {
  it("retains the existing owner, unknown authority, original sign-off seconds and both margins", () => {
    expect(eligible.map(x=>x.ordinal)).toEqual([2,4]);
    expect(eventChoices(cases,"exception").map(x=>x.ordinal)).toEqual([2,4,5]);
    expect(readJointForm(form,initial,eligible).value).toEqual(initial);
    expect(form.translatorCapacity).toBeNull();
    expect(form.translatorRate).toBeNull();
    expect(form.events).toHaveLength(0);
  });
  it("does not infer a retry or silently treat a second try as successful", () => {
    const pending=editRetry(form,2);
    expect(pending.outcome).toEqual("");
    expect(stageRetry(pending,eligible)).toBeNull();
    expect(readJointForm(pending,initial,eligible).value).toBeNull();
    expect(stageRetry({...pending,choice:1,outcome:"pass"},eligible)).toBeNull();
    for(const outcome of ["pass","fail","unknown"] as const) {
      const staged=stageRetry({...pending,outcome},eligible)!;
      expect(readJointForm(staged,initial,eligible).value?.retryEvents).toEqual([
        {ordinal:2,caseId:"se-1",trigger:"verification_failed",secondOutcome:outcome},
      ]);
    }
  });
  it("an edited event replaces exactly its own case even when out of order", () => {
    const one=stageRetry({...editRetry(form,4),outcome:"unknown"},eligible)!;
    const two=stageRetry({...editRetry(one,2),outcome:"pass"},eligible)!;
    const edited=stageRetry({...editRetry(two,4),outcome:"fail"},eligible)!;
    expect(edited.events.map(x=>[x.ordinal,x.secondOutcome])).toEqual([[2,"pass"],[4,"fail"]]);
    expect(editRetry(two,4).outcome).toBe("unknown");
    expect(initial.retryEvents).toHaveLength(0);
    expect(readJointForm(edited,initial,eligible.map(x=>({...x,id:"other"}))).value).toBeNull();
    expect(readJointForm({...edited,events:edited.events.concat(edited.events)},initial,eligible).value).toBeNull();
  });
  it("an explicit zero capacity differs from an unknown or incomplete budget", () => {
    const custom={...form,signerCapacity:"120",translatorCapacity:"0",translatorRate:"3600"};
    expect(readJointForm(custom,initial,eligible).value).toMatchObject({
      signerCapacity:120,translatorCapacity:0,translatorRateCentsPerHour:3600,approval:"unknown",
    });
    for(const bad of ["","1e2","1.0","-1","02"," "])
      expect(readJointForm({...custom,translatorCapacity:bad},initial,eligible).value).toBeNull();
    expect(readJointForm({...custom,translatorSeconds:"0"},initial,eligible).value).toBeNull();
  });
});
