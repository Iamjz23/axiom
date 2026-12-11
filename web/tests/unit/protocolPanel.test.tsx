// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  api,
  type Assessment,
  type ProtocolAssessment,
  type ProtocolSession,
} from "../../src/api/client";
import { AssessorDecision } from "../../src/panels/AssessorDecision";
import { FieldProtocolPanel } from "../../src/panels/FieldProtocolPanel";
import { useBlueprint } from "../../src/state/blueprint";

const CASE = "bp1:br1";

function session(overrides: Partial<ProtocolSession> = {}): ProtocolSession {
  return {
    id: "prt_1",
    blueprint_id: "bp1",
    branch_id: "br1",
    session_id: "s",
    version: 1,
    answers: {},
    marks: {},
    notes: {},
    unanswered: "",
    next_evidence: "",
    outcome: "not yet observed",
    record: null,
    record_stale: false,
    record_digest: null,
    rubric_version: "axiom-protocol/1",
    draft_state: "open",
    case_key: CASE,
    decision_run_id: null,
    context: {},
    practice: {
      typed: true,
      observer: "",
      started_at: null,
      active_ms: 0,
      assistance: [],
      evidence: [],
    },
    autosaved_at: "2026-12-10T10:07:00.000Z",
    autosave: "saved",
    created_at: "2026-12-10T10:00:00Z",
    updated_at: "2026-12-10T10:07:00Z",
    ...overrides,
  };
}

const RECORD = {
  marks: [
    { element: "payer_or_output", unaided: true, note: "" },
    { element: "accountable_handoff", unaided: true, note: "" },
    { element: "binding_constraint", unaided: true, note: "" },
    { element: "alternative_tradeoff", unaided: true, note: "" },
    { element: "reversing_observation", unaided: false, note: "" },
  ],
  bindingConstraintCorrect: true,
  unaidedCount: 4,
  passed: true,
  unanswered: "scaled cohort",
  nextEvidence: "next export",
};

function finalized(overrides: Partial<ProtocolAssessment> = {}): ProtocolAssessment {
  return {
    id: "pas_1",
    blueprint_id: "bp1",
    protocol_session_id: "prt_1",
    session_id: "s",
    branch_id: "br1",
    branch_revision: 3,
    decision_run_id: null,
    case_key: CASE,
    reviewer_role: "independent",
    observed_at: "2026-12-10T10:00:00Z",
    prompts: ["told which pool"],
    rubric_version: "axiom-protocol/1",
    consent: "granted",
    evidence_visibility: "private",
    answers: {
      decision: "Release the invoice",
      cases: "Ordinary released; one hold.",
      cohort: "Next ten exceptions.",
      freeze: "Frozen comparison; stop on any unapproved release.",
    },
    practice: {
      typed: true,
      observer: "R. Okafor",
      started_at: "2026-12-10T09:00:00.000Z",
      active_ms: 600_000,
      assistance: ["told which pool"],
      evidence: [{ source_id: "src_1", version: 1, title: "Estimator profile" }],
    },
    marks: { binding_constraint: true },
    notes: {},
    unanswered: "scaled cohort",
    next_evidence: "next export",
    outcome: "paid pilot proposed",
    record: RECORD,
    record_digest: "d",
    supersedes_id: null,
    superseded_by: null,
    current: true,
    request_key: "k",
    recorded_by: null,
    recorded_at: "2026-12-10T11:30:00Z",
    trial_ids: [],
    ...overrides,
  };
}

