import { describe, expect, it } from "vitest";
import type { ProtocolAssessment } from "../../src/api/client";
import {
  IDLE_CAP_MS,
  PRACTICE_KEY,
  currentAssessment,
  draftMatchesAssessment,
  elapsedMs,
  emptyPractice,
  finalizeProblem,
  formatDuration,
  fromLocalInput,
  isBlankDraft,
  practiceFromServer,
  protocolCaseKey,
  recordActivity,
  sameDraftContent,
  saveStatusLabel,
  supersededAssessments,
  toLocalInput,
  visibleAnswers,
  type DraftContent,
} from "../../src/domain/protocolPractice";

function assessment(overrides: Partial<ProtocolAssessment>): ProtocolAssessment {
  return {
    id: "pas_1",
    blueprint_id: "bp",
    protocol_session_id: "prt_1",
    session_id: "s",
    branch_id: "b",
    branch_revision: 1,
    decision_run_id: null,
    case_key: "bp:b",
    reviewer_role: "operator",
    observed_at: "2026-12-10T10:00:00Z",
    prompts: [],
    rubric_version: "axiom-protocol/1",
    consent: "not_recorded",
    evidence_visibility: "private",
    answers: {},
    marks: {},
    notes: {},
    unanswered: "",
    next_evidence: "",
    outcome: "not yet observed",
    record: {},
    record_digest: null,
    supersedes_id: null,
    superseded_by: null,
    current: true,
    request_key: null,
    recorded_by: null,
    recorded_at: "2026-12-10T10:30:00Z",
    trial_ids: [],
    ...overrides,
  };
}

describe("the practice record the server returns", () => {
  it("becomes the panel's working copy, evidence links included", () => {
    expect(emptyPractice()).toEqual({
      startedAt: null,
      activeMs: 0,
      assistance: [],
      observer: "",
      evidence: [],
    });
    expect(practiceFromServer(undefined)).toEqual(emptyPractice());
    expect(
      practiceFromServer({
        typed: true,
        observer: "R. Okafor",
        started_at: "2026-12-10T09:00:00Z",
        active_ms: 125_000,
        assistance: ["told which pool"],
        evidence: [
          { source_id: "src_1", version: 2, title: "Estimator profile" },
          { source_id: "src_2", version: null, title: "Old" },
        ],
      }),
    ).toEqual({
      startedAt: "2026-12-10T09:00:00Z",
      activeMs: 125_000,
      assistance: ["told which pool"],
      observer: "R. Okafor",
      evidence: [
        { id: "src_1", title: "Estimator profile", version: 2 },
        { id: "src_2", title: "Old" },
      ],
    });
  });

  it("hides the legacy reserved answers key from what a person sees", () => {
    expect(visibleAnswers({ decision: "x", [PRACTICE_KEY]: "{}" })).toEqual({ decision: "x" });
    expect(visibleAnswers(undefined)).toEqual({});
  });

  it("recognizes a draft that says what the finalized assessment says", () => {
    const finalized = assessment({
      answers: { decision: "Release", [PRACTICE_KEY]: "{}" },
      marks: { binding_constraint: true, payer_or_output: false },
      notes: { binding_constraint: "" },
      unanswered: "cohort",
      next_evidence: "export",
      outcome: "declined",
      practice: {
        typed: true,
        observer: "R. Okafor",
        started_at: "2026-12-10T09:00:00Z",
        active_ms: 1000,
        assistance: ["hint"],
        evidence: [{ source_id: "src_1", version: 1, title: "S" }],
      },
    });
    const same: DraftContent = {
      answers: { decision: "Release" },
      marks: { binding_constraint: true },
      notes: {},
      unanswered: "cohort ",
      nextEvidence: "export",
      outcome: "declined",
      practice: {
        // Time is not content: more minutes on the clock is not an amendment.
        startedAt: "2026-12-10T09:00:00Z",
        activeMs: 99_000,
        assistance: ["hint"],
        observer: "R. Okafor",
        evidence: [{ id: "src_1", title: "S" }],
      },
    };
    expect(draftMatchesAssessment(same, finalized)).toBe(true);
    expect(
      draftMatchesAssessment({ ...same, practice: { ...same.practice, observer: "Other" } }, finalized),
    ).toBe(false);
    expect(
      draftMatchesAssessment({ ...same, practice: { ...same.practice, evidence: [] } }, finalized),
    ).toBe(false);
    expect(
      draftMatchesAssessment({ ...same, answers: { decision: "Changed" } }, finalized),
    ).toBe(false);
    expect(isBlankDraft(same)).toBe(false);
    expect(
      isBlankDraft({
        answers: {},
        marks: { binding_constraint: false },
        notes: { a: "" },
        unanswered: "",
        nextEvidence: "",
        outcome: "not yet observed",
        practice: emptyPractice(),
      }),
    ).toBe(true);
  });
});

