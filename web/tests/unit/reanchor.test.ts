import { describe, expect, it } from "vitest";
import { ApiError } from "../../src/api/client";
import {
  EVIDENCE_CHANGED_NOTICE,
  evidenceRefusal,
  findQuoteSpans,
  quoteLengthRefusal,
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
    const spans = findQuoteSpans(text, "The supplier confirms stock");
    expect(spans).toHaveLength(1);
    expect([spans[0].start, spans[0].end]).toEqual([2, 2 + Array.from("The supplier confirms stock").length]);
  });

  it("is null when the quoted text is gone", () => {
    expect(findQuoteSpans("A later note that says something else.", "confirms stock only after")).toEqual([]);
    expect(findQuoteSpans("anything", "")).toEqual([]);
  });

  it("reports every occurrence and never picks one (R2 bug-4 repro)", () => {
    const quote = "The supplier confirms stock only after the deposit clears";
    const text = `Note: ${quote}. ${"y".repeat(300)}Intro. ${quote}. Tail.`;
    const spans = findQuoteSpans(text, quote);
    expect(spans.map((span) => span.start)).toEqual([6, text.lastIndexOf(quote)]);
    expect(spans[0].before).toBe("Note: ");
    expect(spans[1].before.endsWith("Intro. ")).toBe(true);
  });

  it("refuses a quote the locator would reject for its length", () => {
    expect(quoteLengthRefusal("short")).toContain("8 to 240");
    expect(quoteLengthRefusal("x".repeat(241))).toContain("8 to 240");
    // R3-3: four emoji are 8 UTF-16 units but 4 code points, as the server counts them.
    expect(quoteLengthRefusal("😀😀😀😀")).toContain("8 to 240");
    expect(quoteLengthRefusal("A perfectly good quote.")).toBeNull();
  });
});
