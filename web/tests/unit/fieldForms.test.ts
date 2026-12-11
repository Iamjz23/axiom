import { describe, expect, it } from "vitest";
import type { ArtifactRecord, Engagement, Measurement, ReviewRow } from "../../src/api/artifacts";
import {
  artifactBody,
  artifactMoneyLine,
  artifactProblem,
  clockFields,
  clockProblem,
  confidenceProblem,
  effectiveChoice,
  firstDayInput,
  measurementBody,
  measurementProblem,
  nextChoices,
  pickableArtifacts,
  pickableMeasurements,
  pretestChoices,
  recordSynthetic,
  scopeWithCounterparty,
  taskTimeProblem,
  toMinorUnits,
  whenLine,
  type ArtifactDraft,
  type FirstDayDraft,
  type MeasurementDraft,
} from "../../src/domain/fieldForms";
import serverTable from "../../src/domain/currencyExponents.json";
import { currencyExponent, formatMoney, isIsoCurrency } from "../../src/domain/format";

const record = (patch: Partial<ArtifactRecord> = {}): ArtifactRecord => ({
  id: "art_1",
  engagement_id: "art_0",
  seq: 6,
  track: "buyer",
  kind: "cash_receipt",
  scope: "Pilot for the exception queue · counterparty: buyer",
  trial_id: null,
  evidence_source: null,
  evidence_label: "Bank statement line 4",
  permitted_excerpt: null,
  excerpt_permitted_by: null,
  amount_minor: "240000",
  currency: "CAD",
  synthetic: false,
  occurred_on: "2026-12-01",
  created_by: "Ana",
  created_at: "2026-12-01T10:00:00Z",
  ...patch,
});

const engagement = (history: ArtifactRecord[], allowed: string[] = []): Engagement => ({
  id: "art_0",
  blueprint_id: "bp",
  track: "buyer",
  state: history.at(-1)?.kind ?? "customer_problem",
  supports: "",
  allowed_next: allowed,
  synthetic: false,
  history,
  money: { currency: "CAD", invoiced_minor: "0", settled_minor: "0", refunded_minor: "0", net_minor: "0", lines: [] },
  reviews: [],
});

describe("clock times", () => {
  it("takes both or neither, in 24 hour HH:MM, and never backwards", () => {
    expect(clockProblem("", "")).toBeNull();
    expect(clockProblem("09:30", "13:05")).toBeNull();
    expect(clockProblem("09:30", "")).toContain("both");
    expect(clockProblem("", "13:05")).toContain("both");
    expect(clockProblem("9:30", "13:05")).toContain("HH:MM");
    expect(clockProblem("24:00", "24:30")).toContain("HH:MM");
    expect(clockProblem("13:05", "09:30")).toContain("ends before");
  });

  it("sends blanks as null so a date-only record stays date-only", () => {
    expect(clockFields("", " ")).toEqual({ started_clock: null, ended_clock: null });
    expect(clockFields("09:30", "10:00")).toEqual({ started_clock: "09:30", ended_clock: "10:00" });
  });

  it("shows the clock times only when both were taken", () => {
    expect(whenLine("2026-12-01T10:00:00Z", "09:30", "13:05")).toBe("2026-12-01 09:30-13:05");
    expect(whenLine("2026-12-01", null, null)).toBe("2026-12-01");
    expect(whenLine("2026-12-01", "09:30", null)).toBe("2026-12-01");
  });

  it("reads a task time as mm:ss or a timestamp, both of one kind, never backwards", () => {
    expect(taskTimeProblem("", "")).toBeNull();
    expect(taskTimeProblem("00:00", "04:30")).toBeNull();
    expect(taskTimeProblem("2026-12-04T09:20:00Z", "2026-12-04T09:31:10Z")).toBeNull();
    expect(taskTimeProblem("00:10", "")).toContain("both");
    expect(taskTimeProblem("00:10", "00:05")).toContain("before");
    expect(taskTimeProblem("00:10", "2026-12-04T09:31:10Z")).toContain("both mm:ss or both timestamps");
    expect(taskTimeProblem("soon", "later")).toContain("mm:ss");
    expect(taskTimeProblem("01:75", "02:00")).toContain("both mm:ss");
  });
});

describe("the learner's confidence", () => {
  it("is blank or a whole number from 0 to 100", () => {
    expect(confidenceProblem("")).toBeNull();
    expect(confidenceProblem("0")).toBeNull();
    expect(confidenceProblem("100")).toBeNull();
    expect(confidenceProblem("101")).toContain("0 to 100");
    expect(confidenceProblem("-1")).toContain("0 to 100");
    expect(confidenceProblem("55.5")).toContain("0 to 100");
  });
});