describe("study time", () => {
  it("stamps the start on the first interaction and credits nothing before it", () => {
    const first = recordActivity(emptyPractice(), null, Date.parse("2026-12-10T09:00:00Z"));
    expect(first.startedAt).toBe("2026-12-10T09:00:00.000Z");
    expect(first.activeMs).toBe(0);
  });

  it("credits the gap between interactions but caps an idle gap", () => {
    const t0 = Date.parse("2026-12-10T09:00:00Z");
    const started = recordActivity(emptyPractice(), null, t0);
    const quick = recordActivity(started, t0, t0 + 20_000);
    expect(quick.activeMs).toBe(20_000);
    const afterLunch = recordActivity(quick, t0 + 20_000, t0 + 20_000 + 3 * 3600_000);
    expect(afterLunch.activeMs).toBe(20_000 + IDLE_CAP_MS);
    // The start never moves, so elapsed wall time keeps counting through the break.
    expect(afterLunch.startedAt).toBe(started.startedAt);
  });

  it("measures wall time independently of active time", () => {
    expect(elapsedMs("2026-12-10T09:00:00Z", "2026-12-10T11:30:00Z")).toBe(2.5 * 3600_000);
    expect(elapsedMs(null, "2026-12-10T11:30:00Z")).toBeNull();
    expect(elapsedMs("garbage", Date.now())).toBeNull();
    expect(elapsedMs("2026-12-10T11:00:00Z", "2026-12-10T10:00:00Z")).toBe(0);
  });

  it("formats durations and says when there is none", () => {
    expect(formatDuration(null)).toBe("not recorded");
    expect(formatDuration(42_000)).toBe("42 s");
    expect(formatDuration(5 * 60_000 + 3_000)).toBe("5 min 3 s");
    expect(formatDuration(2 * 3600_000 + 15 * 60_000)).toBe("2 h 15 min");
  });
});

describe("the autosave wording", () => {
  it("names each state the panel can be in", () => {
    expect(saveStatusLabel({ kind: "saving" })).toBe("Saving…");
    expect(saveStatusLabel({ kind: "failed", message: "x" })).toBe("Save failed — retry");
    expect(saveStatusLabel({ kind: "saved", at: "2026-12-10T10:07:00" })).toBe(
      "Saved draft at 10:07",
    );
    expect(saveStatusLabel({ kind: "idle" })).toMatch(/not saved/i);
    expect(saveStatusLabel({ kind: "conflict", message: "x" })).toMatch(/reload/i);
  });
});

describe("local time inputs", () => {
  it("round-trips an instant to the minute and rejects junk", () => {
    const iso = "2026-12-10T10:30:00.000Z";
    expect(fromLocalInput(toLocalInput(iso))).toBe(iso);
    expect(toLocalInput("nope")).toBe("");
    expect(fromLocalInput("")).toBe("");
    expect(fromLocalInput("not a date")).toBe("");
  });
});

describe("finalizing and amending", () => {
  it("refuses an unscored draft, a missing time and shareable evidence without consent", () => {
    const ok = { scored: true, consent: "granted", visibility: "shareable", observedAt: "2026-12-10" };
    expect(finalizeProblem(ok)).toBeNull();
    expect(finalizeProblem({ ...ok, scored: false })?.code).toBe("not_scored");
    expect(finalizeProblem({ ...ok, observedAt: "" })?.code).toBe("no_time");
    expect(finalizeProblem({ ...ok, consent: "not_recorded" })?.code).toBe("consent_required");
    expect(
      finalizeProblem({ ...ok, consent: "not_recorded", visibility: "private" }),
    ).toBeNull();
  });

  it("picks the assessment nothing supersedes, per case, and lists the replaced ones", () => {
    const first = assessment({ id: "pas_1", current: false, superseded_by: "pas_2" });
    const second = assessment({ id: "pas_2", supersedes_id: "pas_1" });
    const other = assessment({ id: "pas_3", case_key: "bp:other" });
    const items = [first, second, other];
    expect(currentAssessment(items, "bp:b")?.id).toBe("pas_2");
    expect(currentAssessment(items, "bp:other")?.id).toBe("pas_3");
    expect(currentAssessment(items, "bp:none")).toBeNull();
    expect(supersededAssessments(items, "bp:b").map((item) => item.id)).toEqual(["pas_1"]);
    expect(supersededAssessments(items, "bp:other")).toEqual([]);
  });

  it("keys a case by notebook and branch, so two notebooks cannot collide", () => {
    expect(protocolCaseKey("bp1", "br1")).toBe("bp1:br1");
    expect(protocolCaseKey("bp1", null)).toBe("bp1:baseline");
    expect(protocolCaseKey("bp2", "br1")).not.toBe(protocolCaseKey("bp1", "br1"));
    expect(protocolCaseKey(null, "br1")).toBe("unassigned");
  });
});

describe("adopting a first save whose response was lost", () => {
  const payload = {
    answers: { decision: "x" },
    marks: { binding_constraint: true },
    notes: {},
    unanswered: "",
    next_evidence: "",
    outcome: "not yet observed",
    observer: "R. Okafor",
    assistance: ["hint"],
    evidence_source_ids: ["src_2", "src_1"],
  };
  const stored = {
    answers: { decision: "x" },
    marks: { binding_constraint: true },
    notes: {},
    unanswered: "",
    next_evidence: "",
    outcome: "not yet observed",
    practice: {
      typed: true,
      observer: "R. Okafor",
      started_at: null,
      active_ms: 0,
      assistance: ["hint"],
      evidence: [
        { source_id: "src_1", version: 1, title: "A" },
        { source_id: "src_2", version: 1, title: "B" },
      ],
    },
  };
  it("matches identical content regardless of key or link order", () => {
    expect(sameDraftContent(stored, payload)).toBe(true);
  });
  it("does not match a draft another tab wrote", () => {
    expect(sameDraftContent({ ...stored, answers: { decision: "y" } }, payload)).toBe(false);
    expect(
      sameDraftContent({ ...stored, practice: { ...stored.practice, observer: "Someone" } }, payload),
    ).toBe(false);
    expect(sameDraftContent(stored, { ...payload, evidence_source_ids: ["src_1"] })).toBe(false);
  });
});
