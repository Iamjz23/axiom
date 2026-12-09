import { describe, expect, it } from "vitest";
import type { DecisionRun } from "../../src/api/client";
import { historicalRunView, policyDigestsSweep, verificationLabel } from "../../src/domain/historicalRun";

/**
 * Drift D-23 / handbook M1.3: a recorded run is shown as the signed-off
 * historical display with its replay status. The builder is pure: it reads the
 * stored record and nothing else, so no later edit can change what it shows.
 */
function recorded(overrides: Partial<DecisionRun> = {}): DecisionRun {
  return {
    id: "run_abc123",
    blueprint_id: "bp_1",
    baseline_branch_id: "br_base",
    baseline_rev: 7,
    candidate_branch_id: "br_fork",
    candidate_rev: 2,
    metric: "weekly_contribution_delta",
    engine_version: "serial-week/1",
    output: {
      baseline: { name: "Baseline", rev: 7 },
      candidate: { name: "Faster print", rev: 2 },
      comparable: true,
      reasons: [],
      verdict: "right",
      verdict_reason: "Faster print dominates Baseline: feasible and better on served units.",
      rows: [
        { label: "Served units", left: "1", right: "6", delta: "+5" },
        { label: "Weekly contribution", left: "CAD 12", right: "CAD 72", delta: "+CAD 60" },
      ],
      sweep: {
        summary: "The candidate is preferred wherever the two sides differ between 0 and 16.",
        limits: ["3 of 17 tested values are unknown on at least one side."],
        from: 0,
        to: 16,
        requestedFrom: 0,
        requestedTo: 20,
        unit: "requested units",
        usable: 14,
        unknown: 3,
        ineligible: 0,
      },
    },
    baseline_snapshot: null,
    candidate_snapshot: null,
    contract: null,
    evidence_manifest: null,
    case_set: [6],
    input_fingerprint: "f".repeat(64),
    policy_version: "axiom-run-policy/3",
    verification_status: "verified",
    verification: {
      status: "verified",
      output_digest: "abc",
      replay_digest: "abc",
      runner: "local",
    },
    created_at: "2026-12-09T10:00:00Z",
    ...overrides,
  };
}