describe("the first-day record", () => {
  const draft: FirstDayDraft = {
    enrolmentId: "fen_1",
    caseKey: " case-a ",
    startedOn: "2026-12-01",
    startClock: "09:30",
    endClock: "13:05",
    wholeMinutes: "235",
    explainMinutes: "",
    confidence: "70",
    assessmentId: "pa_1",
    pretestId: "asm_1",
    practitioner: true,
    help: "calculator, ",
    omissions: " Skipped the cost step ",
    recorder: "Ana",
  };

  it("sends the graded assessment and the pretest links so the pass is read, never typed", () => {
    const body = firstDayInput(draft);
    expect(body.protocol_assessment_id).toBe("pa_1");
    expect(body.pretest_assessment_id).toBe("asm_1");
    expect(body.learner_confidence).toBe(70);
    expect(body).toMatchObject({ started_clock: "09:30", ended_clock: "13:05", case_key: "case-a", help_used: ["calculator"] });
    expect(Object.keys(body)).not.toContain("passed");
  });

  it("leaves a blank link, a blank confidence and blank times as null", () => {
    const body = firstDayInput({ ...draft, assessmentId: "", pretestId: "", confidence: "", startClock: "", endClock: "" });
    expect(body).toMatchObject({
      protocol_assessment_id: null,
      pretest_assessment_id: null,
      learner_confidence: null,
      started_clock: null,
      ended_clock: null,
    });
  });

  it("keeps a confidence of zero (a real answer), not null", () => {
    expect(firstDayInput({ ...draft, confidence: "0" }).learner_confidence).toBe(0);
  });
});

describe("commercial records", () => {
  const cash: ArtifactDraft = {
    kind: "cash_receipt",
    engagementId: "art_0",
    subject: "Pilot for the exception queue",
    counterpartyRole: "buyer",
    occurredOn: "2026-12-01",
    amount: "2400.00",
    currency: "CAD",
    sourceId: "src_1",
    locator: "Bank statement line 4",
    synthetic: false,
    recorder: "Ana",
  };

  it("converts a typed amount to exact minor units without a float", () => {
    expect(toMinorUnits("2400")).toBe("240000");
    expect(toMinorUnits("2400.00")).toBe("240000");
    expect(toMinorUnits("12.5")).toBe("1250");
    expect(toMinorUnits("0.07")).toBe("7");
    expect(toMinorUnits("1.005")).toBeNull();
    expect(toMinorUnits("-3")).toBeNull();
    expect(toMinorUnits("")).toBeNull();
  });

  it("asks for what a money record must state, and for a source where an outcome is claimed", () => {
    expect(artifactProblem(cash)).toBeNull();
    expect(artifactProblem({ ...cash, occurredOn: "" })).toContain("day");
    expect(artifactProblem({ ...cash, amount: "" })).toContain("amount");
    expect(artifactProblem({ ...cash, currency: "cad" })).toContain("currency");
    expect(artifactProblem({ ...cash, sourceId: "" })).toContain("source");
    expect(artifactProblem({ ...cash, counterpartyRole: " " })).toContain("counterparty");
    expect(artifactProblem({ ...cash, kind: "declined", sourceId: "", locator: "" })).toContain("evidence");
    expect(artifactProblem({ ...cash, kind: "declined", sourceId: "", locator: "Email of 2 Dec" })).toBeNull();
  });

  it("posts the counterparty inside the scope, the amount in minor units and the rehearsal flag", () => {
    const body = artifactBody({ ...cash, synthetic: true });
    expect(body).toMatchObject({
      kind: "cash_receipt",
      engagement_id: "art_0",
      scope: scopeWithCounterparty("Pilot for the exception queue", "buyer"),
      amount_minor: "240000",
      currency: "CAD",
      occurred_on: "2026-12-01",
      synthetic: true,
      evidence_source_id: "src_1",
    });
    expect(artifactBody({ ...cash, kind: "declined", engagementId: "" })).toMatchObject({
      track: "buyer",
      engagement_id: null,
      amount_minor: null,
      currency: null,
    });
  });

  it("states no real money for a rehearsal record, whatever amount it names", () => {
    expect(artifactMoneyLine(record())).toBe("CAD 2,400");
    expect(artifactMoneyLine(record({ synthetic: true }))).toBe("rehearsal: states no real money");
    expect(artifactMoneyLine(record({ amount_minor: null }))).toBe("no amount");
  });

  it("offers a destination proof only the kind its outcome needs, and never across real and rehearsal", () => {
    const chain = engagement([
      record({ id: "inv", kind: "invoice" }),
      record({ id: "cash", kind: "cash_receipt" }),
      record({ id: "rehearsal-cash", kind: "cash_receipt", synthetic: true }),
      record({ id: "refund", kind: "refund", amount_minor: "30000" }),
    ]);
    expect(pickableArtifacts("paid", false, [chain]).map((item) => item.id)).toEqual(["cash"]);
    expect(pickableArtifacts("paid", true, [chain]).map((item) => item.id)).toEqual(["rehearsal-cash"]);
    expect(pickableArtifacts("refunded", false, [chain]).map((item) => item.id)).toEqual(["refund"]);
    expect(pickableArtifacts("declined", false, [chain])).toEqual([]);
  });

  it("offers only the records a chain may take next, and a new chain only where one may start", () => {
    const open = engagement([record({ kind: "invoice" })], ["cash_receipt"]);
    expect(nextChoices(open).map((choice) => choice.kind)).toEqual(["cash_receipt"]);
    expect(nextChoices(undefined).map((choice) => choice.kind)).toEqual(["customer_problem", "submission", "sample_reviewed"]);
    expect(nextChoices(engagement([record()], []))).toEqual([]);
  });
});

