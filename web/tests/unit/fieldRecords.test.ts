import { describe, expect, it } from "vitest";
import {
  PROOF_OUTCOMES,
  PROOF_SPEAKER,
  canRecordSession,
  proofSupport,
  cohortLines,
  rateLine,
  usabilityOutcomeCheck,
  walkSummary,
  type CohortReport,
  type FieldEnrolment,
  type FieldInterview,
  type InterviewCase,
} from "../../src/domain/fieldRecords";

const person = (patch: Partial<FieldEnrolment> = {}): FieldEnrolment => ({
  id: "fen_1",
  cohort_id: "fco_1",
  role: "learner",
  participant_label: "AB",
  consent: "granted",
  consent_scope: "Answers are recorded to score the session",
  eligibility: "eligible",
  eligibility_reason: null,
  assignment_arm: null,
  synthetic: false,
  learning_id: null,
  events: [],
  enrolled_at: "2026-12-01T10:00:00Z",
  ...patch,
});

describe("a session is recorded only for a consenting participant", () => {
  it("refuses a refusal, an unrecorded consent and a withdrawal, and says why", () => {
    expect(canRecordSession(person()).ok).toBe(true);
    const declined = canRecordSession(person({ consent: "declined" }));
    expect(declined.ok).toBe(false);
    expect(declined.reason).toContain("refusal stays counted");
    expect(canRecordSession(person({ consent: "not_recorded" })).reason).toContain("not recorded");
    const withdrew = canRecordSession(
      person({ events: [{ id: "e", kind: "withdrew", note: "stop", recorded_at: "2026-12-02" }] }),
    );
    expect(withdrew.ok).toBe(false);
    expect(canRecordSession(undefined).ok).toBe(false);
  });
});

describe("a rate is shown beside its counts and is absent over an empty denominator", () => {
  it("formats a rate and an empty denominator", () => {
    expect(rateLine({ numerator: 1, denominator: 3, text: "1 of 3", rate: 0.333 })).toBe("1 of 3 (33%)");
    expect(rateLine({ numerator: 0, denominator: 0, text: "0 of 0", rate: null })).toBe("0 of 0 (no denominator yet)");
    expect(rateLine({ numerator: 0, denominator: 2, text: "0 of 2", rate: 0 })).toBe("0 of 2 (0%)");
  });
});

describe("a usability session cannot claim more than its tasks show", () => {
  const all = {
    find_bottleneck: "completed",
    identify_private_claim: "completed",
    fork_and_stress: "completed",
    explain_hold: "completed",
    produce_artifact: "completed",
  } as const;
  it("allows completed only unaided with all five tasks completed", () => {
    expect(usabilityOutcomeCheck("completed", true, all).ok).toBe(true);
    expect(usabilityOutcomeCheck("completed", false, all).reason).toContain("unaided");
    const short = usabilityOutcomeCheck("completed", true, { ...all, explain_hold: "assisted" });
    expect(short.ok).toBe(false);
    expect(short.reason).toContain("explain why a case is held");
    expect(usabilityOutcomeCheck("completed", true, {}).ok).toBe(false);
    // W9-R1 B5: a completed session names the artifact.
    expect(usabilityOutcomeCheck("completed", true, all, "").reason).toContain("artifact");
    expect(usabilityOutcomeCheck("completed", true, all, "export:exp_1").ok).toBe(true);
  });
  it("never blocks an under-claim", () => {
    expect(usabilityOutcomeCheck("assisted", false, {}).ok).toBe(true);
    expect(usabilityOutcomeCheck("abandoned", true, {}).ok).toBe(true);
  });
});

describe("an interview walks only observed cases", () => {
  const interviewCase = (patch: Partial<InterviewCase>): InterviewCase => ({
    id: "c",
    kind: "last_ordinary_release",
    basis: "observed_case",
    case_ref: "inv-1",
    practice_statement: null,
    artifact_source_id: null,
    artifact_source_version: null,
    artifact_label: "paper note",
    artifact_date: "2026-11-27",
    artifact_location: null,
    artifact_shareable: false,
    decision_owner: "AP lead",
    override_owner: null,
    terminal_disposition: "released",
    walkable: true,
    status: "observed case",
    case_in_imported_events: false,
    ...patch,
  });
  it("counts a reported practice as not walkable", () => {
    const interview = {
      id: "i",
      cases: [
        interviewCase({}),
        interviewCase({ kind: "contrary_example", basis: "reported_practice", walkable: false }),
      ],
    } as unknown as FieldInterview;
    expect(walkSummary(interview)).toEqual({ ordinary: true, hold: false, contrary: false, reportedOnly: 1 });
  });
});