describe("rebuilding a recorded run", () => {
  it("shows the stored rows, revision pair, versions and replay status", () => {
    const view = historicalRunView(recorded());
    expect(view.heading).toBe("Historical run");
    expect(view.notice).toContain("not recomputed");
    expect(view.revisionPair).toBe("revision 7 → revision 2");
    expect(view.baselineName).toBe("Baseline");
    expect(view.candidateName).toBe("Faster print");
    expect(view.engineVersion).toBe("serial-week/1");
    expect(view.policyVersion).toBe("axiom-run-policy/3");
    expect(view.verification).toMatchObject({
      status: "verified",
      label: "verified by local replay",
      digestsAgree: true,
    });
    expect(view.rows).toEqual([
      { label: "Served units", left: "1", right: "6", delta: "+5" },
      { label: "Weekly contribution", left: "CAD 12", right: "CAD 72", delta: "+CAD 60" },
    ]);
    expect(view.verdictReason).toContain("dominates");
    expect(view.missing).toEqual([]);
  });

  it("carries the recorded sweep summary, coverage, omitted count and limits", () => {
    const view = historicalRunView(recorded());
    expect(view.sweep?.summary).toContain("preferred wherever");
    expect(view.sweep?.coverage).toBe(
      "Tested 0–16 of 0–20 requested units; 14 comparable, 3 unknown, 0 ineligible; 4 requested value(s) omitted.",
    );
    expect(view.sweep?.omitted).toBe(4);
    expect(view.sweep?.limits).toEqual(["3 of 17 tested values are unknown on at least one side."]);
  });

  it("names a mismatch and an unreplayed run, never as verified", () => {
    const mismatch = historicalRunView(
      recorded({
        verification_status: "mismatch",
        verification: { status: "mismatch", reason: "digests differ", output_digest: "a", replay_digest: "b" },
      }),
    );
    expect(mismatch.verification.label).toBe("MISMATCH: replay disagreed");
    expect(mismatch.verification.reason).toBe("digests differ");
    expect(mismatch.verification.digestsAgree).toBe(false);

    const unverified = historicalRunView(recorded({ verification_status: undefined, verification: null }));
    expect(unverified.verification.status).toBe("historical_unverified");
    expect(unverified.verification.label).toBe("historical: not replayed");
    expect(unverified.verification.digestsAgree).toBeNull();
    expect(verificationLabel(undefined)).toBe("historical: not replayed");
  });

  it("a run frozen without the stale check never reads as plain verified (R1-5)", () => {
    const skipped = historicalRunView(
      recorded({
        verification_status: "verified",
        verification: { status: "verified", stale_check: "unchecked" },
      }),
    );
    expect(skipped.verification.staleCheck).toBe("unchecked");
    expect(skipped.verification.label).toBe("verified by local replay · stale check skipped");
    expect(verificationLabel("verified", "unchecked")).toContain("stale check skipped");
    expect(verificationLabel("historical_unverified", "unchecked")).toContain("stale check skipped");
    expect(verificationLabel("verified", "checked")).toBe("verified by local replay");
    expect(verificationLabel("verified")).toBe("verified by local replay");
    const checked = historicalRunView(
      recorded({
        verification_status: "verified",
        verification: { status: "verified", stale_check: "checked" },
      }),
    );
    expect(checked.verification.label).toBe("verified by local replay");
  });

  it("says what an older record never stored instead of inventing it", () => {
    const old = historicalRunView(
      recorded({
        policy_version: null,
        output: { rows: [{ label: "Served units", left: "8", right: "0" }], comparable: false, reasons: ["The currencies differ."] },
      }),
    );
    expect(old.sweep).toBeNull();
    expect(old.missing).toContain("This record stored no sensitivity sweep.");
    expect(old.policyVersion).toBeNull();
    expect(old.comparable).toBe(false);
    expect(old.reasons).toEqual(["The currencies differ."]);
    expect(old.rows[0]).toEqual({ label: "Served units", left: "8", right: "0", delta: null });
    expect(old.baselineName).toBe("Baseline");

    const empty = historicalRunView(recorded({ output: {} }));
    expect(empty.rows).toEqual([]);
    expect(empty.missing).toContain("This record stored no comparison rows.");
  });

  it("reads only the record: the same run always rebuilds the same view", () => {
    const run = recorded();
    const before = JSON.stringify(run);
    const first = historicalRunView(run);
    const second = historicalRunView(run);
    expect(second).toEqual(first);
    // Opening a run never rewrites it.
    expect(JSON.stringify(run)).toBe(before);
  });
});

describe("the recorded sweep says whether it was replayed (R2-1)", () => {
  it("is replayed only for a verified serial run under a policy that digests it", () => {
    const fresh = historicalRunView(recorded({ policy_version: "axiom-run-policy/4" }));
    expect(fresh.sweep?.provenance).toBe("replayed");
    expect(fresh.sweep?.provenanceLabel).toContain("recomputed");

    const older = historicalRunView(recorded({ policy_version: "axiom-run-policy/3" }));
    expect(older.sweep?.provenance).toBe("recorded_not_replayed");
    expect(older.sweep?.provenanceLabel).toContain("recorded, not replayed");

    const unrecorded = historicalRunView(recorded({ policy_version: null }));
    expect(unrecorded.sweep?.provenance).toBe("recorded_not_replayed");

    const mismatch = historicalRunView(
      recorded({ policy_version: "axiom-run-policy/4", verification_status: "mismatch" }),
    );
    expect(mismatch.sweep?.provenance).toBe("recorded_not_replayed");

    const unverified = historicalRunView(
      recorded({ policy_version: "axiom-run-policy/4", verification_status: "historical_unverified" }),
    );
    expect(unverified.sweep?.provenance).toBe("recorded_not_replayed");
  });

  it("reads a policy number the way the server does", () => {
    expect(policyDigestsSweep("axiom-run-policy/4")).toBe(true);
    expect(policyDigestsSweep("axiom-run-policy/12")).toBe(true);
    expect(policyDigestsSweep("axiom-run-policy/3")).toBe(false);
    expect(policyDigestsSweep(null)).toBe(false);
    expect(policyDigestsSweep("nonsense")).toBe(false);
  });
});
