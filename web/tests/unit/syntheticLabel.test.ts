import { describe, expect, it } from "vitest";
import {
  SYNTHETIC_LABEL,
  documentMarkdown,
  isSyntheticBoard,
  type DocumentKind,
} from "../../src/domain/documents";
import {
  composeOutward,
  type OutwardBoard,
  type OutwardDestination,
  type OutwardEnvelope,
} from "../../src/domain/outwardEnvelope";
import { FACT_IDS } from "../../src/domain/permittedFacts";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import type { BoardNode } from "../../src/domain/types";

/**
 * PROOF-2: "A synthetic case can be useful for rehearsal and carries its synthetic label in
 * every export." Every assertion below reads the bytes the builder produced for a
 * destination, never a flag on the way to them. The positive control is a real case, which
 * must not be labelled.
 */

const NOW = Date.parse("2026-12-09T10:00:00Z");
const KINDS: DocumentKind[] = ["interview", "pilot", "product", "disposition"];
const DESTINATIONS: OutwardDestination[] = ["markdown", "print", "provider", "clipboard"];

const envelope = (
  destination: OutwardDestination,
  overrides: Partial<OutwardEnvelope> = {},
): OutwardEnvelope => ({
  envelope_id: "env_syn",
  generation_id: "gen_0123456789abcdef",
  blueprint_id: "bp_1",
  branch_id: "br_1",
  branch_revision: 3,
  destination,
  policy_revision: "p".repeat(64),
  issued_at: "2026-12-09T09:59:00Z",
  expires_at: "2026-12-09T10:04:00Z",
  sources: [
    { id: "src-root", source_key: "k", version: 1, scope: "shareable", captured_at: "2026-12-01T00:00:00Z" },
  ],
  logs: [],
  blocked: [],
  reasons: {},
  restricted: false,
  permitted_fact_ids: [...FACT_IDS],
  withheld_fact_ids: [],
  permitted_claim_ids: [],
  permitted_fingerprint: "f".repeat(64),
  ...overrides,
});

const board = (nodes: BoardNode[]): OutwardBoard => ({
  title: "Shelf labels",
  route: "individual",
  requestedUnits: 10,
  nodes,
  edges: seedEdges,
  revision: 3,
  saved: true,
  branchName: "this branch",
  blueprintId: "bp_1",
  branchId: "br_1",
  selection: null,
  baseline: { side: null, unavailable: null },
});

// The same seed with every training-fixture source replaced by a real record.
const realNodes: BoardNode[] = seedNodes.map((node) =>
  node.data.sourceTitle
    ? { ...node, data: { ...node.data, sourceTitle: "Controller's AP export, Nov 2026" } }
    : node,
);

function build(
  kind: DocumentKind,
  destination: OutwardDestination,
  nodes: BoardNode[],
  overrides: Partial<OutwardEnvelope> = {},
) {
  const result = composeOutward({
    envelope: envelope(destination, overrides),
    kind,
    destination,
    board: board(nodes),
    now: NOW,
  });
  if (!result.ok) throw new Error(`refused: ${result.refusal.code}`);
  return result.artifact;
}

describe("a synthetic case carries its label in every export", () => {
  it("the seed is recognised as synthetic and the real copy is not", () => {
    expect(isSyntheticBoard(seedNodes)).toBe(true);
    expect(isSyntheticBoard(realNodes)).toBe(false);
    expect(isSyntheticBoard([])).toBe(false);
  });

  for (const kind of KINDS) {
    for (const destination of DESTINATIONS) {
      it(`${kind} for ${destination}: the built bytes and the printed view both say so`, () => {
        const artifact = build(kind, destination, seedNodes);
        // The Markdown file's bytes.
        expect(artifact.markdown).toContain(`**${SYNTHETIC_LABEL}.**`);
        // The preview and the print sheet render the subtitle and the title.
        expect(artifact.view.subtitle.startsWith(SYNTHETIC_LABEL)).toBe(true);
        expect(artifact.view.synthetic).toBe(true);
        // Re-serialising the view gives the same file: no second path drops the label.
        expect(documentMarkdown(artifact.view)).toBe(artifact.markdown);
      });
    }
  }

  it("positive control: a real case is not labelled in any kind or destination", () => {
    for (const kind of KINDS) {
      for (const destination of DESTINATIONS) {
        const artifact = build(kind, destination, realNodes);
        expect(artifact.markdown).not.toContain(SYNTHETIC_LABEL);
        expect(artifact.view.subtitle).not.toContain(SYNTHETIC_LABEL);
        expect(artifact.view.synthetic).toBeUndefined();
      }
    }
  });

  it("an envelope that names every stored source synthetic labels even a board of real-looking cards", () => {
    for (const kind of KINDS) {
      const artifact = build(kind, "markdown", realNodes, { synthetic: true });
      expect(artifact.markdown).toContain(SYNTHETIC_LABEL);
      expect(artifact.view.subtitle.startsWith(SYNTHETIC_LABEL)).toBe(true);
    }
  });

  it("a permission withdrawal does not remove the label", () => {
    const artifact = build("pilot", "print", seedNodes, {
      restricted: true,
      permitted_fact_ids: [],
      withheld_fact_ids: FACT_IDS.filter((fact) => fact !== "claims"),
    });
    expect(artifact.markdown).toContain(SYNTHETIC_LABEL);
  });
});
