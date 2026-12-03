/**
 * The three-way merge behind the conflict sheet.
 *
 * The rule this file exists to protect: **no local text is destroyed**. When the
 * two sides overlap, both versions are kept in the merged text, labelled. A merge
 * that silently picks a winner is the failure the ticket names.
 */
import { describe, expect, it } from "vitest";
import { mergeLine, mergeTexts } from "../../src/sync/conflict_sheet";

describe("mergeTexts", () => {
  it("returns the other side when this side did not change anything", () => {
    const result = mergeTexts("alpha\nbeta", "alpha\nbeta", "alpha\nbeta, theirs");
    expect(result.text).toBe("alpha\nbeta, theirs");
    expect(result.clean).toBe(true);
    expect(result.conflicts).toBe(0);
  });

  it("keeps my text when the other side did not change anything", () => {
    const result = mergeTexts("alpha\nbeta", "alpha\nmine", "alpha\nbeta");
    expect(result.text).toBe("alpha\nmine");
    expect(result.clean).toBe(true);
  });

  it("combines edits to different lines without asking the person", () => {
    const base = "one\ntwo\nthree\nfour";
    const mine = "one\ntwo\nMINE\nfour";
    const theirs = "one\nTHEIRS\nthree\nfour";
    const result = mergeTexts(base, mine, theirs);
    expect(result.clean).toBe(true);
    expect(result.conflicts).toBe(0);
    // Both changes survive.
    expect(result.text).toContain("MINE");
    expect(result.text).toContain("THEIRS");
    expect(result.text.split("\n")).toHaveLength(4);
  });

  it("keeps both sides, labelled, when they changed the same lines", () => {
    const result = mergeTexts("the line", "my line", "their line");
    expect(result.clean).toBe(false);
    expect(result.conflicts).toBe(1);
    // Neither text is lost: both appear, marked.
    expect(result.text).toContain("my line");
    expect(result.text).toContain("their line");
    expect(result.text).toContain("<<<<<<< your text");
    expect(result.text).toContain(">>>>>>> current version");
  });

  it("does not duplicate an unchanged line into a conflict block", () => {
    const base = "keep this\nthen the changed part";
    const mine = "keep this\nthen MY version";
    const theirs = "keep this\nthen THEIR version";
    const result = mergeTexts(base, mine, theirs);
    expect(result.text.match(/keep this/g)).toHaveLength(1);
    expect(result.text).toContain("MY version");
    expect(result.text).toContain("THEIR version");
  });

  it("keeps both insertions at the same point, flagged because the order is ambiguous", () => {
    const base = "header\nfooter";
    const mine = "header\nmy section\nfooter";
    const theirs = "header\ntheir section\nfooter";
    const result = mergeTexts(base, mine, theirs);
    // Both survive…
    expect(result.text).toContain("my section");
    expect(result.text).toContain("their section");
    expect(result.text.indexOf("my section")).toBeLessThan(
      result.text.indexOf("their section"),
    );
    // …and the result says it needs a decision, because there is no fact about
    // which paragraph should come first.
    expect(result.clean).toBe(false);
    expect(result.conflicts).toBe(1);
  });

  it("is stable when both sides are identical", () => {
    const result = mergeTexts("a", "same", "same");
    expect(result).toEqual({ text: "same", conflicts: 0, clean: true });
  });

  it("handles an empty base (a field that was blank)", () => {
    const result = mergeTexts("", "first words", "other words");
    expect(result.text).toContain("first words");
    expect(result.text).toContain("other words");
    expect(result.conflicts).toBe(1);
  });

  it("treats an added trailing newline as content, not a conflict with itself", () => {
    const result = mergeTexts("line", "line\nmore", "line");
    expect(result.text).toBe("line\nmore");
    expect(result.clean).toBe(true);
  });
});

describe("mergeLine", () => {
  it("takes the changed side when only one side changed", () => {
    expect(mergeLine("Title", "Title", "Their title")).toEqual({
      value: "Their title", conflicted: false,
    });
    expect(mergeLine("Title", "My title", "Title")).toEqual({
      value: "My title", conflicted: false,
    });
  });

  it("keeps my title and reports a conflict when both renamed it", () => {
    expect(mergeLine("Title", "My title", "Their title")).toEqual({
      value: "My title", conflicted: true,
    });
  });
});