describe("a typed trial measurement", () => {
  const draft: MeasurementDraft = {
    trialId: "trial_1",
    definitionId: "mdef_1",
    role: "intervention",
    numerator: "12",
    denominator: "150",
    observedOn: "2026-12-08",
    sourceId: "src_1",
    rowLocator: "row 14",
    limits: "Same cohort, one fortnight",
    recorder: "Ana",
  };

  it("needs a definition, two numbers, a day, a source and the row in it", () => {
    expect(measurementProblem(draft)).toBeNull();
    expect(measurementProblem({ ...draft, definitionId: "" })).toContain("definition");
    expect(measurementProblem({ ...draft, numerator: "abc" })).toContain("numerator");
    expect(measurementProblem({ ...draft, denominator: "0" })).toContain("denominator");
    expect(measurementProblem({ ...draft, observedOn: "" })).toContain("date");
    expect(measurementProblem({ ...draft, sourceId: "" })).toContain("source");
    expect(measurementProblem({ ...draft, rowLocator: " " })).toContain("row");
    expect(measurementProblem({ ...draft, limits: "" })).toContain("attributed");
  });

  it("records one observed day as a numerator over a denominator with its source row", () => {
    expect(measurementBody(draft)).toMatchObject({
      definition_id: "mdef_1",
      period_start: "2026-12-08",
      period_end: "2026-12-08",
      status: "observed",
      numerator: "12",
      denominator: "150",
      sources: [{ source_id: "src_1", row_locator: "row 14" }],
    });
  });
});