beforeEach(() => {
  localStorage.setItem("axiom-session-id", "s");
  useBlueprint.setState({
    blueprintId: "bp1",
    branchId: "br1",
    sources: [
      {
        id: "src_1",
        title: "Estimator profile",
        source_key: "k",
        author: null,
        source_type: "note",
        captured_at: "2026-12-01",
        as_of: null,
        url: null,
        sha256: "x",
        share_scope: "private",
        version: 1,
      },
    ],
  });
  vi.spyOn(useBlueprint.getState(), "refreshSources").mockResolvedValue([]);
  vi.spyOn(api, "listTrials").mockResolvedValue({ items: [] });
  vi.spyOn(api, "listProtocolAssessments").mockResolvedValue({ items: [] });
  vi.spyOn(api, "getProtocolSession").mockResolvedValue({ session: null });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the draft autosaves and says so", () => {
  it("saves after a pause, names the state, and sends the version it read", async () => {
    const save = vi.spyOn(api, "saveProtocolSession");
    save.mockResolvedValueOnce(session({ version: 1 }));
    save.mockResolvedValueOnce(session({ version: 2 }));
    const user = userEvent.setup();
    render(<FieldProtocolPanel onClose={() => undefined} />);
    const decision = await screen.findByLabelText(/1 · One real decision/);
    await waitFor(() => expect(decision).toBeEnabled());

    await user.type(decision, "Release the invoice");
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1), { timeout: 4000 });
    const first = save.mock.calls[0]![1];
    expect(first.autosave).toBe(true);
    expect(first.expected_version).toBeUndefined();
    expect(first.branch_id).toBe("br1");
    expect(first.context).toMatchObject({
      reviewer_role: "operator",
      consent: "not_recorded",
      evidence_visibility: "private",
      case_key: CASE,
    });
    expect(first.answers).toEqual({ decision: "Release the invoice" });
    expect(first.case_key).toBe(CASE);
    expect(first.started_at).toMatch(/^\d{4}-/);
    expect(first.observer).toBe("");
    expect(first.evidence_source_ids).toEqual([]);
    await waitFor(() =>
      expect(document.getElementById("protocol-save-state")).toHaveTextContent(/Saved draft at \d\d:\d\d/),
    );

    await user.type(screen.getByLabelText("Observer (who was present)"), "R. Okafor");
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2), { timeout: 4000 });
    expect(save.mock.calls[1]![1].expected_version).toBe(1);
    expect(save.mock.calls[1]![1].observer).toBe("R. Okafor");
  });

  it("shows a failed save and retries it from the same draft", async () => {
    const save = vi.spyOn(api, "saveProtocolSession");
    save.mockRejectedValueOnce(new ApiError(503, "unavailable", "Network down"));
    save.mockResolvedValueOnce(session({ version: 1 }));
    const user = userEvent.setup();
    render(<FieldProtocolPanel onClose={() => undefined} />);
    const decision = await screen.findByLabelText(/1 · One real decision/);
    await waitFor(() => expect(decision).toBeEnabled());
    await user.type(decision, "x");
    await waitFor(
      () =>
        expect(document.getElementById("protocol-save-state")).toHaveTextContent(
          "Save failed — retry",
        ),
      { timeout: 4000 },
    );
    await user.click(screen.getByRole("button", { name: "Retry save" }));
    await waitFor(() =>
      expect(document.getElementById("protocol-save-state")).toHaveTextContent(/Saved draft at/),
    );
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1]![1].answers.decision).toBe("x");
  });

  it("warns on the first Close of an unsaved draft and leaves on the second", async () => {
    const save = vi.spyOn(api, "saveProtocolSession");
    save.mockRejectedValue(new ApiError(503, "unavailable", "Network down"));
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<FieldProtocolPanel onClose={onClose} />);
    const decision = await screen.findByLabelText(/1 · One real decision/);
    await waitFor(() => expect(decision).toBeEnabled());
    await user.type(decision, "x");
    await user.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.getByText(/press Close again to leave without it/)).toBeInTheDocument());
    expect(onClose).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("restores a stored draft and its practice record", async () => {
    vi.mocked(api.getProtocolSession).mockResolvedValue({
      session: session({
        answers: { decision: "Release the invoice" },
        practice: {
          typed: true,
          observer: "R. Okafor",
          started_at: "2026-12-10T09:00:00.000Z",
          active_ms: 0,
          assistance: ["a hint"],
          evidence: [],
        },
        context: { reviewer_role: "independent", consent: "granted", evidence_visibility: "shareable" },
      }),
    });
    render(<FieldProtocolPanel onClose={() => undefined} />);
    expect(await screen.findByDisplayValue("Release the invoice")).toBeInTheDocument();
    expect(screen.getByLabelText("Observer (who was present)")).toHaveValue("R. Okafor");
    expect(screen.getByLabelText("Reviewer role")).toHaveValue("independent");
    expect(screen.getByLabelText("Participant consent")).toHaveValue("granted");
    expect(screen.getByLabelText("Evidence visibility")).toHaveValue("shareable");
    expect(document.getElementById("protocol-assist-count")).toHaveTextContent("1");
    expect(document.getElementById("protocol-save-state")).toHaveTextContent(/Saved draft at/);
  });

  it("clears the form when another notebook opens, so nothing leaks", async () => {
    vi.mocked(api.getProtocolSession).mockImplementation(async (blueprintId) => ({
      session:
        blueprintId === "bp1"
          ? session({ answers: { decision: "Notebook one's decision" } })
          : null,
    }));
    render(<FieldProtocolPanel onClose={() => undefined} />);
    expect(await screen.findByDisplayValue("Notebook one's decision")).toBeInTheDocument();
    act(() => useBlueprint.setState({ blueprintId: "bp2", branchId: "br9" }));
    await waitFor(() =>
      expect(screen.queryByDisplayValue("Notebook one's decision")).not.toBeInTheDocument(),
    );
    expect(api.getProtocolSession).toHaveBeenLastCalledWith("bp2", "s", "bp2:br9");
    expect(screen.getByLabelText(/1 · One real decision/)).toHaveValue("");
  });
});

