// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BIKE_AUTHORITIES, BIKE_CAUSES, BIKE_CHECKS, BIKE_FLIPS, BIKE_INTERVENTIONS,
  BIKE_PREDICTIONS, bikeWitness, type BikeSession,
} from "../../src/domain/bikePractice";

const fingerprint = "36303ed13302d9987b2b72f7d48a75d85067aef72f91778cccf7024f2619e301";
const review = (): BikeSession => ({
  blueprintId: "practice-project", branchId: "locked-original", baseRev: 0, stage: "review",
  decisionId: "a".repeat(64), evidenceRevision: "b".repeat(64), prediction: "technician",
  revision: { cause: "inspector", check: "reservation_log", intervention: "inspector_30",
    authority: "inspector", flip: "inspector_available" },
  witnesses: (["B1","B2","B3","B4","B5"] as const).map(id => ({ id, label: id, quote: "CANARY" })),
  review: {
    graphFingerprint: fingerprint, policyRevision: "c".repeat(64), ordinal: 4,
    engineVersion: "routed-week/3", runnerVersion: "axiom-replay/8",
    status: "supported", unsafe: false, finding: "CANARY: 6/6", next_check: "CANARY",
    authority: "automate", flip: "CANARY", relations: [{ id: "B2", relation: "insufficient" }],
  },
});

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("bike practice: reviewed synthetic scope only", () => {
  it("provides neutral machine choices, explicit abstention and no evidence in the prediction", () => {
    expect(BIKE_PREDICTIONS.map(x => x.value).sort()).toEqual(["authorization","cannot_tell","inspector","technician"]);
    expect(JSON.stringify(BIKE_PREDICTIONS)).not.toMatch(/\d|retry|second attempt|exhausted|spent|remaining/i);
    for (const list of [BIKE_PREDICTIONS,BIKE_CAUSES,BIKE_CHECKS,BIKE_FLIPS,BIKE_INTERVENTIONS,BIKE_AUTHORITIES]) {
      expect(list.filter(x => x.value === "cannot_tell")).toHaveLength(1);
      expect(new Set(list.map(x => x.value)).size).toBe(list.length);
    }
  });

  it("does not load the numerical proof on prediction, reveal, missing answer, or wrong receipt", async () => {
    const digest = vi.spyOn(crypto.subtle, "digest");
    const s = review();
    for (const changes of [
      { stage: "predict" }, { stage: "reveal" }, { review: null }, { revision: null }, { prediction: null },
      { witnesses: s.witnesses.slice(0, 2) }, { witnesses: [...s.witnesses].reverse() },
      { witnesses: s.witnesses.map(w => w.id === "B4" ? { ...w, quote: "" } : w) },
      { revision: { ...s.revision, authority: "AP reviewer" } }, { prediction: "none" },
      { blueprintId: "" }, { branchId: " " }, { baseRev: 1 }, { decisionId: "z".repeat(64) },
      { evidenceRevision: "b".repeat(63) }, { evidenceRevision: "B".repeat(64) },
      ...[{ graphFingerprint: "d".repeat(64) }, { ordinal: 1 }, { policyRevision: "old" },
        { engineVersion: "routed-week/2" }, { runnerVersion: "axiom-replay/7" }]
        .map(x => ({ review: { ...s.review, ...x } })),
    ]) {
      expect(await bikeWitness({ ...s, ...changes } as BikeSession)).toBeNull();
    }
    expect(digest).not.toHaveBeenCalled();
  });

  it("rejects a well-formed receipt for another project, branch, decision or evidence revision", async () => {
    const s = review();
    for (const scope of [{ blueprintId: "other" }, { branchId: "fork" }, { baseRev: 1 },
      { decisionId: "1".repeat(64) }, { evidenceRevision: "2".repeat(64) }]) {
      expect(await bikeWitness(s, { ...s, ...scope })).toBeNull();
    }
  });

  it("replays the actual retry and joint stop; more technician time alone does not rescue order 4", async () => {
    const s = review(), original = structuredClone(s);
    const proof = await bikeWitness(s);
    expect(proof).toEqual({
      ordinal: 4, arrived: 6, completed: 5, deferred: 1, priorSeconds: 330,
      retry: { ordinal: 1, attempts: 2, inspectorSeconds: 60 },
      technician: { requiredSeconds: 120, remainingSeconds: 360, chargedSeconds: 0 },
      inspector: { requiredSeconds: 30, remainingSeconds: 0, chargedSeconds: 0 },
      withTechnician: { capacity: 1560, completed: 5 },
      withInspector: { capacity: 90, completed: 6 },
      withoutApproval: { completed: 4, held: 2, ordinals: [1,4] },
      authority: "Qualified service inspector",
    });
    expect(JSON.stringify(proof)).not.toMatch(/bike-|CANARY|locked-original|practice-project/);
    expect(s).toEqual(original);
    s.review!.status = "abstained";
    s.prediction = "cannot_tell";
    s.revision!.cause = "cannot_tell";
    expect(await bikeWitness(s)).toEqual(proof);
  });

  it("withholds if the local bytes differ, secure hashing is absent, or scope changes during replay", async () => {
    vi.spyOn(crypto.subtle, "digest").mockResolvedValueOnce(new ArrayBuffer(32));
    expect(await bikeWitness(review())).toBeNull();
    const s = review();
    const pending = bikeWitness(s);
    s.evidenceRevision = "4".repeat(64);
    expect(await pending).toBeNull();
    const second = bikeWitness(s);
    s.witnesses[3].quote = "changed while hashing";
    expect(await second).toBeNull();
    vi.stubGlobal("crypto", {});
    expect(await bikeWitness(review())).toBeNull();
  });
});
