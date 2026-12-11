import { describe, expect, it } from "vitest";
import type { SourceSummary } from "../../src/api/client";
import { buildEvidenceManifest } from "../../src/domain/evidenceManifest";
import type { BoardNode } from "../../src/domain/types";

function source(id: string, version: number, sha256: string): SourceSummary {
  return {
    id,
    title: "Supplier note",
    source_key: "supplier",
    author: null,
    source_type: "pasted",
    captured_at: "2026-12-01T00:00:00Z",
    as_of: null,
    url: null,
    sha256,
    share_scope: "private",
    version,
  };
}

function card(id: string, data: Record<string, unknown>): BoardNode {
  return {
    id,
    type: "card",
    position: { x: 0, y: 0 },
    data: { family: "evidence", title: id, ...data },
  } as BoardNode;
}

describe("the evidence manifest a freeze submits", () => {
  const sources = [source("src_a", 2, "a".repeat(64)), source("src_b", 1, "b".repeat(64))];

  it("pins each evidence card and the source version it is bound to", () => {
    const nodes = [
      card("ev-1", { sourceId: "src_a" }),
      card("ev-2", { review: "assumed" }),
      { id: "step", type: "card", position: { x: 0, y: 0 }, data: { family: "process", title: "Step" } },
    ] as BoardNode[];
    expect(buildEvidenceManifest(nodes, sources)).toEqual([
      { kind: "evidence_card", id: "ev-1" },
      { kind: "source", id: "src_a", version: 2, sha256: "a".repeat(64) },
      { kind: "evidence_card", id: "ev-2" },
    ]);
  });

  it("pins a source once however many cards quote it", () => {
    const nodes = [card("ev-1", { sourceId: "src_b" }), card("ev-2", { sourceId: "src_b" })];
    const entries = buildEvidenceManifest(nodes, sources);
    expect(entries.filter((entry) => entry.kind === "source")).toHaveLength(1);
    expect(entries.filter((entry) => entry.kind === "evidence_card")).toHaveLength(2);
  });

  it("leaves a source the panel has not loaded to the server instead of inventing a version", () => {
    expect(buildEvidenceManifest([card("ev-1", { sourceId: "src_unknown" })], sources)).toEqual([
      { kind: "evidence_card", id: "ev-1" },
    ]);
  });

  it("is empty when the board has no evidence", () => {
    expect(buildEvidenceManifest([], sources)).toEqual([]);
  });
});
