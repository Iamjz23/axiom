import { describe, expect, it, vi } from "vitest";
import { hashText, semanticCanonical, semanticDigest } from "../../src/domain/semantic";
import type { BoardNode } from "../../src/domain/types";

type Row = { id: string; route: string; source?: string | null; extra?: unknown };
function data(n: number): Row[] {
  return Array.from({ length: n }, (_, i) => ({
    source: i % 2 === 0 ? "footnote" + i : undefined,
    route: i % 5 ? "standard" : "exception", id: "case-" + i + "-Ω",
  }));
}
function board(rows: Row[], x = 0): BoardNode[] {
  return [{ id: "d", position: { x, y: 0 }, data: { family: "decision", title: "Test", observedCases: rows } }] as BoardNode[];
}
// Independent reference, not the optimized path. These fields are in canonical key order.
function original(rows: Row[]) {
  return JSON.stringify({ edges: [], nodes: [{ data: { family: "decision",
    observedCases: rows.map(({ id, route, source }) => ({ id, route, source })) }, id: "d" }] });
}

describe("ordered cohort semantics stay identical on a hot board", () => {
  it("does not re-encode thousands of unchanged records on the next drag frame", () => {
    const rows = data(10000);
    const expected = original(rows);
    const first = semanticCanonical(board(rows), []);
    expect(first).toBe(expected);
    const encode = vi.spyOn(JSON, "stringify");
    let calls: number;
    try {
      semanticDigest(board(rows, 420), []);
      calls = encode.mock.calls.length;
    } finally {
      encode.mockRestore();
    }
    expect(calls).toBeLessThan(100);
    expect(semanticDigest(board(rows, 420), [])).toBe(hashText(expected));
  });

  it("sees edits, reorder, explicit null, omitted source and new keys on a reused array", () => {
    const rows = data(400);
    const nodes = board(rows);
    const check = () => expect(semanticCanonical(nodes, [])).toBe(original(rows));
    check();
    rows[250].source = "changed";
    check();
    rows[10].route = "unknown";
    check();
    rows[15].source = null;
    check();
    delete rows[15].source;
    check();
    rows[20].id = "escaped quote \" and backslash \\";
    check();
    rows.reverse();
    check();
    rows.pop();
    check();
    const before = semanticCanonical(nodes, []);
    rows[3].extra = { future: "unknown" };
    expect(semanticCanonical(nodes, [])).not.toBe(before);
    delete rows[3].extra;
    check();
  });

  it("does not freeze caller data or mutate a deeply frozen ordered table", () => {
    const rows = data(1000);
    const text = original(rows);
    semanticDigest(board(rows), []);
    expect(Object.isFrozen(rows[0])).toBe(false);
    rows.forEach(row => Object.freeze(row));
    Object.freeze(rows);
    expect(semanticCanonical(board(rows), [])).toBe(text);
    expect(semanticCanonical(board(rows), [])).toBe(text);
  });
});
