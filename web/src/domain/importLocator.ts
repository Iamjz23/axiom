/**
 * Where an imported event came from in the stored source file (R5-1).
 *
 * A CSV record is not a line: a quoted field may contain line breaks, so one
 * record can span several physical lines and every line after it is further down
 * the file than the record count says. The server stores the physical start and
 * end line and the record ordinal; this reads them and cuts the whole record out
 * of the source text. An event stored before they were recorded has only the
 * locator text ("line 3"), which counted records, so it is shown as such.
 */

export type LocatorEvent = {
  row_locator: string;
  line_start?: number | null;
  line_end?: number | null;
  record_ordinal?: number | null;
  /** R6-1: "record_count" when the server could not recover a physical line range. */
  line_basis?: "physical" | "record_count";
};

/** R6-1: shown beside every locator that counts records instead of naming a line. */
export const RECORD_COUNT_CAVEAT =
  "This locator is a record count, not a line number: a quoted field that spans lines moves every later line.";

const RECORD_COUNT_LABEL = "record count, not a line number";

export type RecordRange = {
  start: number;
  end: number;
  ordinal: number | null;
  /** True when the range came from the old locator text, which counted records. */
  legacy: boolean;
};

/** The physical line range of an event's record, or null when nothing names one. */
export function recordRange(event: LocatorEvent): RecordRange | null {
  if (
    event.line_basis !== "record_count" &&
    typeof event.line_start === "number" &&
    event.line_start >= 1
  ) {
    const end =
      typeof event.line_end === "number" && event.line_end >= event.line_start
        ? event.line_end
        : event.line_start;
    return { start: event.line_start, end, ordinal: event.record_ordinal ?? null, legacy: false };
  }
  const match = event.row_locator.match(/^lines?\s+(\d+)(?:\s*-\s*(\d+))?$/i);
  if (!match) return null;
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : start;
  return start >= 1 && end >= start ? { start, end, ordinal: null, legacy: true } : null;
}

/**
 * The source split the way the server counted its lines: `\r\n`, a lone `\r` and `\n`
 * each end one line (the reader treats a lone `\r` as a line break, R6-3), and a
 * leading byte-order mark is not part of the first line (R6-4).
 */
export function sourceLines(text: string): string[] {
  return text.replace(/^\ufeff/, "").split(/\r\n|\r|\n/);
}

/** The whole record, every physical line it occupies, joined with a line break. */
export function recordText(lines: string[], event: LocatorEvent): string {
  const range = recordRange(event);
  if (!range) return "(no locator)";
  const found = lines.slice(range.start - 1, range.end);
  if (found.length === 0 || found.length < range.end - range.start + 1) {
    return "(the line is no longer in the file)";
  }
  return found.join("\n");
}

/** A short label: "lines 3-5 (record 2)" or "line 2". */
export function recordLabel(event: LocatorEvent): string {
  const range = recordRange(event);
  if (!range) return event.row_locator;
  const where = range.end > range.start ? `lines ${range.start}-${range.end}` : `line ${range.start}`;
  if (range.legacy) return `${where} (${RECORD_COUNT_LABEL})`;
  return range.ordinal !== null ? `${where} (record ${range.ordinal})` : where;
}