describe("the frozen-run picker (UX-09: the record links the run it is about)", () => {
  const run = (id: string, metric: string) =>
    ({
      id,
      blueprint_id: "bp1",
      metric,
      created_at: "2026-12-09T10:00:00Z",
    }) as unknown as Awaited<ReturnType<typeof api.listDecisionRuns>>["items"][number];

  it("is absent when the notebook has no frozen run", async () => {
    vi.spyOn(api, "listDecisionRuns").mockResolvedValue({ items: [] });
    render(<FieldProtocolPanel onClose={() => undefined} />);
    await screen.findByLabelText(/1 · One real decision/);
    expect(document.getElementById("protocol-run")).toBeNull();
  });

  it("lists the runs, saves the chosen run id and clears it again", async () => {
    vi.spyOn(api, "listDecisionRuns").mockResolvedValue({
      items: [run("run_a", "throughput"), run("run_b", "weekly_contribution_delta")],
    });
    const save = vi.spyOn(api, "saveProtocolSession");
    save.mockResolvedValue(session({ version: 1 }));
    const user = userEvent.setup();
    render(<FieldProtocolPanel onClose={() => undefined} />);
    const picker = await screen.findByLabelText(/Frozen run this practice is about/);
    expect(picker).toHaveValue("");
    expect(screen.getByRole("option", { name: /run_b · weekly_contribution_delta/ })).toBeInTheDocument();

    await user.selectOptions(picker, "run_b");
    await waitFor(() => expect(save).toHaveBeenCalled(), { timeout: 4000 });
    expect(save.mock.calls.at(-1)![1].context?.decision_run_id).toBe("run_b");

    await user.selectOptions(picker, "");
    await waitFor(() => expect(save.mock.calls.at(-1)![1].context?.decision_run_id).toBeNull(), {
      timeout: 4000,
    });
  });

  it("restores the run a stored draft was linked to", async () => {
    vi.spyOn(api, "listDecisionRuns").mockResolvedValue({ items: [run("run_a", "throughput")] });
    vi.mocked(api.getProtocolSession).mockResolvedValue({
      session: session({ decision_run_id: "run_a", context: { decision_run_id: "run_a" } }),
    });
    render(<FieldProtocolPanel onClose={() => undefined} />);
    const picker = await screen.findByLabelText(/Frozen run this practice is about/);
    await waitFor(() => expect(picker).toHaveValue("run_a"));
  });
});