describe("W9-R1 money, flags and pickers", () => {
  const draft: ArtifactDraft = {
    kind: "cash_receipt", engagementId: "", subject: "Pilot", counterpartyRole: "buyer", occurredOn: "2026-12-01",
    amount: "2400", currency: "CAD", sourceId: "src_1", locator: "", synthetic: false, recorder: "Ana",
  };

  it("B1: a zero amount is not an amount, and a zero record states no money", () => {
    expect(toMinorUnits("0")).toBeNull();
    expect(toMinorUnits("0.00")).toBeNull();
    expect(artifactProblem({ ...draft, amount: "0" })).toContain("above zero");
    expect(artifactMoneyLine(record({ amount_minor: "0" }))).toBe("no amount");
    expect(artifactMoneyLine(record({ amount_minor: "240000" }))).toBe("CAD 2,400");
  });

  it("B2: continuing a chain inherits its flag", () => {
    expect(recordSynthetic({ synthetic: true }, false)).toBe(true);
    expect(recordSynthetic({ synthetic: false }, true)).toBe(false);
    expect(recordSynthetic(undefined, true)).toBe(true);
  });

  it("B3: only this learner's earlier, unused pretests are offered", () => {
    const items = [
      { id: "mine", learner: "L1", created_at: "2026-12-01T09:00:00Z" },
      { id: "theirs", learner: "L2", created_at: "2026-12-01T09:00:00Z" },
      { id: "late", learner: "L1", created_at: "2026-12-09T09:00:00Z" },
      { id: "used", learner: "L1", created_at: "2026-12-01T09:00:00Z" },
      { id: "none", learner: null, created_at: "2026-12-01T09:00:00Z" },
    ];
    const days = [{ enrolment_id: "other", pretest: { assessment_id: "used" } }];
    expect(pretestChoices(items, "l1", "2026-12-05", days, "me").map((item) => item.id)).toEqual(["mine"]);
    expect(pretestChoices(items, "", "2026-12-05", days, "me")).toEqual([]);
  });

  it("W9-R5: a paper pretest typed in after the first day is offered by its observed date", () => {
    const items = [{ id: "paper", learner: "Ana", created_at: "2026-01-05T09:00:00Z", observed_at: "2026-01-01T09:00:00Z" }];
    expect(pretestChoices(items, "ana", "2026-01-03", [], "me").map((item) => item.id)).toEqual(["paper"]);
    expect(pretestChoices([{ ...items[0], observed_at: null }], "ana", "2026-01-03", [], "me")).toEqual([]);
  });

  it("W9-R5: a choice survives only while it is still on offer", () => {
    const paid = [{ id: "CASH1" }];
    const refunded = [{ id: "REF1" }];
    expect(effectiveChoice("CASH1", paid)).toBe("CASH1");
    expect(effectiveChoice("CASH1", refunded)).toBe("");
    expect(effectiveChoice("PRE1", pretestChoices([{ id: "PRE1", learner: "Ana", created_at: "2026-01-01T00:00:00Z" }], "Ben", "2026-01-03", [], "me"))).toBe("");
  });

  it("B4: only a reproduced and accepted intervention measurement is offered", () => {
    const measurement = (id: string, role: "baseline" | "intervention"): Measurement =>
      ({ id, role, status: "observed", current: true }) as Measurement;
    const accepted = { current: true, independent: true, decision: "accepted", value_match: true } as ReviewRow;
    const reviews = {
      good: [accepted],
      base: [accepted],
      open: [],
      self: [{ ...accepted, independent: false }],
      miss: [{ ...accepted, value_match: false }],
    };
    const list = ["good", "open", "self", "miss"].map((id) => measurement(id, "intervention")).concat(measurement("base", "baseline"));
    expect(pickableMeasurements(list, reviews).map((item) => item.id)).toEqual(["good"]);
  });

  it("B6: a record already backing another participant's proof is not offered", () => {
    const chain = engagement([record({ id: "cash" }), record({ id: "cash2" })]);
    const proofs = [{ enrolment_id: "b1", commercial_artifact_id: "cash", current: true }];
    expect(pickableArtifacts("paid", false, [chain], proofs, "b2").map((item) => item.id)).toEqual(["cash2"]);
    expect(pickableArtifacts("paid", false, [chain], proofs, "b1").map((item) => item.id)).toEqual(["cash", "cash2"]);
  });

  it("B7: amounts are read in the currency's own minor units", () => {
    expect(toMinorUnits("2400", "JPY")).toBe("2400");
    expect(toMinorUnits("2400.5", "JPY")).toBeNull();
    expect(toMinorUnits("2.5", "KWD")).toBe("2500");
    expect(toMinorUnits("2.5555", "KWD")).toBeNull();
    expect(artifactMoneyLine(record({ amount_minor: "2400", currency: "JPY" }))).toBe("JPY 2,400");
    expect(artifactMoneyLine(record({ amount_minor: "2500", currency: "KWD" }))).toBe("KWD 2.5");
    expect(artifactBody({ ...draft, amount: "2400", currency: "JPY" }).amount_minor).toBe("2400");
  });
});

describe("W9-R2 currency table and import scale", () => {
  const cashDraft: ArtifactDraft = {
    kind: "cash_receipt", engagementId: "", subject: "Pilot", counterpartyRole: "buyer", occurredOn: "2026-10-01",
    amount: "2400", currency: "CAD", sourceId: "src_1", locator: "", synthetic: false, recorder: "Ana",
  };

  it("R2-5: a code that is not ISO 4217 is refused beside the field, an ISO one is accepted", () => {
    expect(artifactProblem({ ...cashDraft, currency: "XYZ" })).toContain("not an ISO 4217");
    expect(artifactProblem({ ...cashDraft, currency: "JPY" })).toBeNull();
    expect(isIsoCurrency("XYZ")).toBe(false);
  });

  it("R2-3: the web exponent table agrees with the server table for every code", () => {
    const entries = Object.entries(serverTable as Record<string, number>);
    expect(entries.length).toBeGreaterThan(100);
    for (const [code, exponent] of entries) expect(currencyExponent(code)).toBe(exponent);
    expect([currencyExponent("JPY"), currencyExponent("UGX"), currencyExponent("IQD"), currencyExponent("KWD")]).toEqual([0, 0, 3, 3]);
  });

  it("R2-2: an import stored at the importer's scale reads as the price typed, not 100x", () => {
    expect(formatMoney(1000, "JPY", 0)).toBe("JPY 1,000");
    expect(formatMoney(100000, "JPY", 2)).toBe("JPY 1,000");
    expect(formatMoney(100000, "CAD", 2)).toBe("CAD 1,000");
  });
});
