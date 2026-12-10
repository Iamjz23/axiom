import { describe, expect, it } from "vitest";
import {
  RECORD_COUNT_CAVEAT,
  recordLabel,
  recordRange,
  recordText,
  sourceLines,
} from "../../src/domain/importLocator";
import { columnsOf } from "../../src/panels/ImportReview";

const SOURCE =
  'case,activity,qty,note\r\nC1,open,1,plain\r\nC2,open,2,"first\r\nsecond\r\nthird"\r\nC3,open,3,plain\r\n';

describe("importLocator (R5-1)", () => {
  const lines = sourceLines(SOURCE);

  it("reads the whole multi-line record the server located", () => {
    const event = { row_locator: "lines 3-5", line_start: 3, line_end: 5, record_ordinal: 2 };
    expect(recordText(lines, event)).toBe('C2,open,2,"first\nsecond\nthird"');
    expect(recordLabel(event)).toBe("lines 3-5 (record 2)");
  });

  it("is not fooled by the record count after a multi-line field", () => {
    const third = { row_locator: "line 6", line_start: 6, line_end: 6, record_ordinal: 3 };
    expect(recordText(lines, third)).toBe("C3,open,3,plain");
    // The old reading, record number + 1, would have shown the closing line.
    expect(lines[3]).toBe("second");
  });

  it("falls back to the locator text for an event stored before the range was kept", () => {
    expect(recordRange({ row_locator: "line 2" })).toEqual({
      start: 2,
      end: 2,
      ordinal: null,
      legacy: true,
    });
    expect(recordRange({ row_locator: "lines 3-5" })?.end).toBe(5);
    expect(recordText(lines, { row_locator: "line 2" })).toBe("C1,open,1,plain");
  });

  it("says so when nothing names a line or the line is gone", () => {
    expect(recordText(lines, { row_locator: "somewhere" })).toBe("(no locator)");
    expect(recordText(lines, { row_locator: "line 99", line_start: 99, line_end: 99 })).toBe(
      "(the line is no longer in the file)",
    );
  });

  it("labels a locator that counts records as exactly that (R6-1)", () => {
    expect(recordLabel({ row_locator: "line 3" })).toBe("line 3 (record count, not a line number)");
    // A server that could not recover the range says so even when a number is present.
    const unresolved = { row_locator: "line 4", line_start: 4, line_basis: "record_count" as const };
    expect(recordRange(unresolved)?.legacy).toBe(true);
    expect(recordLabel(unresolved)).toContain("record count, not a line number");
    expect(RECORD_COUNT_CAVEAT).toContain("record count, not a line number");
    // A recovered range reads as a physical line again.
    const recovered = { row_locator: "line 4", line_start: 3, line_end: 5, record_ordinal: 2, line_basis: "physical" as const };
    expect(recordLabel(recovered)).toBe("lines 3-5 (record 2)");
  });

  it("counts a lone carriage return and a BOM the way the server reads them (R6-3, R6-4)", () => {
    expect(sourceLines("\ufeffa,b\rc,d\r\ne,f\n")).toEqual(["a,b", "c,d", "e,f", ""]);
  });
});

describe("columnsOf (R6-4)", () => {
  it("reads a quoted first header after a byte-order mark and keeps a delimiter inside a name", () => {
    expect(columnsOf('\ufeff"case","note, long",qty\r\nC1,x,1', ",")).toEqual(["case", "note, long", "qty"]);
    expect(columnsOf("case;qty\rC1;1", ";")).toEqual(["case", "qty"]);
  });
});