describe("the counts keep everyone in view", () => {
  const rate = (numerator: number, denominator: number) => ({
    numerator,
    denominator,
    text: `${numerator} of ${denominator}`,
    rate: denominator ? Math.round((numerator / denominator) * 1000) / 1000 : null,
  });
  it("lists refusals, non-returns and the overdue beside the pass counts", () => {
    const report = {
      approached: 6,
      refused: 1,
      consent_not_recorded: 0,
      ineligible: 1,
      enrolled: 4,
      withdrew: 0,
      no_show: 0,
      rehearsal_excluded: 1,
      first_day: {
        assessed: 3,
        passes_over_enrolled: rate(2, 4),
        passes_over_assessed: rate(2, 3),
      },
      retention: {
        due: 3,
        not_yet_due: 0,
        non_returns: 1,
        due_open: 1,
        passes_over_due: rate(1, 3),
        passes_over_assessed: rate(1, 1),
      },
    } as unknown as CohortReport;
    const lines = Object.fromEntries(cohortLines(report).map((line) => [line.key, line.text]));
    expect(lines.refused).toBe("1 refused");
    expect(lines.first_day_passes).toBe("unaided passes: 2 of 4 (50%) of enrolled");
    expect(lines.first_day_passes_assessed).toBe("unaided passes: 2 of 3 (67%) of assessed");
    expect(lines.non_returns).toBe("1 did not return; 1 overdue and unrecorded");
    expect(lines.retention_passes).toBe("return passes: 1 of 3 (33%) of due");
    expect(lines.rehearsal).toContain("counted nowhere");
  });
});

describe("M7.2 to M8.2 session forms keep declines, silence and missing answers", () => {
  it("lets every destination state a decline, no response and missing without a receipt", () => {
    for (const destination of ["pilot", "product_transfer", "interview"] as const) {
      for (const outcome of ["declined", "no_response", "missing"] as const) {
        expect(PROOF_OUTCOMES[destination]).toContain(outcome);
        expect(proofSupport(outcome)).toBe("none");
      }
    }
    expect(proofSupport("paid")).toBe("receipt");
    expect(proofSupport("refunded")).toBe("receipt");
    expect(proofSupport("assessed")).toBe("receipt");
    expect(proofSupport("measured")).toBe("measurement");
    expect(PROOF_OUTCOMES.pilot).not.toContain("measured");
    expect(PROOF_SPEAKER).toEqual({ pilot: "buyer", product_transfer: "operator", interview: "hiring_reviewer" });
  });

  it("counts field-use decisions and destination proofs by cohort with the unrecorded alongside", () => {
    const base = {
      cohort: { id: "c", kind: "field_use", name: "n" },
      approached: 1,
      consented: 1,
      refused: 0,
      consent_not_recorded: 0,
      ineligible: 0,
      eligibility_unknown: 0,
      enrolled: 2,
      withdrew: 0,
      no_show: 0,
      rehearsal_excluded: 0,
      as_of: "2026-12-10",
    } as unknown as CohortReport;
    const use = cohortLines({
      ...base,
      field_use: { decisions: 1, bounded_trial: 0, declined: 1, no_access: 0, enrolled_without_decision: 1 },
    });
    expect(use.find((line) => line.key === "field_use")?.text).toBe(
      "1 field-use decision(s): 0 bounded trial, 1 declined, 0 no access; 1 enrolled without a decision",
    );
    const dest = cohortLines({
      ...base,
      destination: { proofs: 2, outcomes: { "pilot:no_response": 1, "pilot:declined": 1 }, enrolled_without_proof: 0 },
    });
    expect(dest.find((line) => line.key === "destination")?.text).toBe(
      "2 destination proof(s) (pilot declined 1, pilot no response 1); 0 enrolled without a proof",
    );
  });
});