describe("a finalized assessment is read-only and amendable", () => {
  it("shows the dated record with assistance, observer and evidence, and no form", async () => {
    vi.mocked(api.listProtocolAssessments).mockResolvedValue({ items: [finalized()] });
    render(<FieldProtocolPanel onClose={() => undefined} />);
    const view = await screen.findByRole("region", { name: "Finalized assessment" });
    expect(view).toHaveTextContent("Release the invoice");
    expect(view).toHaveTextContent("told which pool");
    expect(view).toHaveTextContent("R. Okafor");
    expect(view).toHaveTextContent("Estimator profile");
    expect(view).toHaveTextContent("Independent reviewer");
    expect(view).toHaveTextContent("Elapsed wall time");
    expect(screen.getByTestId("finalized-wall")).toHaveTextContent("2 h 30 min");
    expect(screen.getByTestId("finalized-active")).toHaveTextContent("10 min");
    expect(document.getElementById("protocol-decision")).toBeNull();
    expect(document.getElementById("protocol-score")).toBeNull();
  });

  it("amending reopens the form from the finalized answers and keeps the old one listed", async () => {
    const old = finalized({ id: "pas_0", current: false, superseded_by: "pas_1" });
    const now = finalized({ id: "pas_1", supersedes_id: "pas_0" });
    vi.mocked(api.listProtocolAssessments).mockResolvedValue({ items: [old, now] });
    vi.spyOn(api, "saveProtocolSession").mockResolvedValue(session({ version: 2 }));
    const user = userEvent.setup();
    render(<FieldProtocolPanel onClose={() => undefined} />);
    expect(await screen.findByText(/Earlier assessments of this case \(superseded\)/)).toBeInTheDocument();
    expect(document.querySelector('[data-assessment-id="pas_0"][data-current="false"]')).not.toBeNull();

    await user.click(screen.getByRole("button", { name: "Amend this assessment" }));
    const banner = await screen.findByText(/Amending the assessment recorded/);
    expect(banner.closest("#protocol-amending")).toHaveAttribute("data-amends", "pas_1");
    expect(screen.getByLabelText(/1 · One real decision/)).toHaveValue("Release the invoice");
    // The score must be earned again: no finalize until it is rescored.
    expect(screen.queryByRole("button", { name: /Finalize/ })).toBeNull();
  });

  it("joins the latest assessment to a trial", async () => {
    vi.mocked(api.listProtocolAssessments).mockResolvedValue({ items: [finalized()] });
    vi.mocked(api.listTrials).mockResolvedValue({
      items: [{ id: "trl_1", question: "Does the hold cut rework?" } as never],
    });
    const join = vi
      .spyOn(api, "joinProtocolAssessmentToTrial")
      .mockResolvedValue({
        id: "ptl_1",
        protocol_assessment_id: "pas_1",
        trial_id: "trl_1",
        practice_context: {},
        joined_by: null,
        joined_at: "x",
      });
    const user = userEvent.setup();
    render(<FieldProtocolPanel onClose={() => undefined} />);
    const select = await screen.findByLabelText("Trial to join this assessment to");
    await user.selectOptions(select, "trl_1");
    await user.click(screen.getByRole("button", { name: "Join to trial" }));
    await waitFor(() => expect(join).toHaveBeenCalledWith("pas_1", { trial_id: "trl_1" }));
  });
});

describe("finalizing keeps its identity across attempts and amendments", () => {
  const scoredDraft = () =>
    session({
      answers: {
        decision: "Release the invoice",
        cases: "Ordinary released; one hold.",
        cohort: "Next ten exceptions.",
        freeze: "Frozen comparison; stop on any unapproved release.",
      },
      record: RECORD as unknown as Record<string, unknown>,
      version: 2,
    });

  it("retries a finalize whose response was lost with the same request key", async () => {
    vi.mocked(api.getProtocolSession).mockResolvedValue({ session: scoredDraft() });
    const finalize = vi.spyOn(api, "finalizeProtocolAssessment");
    finalize.mockRejectedValueOnce(new ApiError(503, "unavailable", "Network down"));
    finalize.mockResolvedValueOnce(finalized());
    const user = userEvent.setup();
    render(<FieldProtocolPanel onClose={() => undefined} />);
    await user.click(await screen.findByRole("button", { name: "Finalize assessment" }));
    await waitFor(() => expect(finalize).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(document.getElementById("protocol-error")).not.toBeNull());
    await user.click(screen.getByRole("button", { name: "Finalize assessment" }));
    await waitFor(() => expect(finalize).toHaveBeenCalledTimes(2));
    const first = finalize.mock.calls[0]![1];
    const second = finalize.mock.calls[1]![1];
    expect(first.request_key).toBeTruthy();
    expect(second.request_key).toBe(first.request_key);
  });

  it("an amendment names the assessment it supersedes", async () => {
    vi.mocked(api.listProtocolAssessments).mockResolvedValue({ items: [finalized()] });
    vi.spyOn(api, "saveProtocolSession").mockResolvedValue(scoredDraft());
    const finalize = vi.spyOn(api, "finalizeProtocolAssessment").mockResolvedValue(finalized());
    const user = userEvent.setup();
    render(<FieldProtocolPanel onClose={() => undefined} />);
    await user.click(await screen.findByRole("button", { name: "Amend this assessment" }));
    await user.click(await screen.findByRole("button", { name: "Score the session" }));
    await user.click(await screen.findByRole("button", { name: "Finalize amendment" }));
    await waitFor(() => expect(finalize).toHaveBeenCalled());
    expect(finalize.mock.calls[0]![1].supersedes_id).toBe("pas_1");
  });
});

