import { describe, expect, it } from "vitest";
import { ApiError } from "../../src/api/client";
import {
  EVIDENCE_CHANGED_NOTICE,
  evidenceRefusal,
  findQuoteSpan,
  staleSourceMoves,
} from "../../src/domain/reanchor";

const CHANGE = {
  kind: "source",
  id: "src_old",
  title: "Supplier note",
  pinned_version: 1,
  current_version: 2,
  current_id: "src_new",
};

describe("the evidence_* refusal of a freeze (S7)", () => {
  it("names the moved sources of an evidence_stale 409 so stale cards can be re-anchored", () => {
    const problem = new ApiError(409, "evidence_stale", "moved", {
      code: "evidence_stale",
      details: { changes: [CHANGE, { kind: "field_log", id: "log_1" }] },
    });
    const refusal = evidenceRefusal(problem.code, problem.body);
    expect(refusal?.moves).toEqual([CHANGE]);
    expect(refusal?.notice).toMatch(/newer version/);
    expect(refusal?.notice).toMatch(/nothing was frozen/);
  });

  it("keeps the generic notice, with no stale cards, for the other evidence codes", () => {
    for (const code of ["evidence_not_found", "evidence_version_mismatch"]) {
      const refusal = evidenceRefusal(code, { details: { changes: [CHANGE] } });
      expect(refusal).toEqual({ notice: EVIDENCE_CHANGED_NOTICE, moves: [] });
    }
  });

  it("leaves every other refusal to the caller", () => {
    expect(evidenceRefusal("stale_comparison", {})).toBeNull();
    expect(evidenceRefusal("policy_mismatch", {})).toBeNull();
  });

  it("ignores a change the panel cannot act on", () => {
    expect(staleSourceMoves({})).toEqual([]);
    expect(staleSourceMoves({ details: { changes: [{ kind: "source", id: "x" }] } })).toEqual([]);
  });
});

describe("finding the quote in the newer version", () => {
  it("returns code-point offsets, not UTF-16 units", () => {
    const text = "🚚 The supplier confirms stock after the deposit.";
    const span = findQuoteSpan(text, "The supplier confirms stock", 0);
    expect(span).toEqual({ start: 2, end: 2 + Array.from("The supplier confirms stock").length, occurrences: 1 });
  });

  it("is null when the quoted text is gone", () => {
    expect(findQuoteSpan("A later note that says something else.", "confirms stock only after")).toBeNull();
    expect(findQuoteSpan("anything", "")).toBeNull();
  });

  it("prefers the occurrence nearest the old offset", () => {
    const text = "same words. filler filler filler. same words.";
    const later = findQuoteSpan(text, "same words.", text.lastIndexOf("same words."));
    expect(later?.start).toBe(text.lastIndexOf("same words."));
    expect(later?.occurrences).toBe(2);
  });
});
