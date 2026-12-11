// @vitest-environment jsdom
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, type Trial } from "../../src/api/client";
import {
  HISTORICAL_LABEL,
  historicalOnly,
  observationHeading,
} from "../../src/domain/trialEvidence";
import { FieldTrialPanel } from "../../src/panels/FieldTrialPanel";
import { useBlueprint } from "../../src/state/blueprint";

/** PROOF-2: a legacy "saved $2,000" reopens verbatim as a historical report, amount unresolved. */

function trial(observations: NonNullable<Trial["observations"]>): Trial {
  return {
    id: "trial_1",
    blueprint_id: "bp1",
    decision_run_id: null,
    basis: "operator_replay",
    owner_role: "AP lead",
    question: "Does earlier receipt matching release more exceptions?",
    eligible: "Duplicate-flag exceptions",
    excluded: "",
    sample_rule: "Next consecutive eligible cases",
    prediction: "Clerk time falls",
    rival: "Supplier confirmation arrives too late",
    measures: ["released_cases"],
    stop_if: "Any unapproved release",
    observed: "saved $2,000",
    operator_verdict: "pending",
    next_review: null,
    approver: null,
    stopper: null,
    period: null,
    exception_handling: null,
    rollback: null,
    controls_complete: false,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    observations,
  } as unknown as Trial;
}

const LEGACY = {
  id: "obs_legacy",
  observed: "saved $2,000",
  operator_verdict: "pending" as const,
  status: "pending" as const,
  measurements: [],
  provenance: [],
  recorded_at: "2026-01-02T00:00:00Z",
  historical_report: true,
  amount_state: "unresolved" as const,
};
const TYPED = {
  ...LEGACY,
  id: "obs_typed",
  observed: "9 of 12 released",
  historical_report: false,
  amount_state: null,
  recorded_by: "Ana",
};

describe("the historical-report label", () => {
  it("is on only when every observation is an untyped legacy text", () => {
    expect(historicalOnly(trial([LEGACY]))).toBe(true);
    expect(observationHeading(trial([LEGACY]))).toBe("Historical report");
    expect(historicalOnly(trial([LEGACY, TYPED]))).toBe(false);
    expect(observationHeading(trial([LEGACY, TYPED]))).toBe("Observed");
    expect(historicalOnly(trial([]))).toBe(false);
  });
});

describe("FieldTrialPanel with a legacy observation", () => {
  beforeEach(() => {
    useBlueprint.setState({ blueprintId: "bp1" });
    vi.spyOn(api, "listDecisionRuns").mockResolvedValue({ items: [] } as never);
    vi.spyOn(api, "listOutcomePatterns").mockResolvedValue({ items: [] } as never);
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows the text verbatim, labels it historical and offers no Verify", async () => {
    vi.spyOn(api, "listTrials").mockResolvedValue({ items: [trial([LEGACY])] } as never);
    render(<FieldTrialPanel onClose={() => {}} />);
    await waitFor(() => expect(document.getElementById("trial-observed-trial_1")).not.toBeNull());
    const observed = document.getElementById("trial-observed-trial_1") as HTMLElement;
    expect(observed.textContent).toContain("Historical report:");
    expect(observed.textContent).toContain("saved $2,000");
    expect(observed.textContent).toContain(HISTORICAL_LABEL);
    expect(observed.textContent).not.toContain("Observed:");
    expect(document.querySelectorAll('[data-observation="obs_legacy"] [data-historical-report]'))
      .toHaveLength(1);
    expect(
      (document.getElementById("trial-verify-trial_1") as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("positive control: a typed, attributed observation is shown as observed and can be verified", async () => {
    vi.spyOn(api, "listTrials").mockResolvedValue({ items: [trial([TYPED])] } as never);
    render(<FieldTrialPanel onClose={() => {}} />);
    await waitFor(() => expect(document.getElementById("trial-observed-trial_1")).not.toBeNull());
    const observed = document.getElementById("trial-observed-trial_1") as HTMLElement;
    expect(observed.textContent).toContain("Observed:");
    expect(observed.textContent).not.toContain(HISTORICAL_LABEL);
    expect(
      (document.getElementById("trial-verify-trial_1") as HTMLButtonElement).disabled,
    ).toBe(false);
  });
});
