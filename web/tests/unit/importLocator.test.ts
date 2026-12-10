import { describe, expect, it } from "vitest";
import { recordLabel, recordRange, recordText, sourceLines } from "../../src/domain/importLocator";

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
});