describe("the independent assessor decision", () => {
  const base = {
    id: "asm_1",
    decisions: [],
  } as unknown as Assessment;

  it("needs a named assessor and a rationale, then records the decision", async () => {
    const assess = vi.spyOn(api, "assessAssessment").mockResolvedValue(base);
    const recorded = vi.fn();
    const user = userEvent.setup();
    render(<AssessorDecision assessment={base} onRecorded={recorded} />);
    await user.click(screen.getByRole("button", { name: "Record assessor decision" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Name the independent assessor");
    await user.type(screen.getByLabelText(/Assessor \(must not be the learner\)/), "J. Reviewer");
    await user.click(screen.getByRole("button", { name: "Record assessor decision" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("rationale");
    expect(assess).not.toHaveBeenCalled();

    await user.selectOptions(screen.getByLabelText("Decision"), "rejected");
    await user.type(screen.getByLabelText("Rationale"), "The pool named is not the binding one.");
    await user.click(screen.getByRole("button", { name: "Record assessor decision" }));
    await waitFor(() =>
      expect(assess).toHaveBeenCalledWith("asm_1", {
        assessor: "J. Reviewer",
        decision: "rejected",
        note: "The pool named is not the binding one.",
      }),
    );
    expect(recorded).toHaveBeenCalled();
  });

  it("offers inconclusive and sends it as the decision", async () => {
    const assess = vi.spyOn(api, "assessAssessment").mockResolvedValue(base);
    const user = userEvent.setup();
    render(<AssessorDecision assessment={base} onRecorded={() => undefined} />);
    await user.type(screen.getByLabelText(/Assessor \(must not be the learner\)/), "J. Reviewer");
    await user.selectOptions(screen.getByLabelText("Decision"), "inconclusive");
    await user.type(screen.getByLabelText("Rationale"), "Too little evidence to settle it.");
    await user.click(screen.getByRole("button", { name: "Record assessor decision" }));
    await waitFor(() =>
      expect(assess).toHaveBeenCalledWith(
        "asm_1",
        expect.objectContaining({ decision: "inconclusive" }),
      ),
    );
  });

  it("shows a standing decision apart from the learner's record and surfaces a self-review refusal", async () => {
    const decided = {
      id: "asm_2",
      decisions: [
        {
          id: "adec_1",
          assessment_version: 1,
          assessor: "J. Reviewer",
          assessor_ref: null,
          decision: "accepted",
          note: "Matches the source.",
          independence: "checked",
          supersedes_decision_id: null,
          recorded_at: "2026-12-10T10:00:00Z",
        },
      ],
    } as unknown as Assessment;
    vi.spyOn(api, "assessAssessment").mockRejectedValue(
      new ApiError(422, "assessor_not_independent", "The assessor must not be the learner."),
    );
    const user = userEvent.setup();
    render(<AssessorDecision assessment={decided} onRecorded={() => undefined} />);
    const box = screen.getByRole("group", { name: "Independent assessor decision" });
    expect(box).toHaveAttribute("data-decision", "accepted");
    expect(box).toHaveTextContent("Independent review (not the learner's own record)");
    expect(box).toHaveTextContent("accepted by J. Reviewer");
    await user.type(screen.getByLabelText(/Assessor \(must not be the learner\)/), "Ada");
    await user.type(screen.getByLabelText("Rationale"), "Because.");
    await user.click(screen.getByRole("button", { name: "Record a superseding decision" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("must not be the learner");
  });
});
