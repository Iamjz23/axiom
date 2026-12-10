import { describe, expect, it } from "vitest";
import {
  checkPrepared,
  MAX_ENVELOPE_BACKOFF_MS,
  MIN_ENVELOPE_REFRESH_MS,
  composeOutward,
  ENVELOPE_REFRESH_MARGIN_RATIO,
  MIN_ENVELOPE_REFRESH_MARGIN_MS,
  envelopeHeldDuringRefresh,
  envelopeRefreshDelay,
  parseEnvelope,
  permissionsFromEnvelope,
  type OutwardBoard,
  type OutwardEnvelope,
} from "../../src/domain/outwardEnvelope";
import { FACT_IDS } from "../../src/domain/permittedFacts";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import type { BoardNode } from "../../src/domain/types";

/**
 * W2b / D-05: board -> envelope -> printed artifact.
 *
 * The envelope below has the shape the server returns. The board is a real seed
 * with two claim cards added; the printed text is composed ONLY from the board
 * and the envelope, so the assertions are about what the page can contain.
 */

const MARKER = "QZX-MARKED-CLAIM-4417";
const CLEAN = "QZX-CLEAN-CLAIM-9082";
const NOW = Date.parse("2026-12-09T10:00:00Z");

const claim = (id: string, title: string, sourceId: string): BoardNode => ({
  id,
  type: "card",
  position: { x: 0, y: 0 },
  data: { family: "evidence", title, review: "supported", sourceId },
});

const nodes: BoardNode[] = [
  ...seedNodes,
  claim("claim-chain", MARKER, "src-root"),
  claim("claim-clean", CLEAN, "src-root"),
];

const board = (overrides: Partial<OutwardBoard> = {}): OutwardBoard => ({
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
  ...overrides,
});

const open = (overrides: Partial<OutwardEnvelope> = {}): OutwardEnvelope => ({
  envelope_id: "env_aaaa",
  generation_id: "gen_0123456789abcdef",
  blueprint_id: "bp_1",
  branch_id: "br_1",
  branch_revision: 3,
  destination: "print",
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
  permitted_claim_ids: ["claim-chain", "claim-clean"],
  permitted_fingerprint: "f".repeat(64),
  ...overrides,
});

// The server's answer once the root source behind the three-link chain is private.
const withdrawn = (): OutwardEnvelope =>
  open({
    sources: [
      { id: "src-root", source_key: "k", version: 2, scope: "private", captured_at: "2026-12-01T00:00:00Z" },
    ],
    blocked: ["calculation:mid", "field:claim-chain", "field:release"],
    reasons: {
      "field:claim-chain": ["field claim-chain depends on calculation mid, which is itself blocked: …"],
    },
    restricted: true,
    permitted_fact_ids: [],
    withheld_fact_ids: FACT_IDS.filter((fact) => fact !== "claims"),
    permitted_claim_ids: [],
  });

function printed(envelope: OutwardEnvelope, kind: "interview" | "pilot" = "interview", at = NOW) {
  const result = composeOutward({
    envelope,
    kind,
    destination: "print",
    board: board(),
    now: at,
  });
  if (!result.ok) throw new Error(`refused: ${result.refusal.code}`);
  return result.artifact;
}

describe("the printed artifact is composed from the envelope", () => {
  it("positive control: a fully permitted envelope prints the claims it permits", () => {
    const artifact = printed(open());
    expect(artifact.markdown).toContain(MARKER);
    expect(artifact.markdown).toContain(CLEAN);
    expect(artifact.markdown).toContain("8 served of 10 requested");
  });

  it("carries the envelope's generation, expiry and revision onto the artifact", () => {
    const artifact = printed(open());
    expect(artifact.generationId).toBe("gen_0123456789abcdef");
    expect(artifact.envelopeId).toBe("env_aaaa");
    expect(artifact.expiresAt).toBe(Date.parse("2026-12-09T10:04:00Z"));
    expect(artifact.branchRevision).toBe(3);
    expect(artifact.destination).toBe("print");
  });

  it("three-link chain: a claim whose ancestry is blocked never reaches print", () => {
    for (const kind of ["interview", "pilot"] as const) {
      const artifact = printed(withdrawn(), kind);
      const everything = artifact.markdown + JSON.stringify(artifact.view);
      expect(everything).not.toContain(MARKER);
      // The root's other claim is private-sourced too, so no number or claim leaks.
      expect(everything).not.toContain(CLEAN);
      expect(everything).not.toContain("CAD 96");
      expect(everything).not.toContain("8 served");
    }
  });

  const section = (artifact: ReturnType<typeof printed>, heading: string) =>
    artifact.view.sections.find((entry) => entry.heading === heading)?.body ?? "";

  it("a claim the envelope does not list is not named among the claims", () => {
    const artifact = printed(open({ permitted_claim_ids: ["claim-clean"] }));
    expect(section(artifact, "Claims and review decisions")).toContain(CLEAN);
    expect(section(artifact, "Claims and review decisions")).not.toContain(MARKER);
  });

  it("a claim the envelope does not list does not come back through the selection", () => {
    const artifact = printed(open({ permitted_claim_ids: ["claim-clean"] }));
    expect(section(artifact, "Selected evidence and questions")).toContain("Claims:");
    expect(artifact.markdown).not.toContain(MARKER);
  });

  it("a fact missing from the permitted list is withheld: absence is not permission", () => {
    const artifact = printed(
      open({ permitted_fact_ids: FACT_IDS.filter((fact) => fact !== "contribution"), withheld_fact_ids: [] }),
    );
    expect(artifact.markdown).not.toContain("CAD 96");
  });

  it("a fact the envelope lists as withheld is withheld even if it is also listed permitted", () => {
    const artifact = printed(
      open({
        permitted_fact_ids: [...FACT_IDS],
        withheld_fact_ids: ["contribution"],
      }),
    );
    expect(artifact.markdown).not.toContain("CAD 96");
    expect(artifact.markdown).not.toContain("8 served");
    expect(artifact.markdown).toContain("withheld");
  });

  it("an envelope cannot widen what the board's own rule withholds", () => {
    const privateLogs = open({
      logs: [{ id: "log-1", branch_id: "br_1", node_id: "print", input_key: "activeSeconds", source_id: null, scope: "private" }],
    });
    const permissions = permissionsFromEnvelope(nodes, privateLogs);
    expect(permissions.restricted).toBe(true);
    expect(permissions.withheld.has("contribution")).toBe(true);
  });
});

describe("an envelope is refused rather than adapted", () => {
  it("refuses after it expires, at the second", () => {
    const expires = Date.parse("2026-12-09T10:04:00Z");
    const ok = composeOutward({ envelope: open(), kind: "interview", destination: "print", board: board(), now: expires - 1 });
    expect(ok.ok).toBe(true);
    const late = composeOutward({ envelope: open(), kind: "interview", destination: "print", board: board(), now: expires });
    expect(late.ok).toBe(false);
    if (!late.ok) expect(late.refusal.code).toBe("expired");
  });

  it("refuses another destination, project, branch or revision", () => {
    const attempt = (envelope: OutwardEnvelope, destination: "print" | "markdown" = "print") =>
      composeOutward({ envelope, kind: "interview", destination, board: board(), now: NOW });
    const code = (result: ReturnType<typeof attempt>) => (result.ok ? "ok" : result.refusal.code);
    expect(code(attempt(open({ destination: "markdown" })))).toBe("destination_mismatch");
    expect(code(attempt(open(), "markdown"))).toBe("destination_mismatch");
    expect(code(attempt(open({ blueprint_id: "bp_2" })))).toBe("wrong_blueprint");
    expect(code(attempt(open({ branch_id: "br_2" })))).toBe("wrong_branch");
    expect(code(attempt(open({ branch_revision: 2 })))).toBe("revision_mismatch");
  });

  it("rejects a truncated or hand-edited payload", () => {
    const good = open();
    expect(parseEnvelope(good)).not.toBeNull();
    for (const broken of [
      { ...good, generation_id: undefined },
      { ...good, expires_at: "soon" },
      { ...good, blocked: undefined },
      { ...good, permitted_fact_ids: ["not_a_fact"] },
      { ...good, destination: "email" },
      { ...good, sources: [{ id: "s", captured_at: "x", scope: "public" }] },
      null,
    ]) {
      expect(parseEnvelope(broken)).toBeNull();
    }
  });
});

describe("a prepared print is re-checked when it is used", () => {
  const artifact = () => printed(open());
  const current = { blueprintId: "bp_1", branchId: "br_1", revision: 3, now: NOW };

  it("passes while unexpired and unchanged", () => {
    expect(checkPrepared(artifact(), current)).toBeNull();
  });

  it("refuses once expired, or once the branch has been saved again", () => {
    expect(checkPrepared(artifact(), { ...current, now: Date.parse("2026-12-09T10:04:00Z") })?.code).toBe("expired");
    expect(checkPrepared(artifact(), { ...current, revision: 4 })?.code).toBe("revision_mismatch");
    expect(checkPrepared(artifact(), { ...current, branchId: "br_9" })?.code).toBe("wrong_branch");
  });
});


describe("R3-5: when the preview reads its envelope again", () => {
  const issued = "2026-12-09T10:00:00.000Z";
  const at = (seconds: number) => new Date(Date.parse(issued) + seconds * 1000).toISOString();

  it("waits the server's own lifetime, whatever this browser's clock says", () => {
    // A five-minute envelope is read again after five minutes, not "now".
    const envelope = { issued_at: issued, expires_at: at(300) };
    const realNow = Date.now;
    try {
      for (const skew of [-3_600_000, 0, 3_600_000]) {
        Date.now = () => Date.parse(issued) + skew;
        expect(envelopeRefreshDelay(envelope)).toBe(270_000);
      }
    } finally {
      Date.now = realNow;
    }
  });

  it("can never ask every second, however short the lifetime or the streak", () => {
    for (const seconds of [-5, 0, 0.5, 1, 4.9]) {
      const envelope = { issued_at: issued, expires_at: at(seconds) };
      expect(envelopeRefreshDelay(envelope, 0)).toBeGreaterThanOrEqual(MIN_ENVELOPE_REFRESH_MS);
    }
    const short = { issued_at: issued, expires_at: at(1) };
    expect(envelopeRefreshDelay(short, 0)).toBe(MIN_ENVELOPE_REFRESH_MS);
    expect(envelopeRefreshDelay(short, 1)).toBe(MIN_ENVELOPE_REFRESH_MS * 2);
    expect(envelopeRefreshDelay(short, 2)).toBe(MIN_ENVELOPE_REFRESH_MS * 4);
    expect(envelopeRefreshDelay(short, 50)).toBe(MAX_ENVELOPE_BACKOFF_MS);
  });

  it("does not back a normal lifetime off, and reads an unreadable stamp as short", () => {
    const normal = { issued_at: issued, expires_at: at(300) };
    expect(envelopeRefreshDelay(normal, 7)).toBe(270_000);
    expect(envelopeRefreshDelay({ issued_at: "nonsense", expires_at: at(300) }, 0)).toBe(
      MIN_ENVELOPE_REFRESH_MS,
    );
  });
});

describe("R4-5: the preview re-reads before the envelope runs out and never blanks", () => {
  const issued = "2026-12-09T10:00:00.000Z";
  const at = (seconds: number) => new Date(Date.parse(issued) + seconds * 1000).toISOString();

  it("waits a tenth of the lifetime less, and at least two seconds less", () => {
    expect(ENVELOPE_REFRESH_MARGIN_RATIO).toBe(0.1);
    expect(MIN_ENVELOPE_REFRESH_MARGIN_MS).toBe(2_000);
    // Long lifetime: a tenth.
    expect(envelopeRefreshDelay({ issued_at: issued, expires_at: at(600) })).toBe(540_000);
    // Medium lifetime: the two-second minimum applies (a tenth of 10 s is 1 s).
    expect(envelopeRefreshDelay({ issued_at: issued, expires_at: at(10) })).toBe(8_000);
    // Always strictly before the expiry for a lifetime the floor does not cover.
    for (const seconds of [10, 30, 300, 3600]) {
      const delay = envelopeRefreshDelay({ issued_at: issued, expires_at: at(seconds) });
      expect(delay).toBeLessThan(seconds * 1000);
      expect(delay).toBeGreaterThanOrEqual(MIN_ENVELOPE_REFRESH_MS);
    }
  });

  it("never goes below the floor, so the margin cannot become a tight loop", () => {
    for (const seconds of [5, 5.5, 6, 7]) {
      expect(
        envelopeRefreshDelay({ issued_at: issued, expires_at: at(seconds) }),
      ).toBeGreaterThanOrEqual(MIN_ENVELOPE_REFRESH_MS);
    }
  });

  it("keeps the held envelope only across a re-read caused by expiry alone", () => {
    const held = { id: "envelope" };
    expect(envelopeHeldDuringRefresh(held, true)).toBe(held);
    expect(envelopeHeldDuringRefresh(held, false)).toBeNull();
    expect(envelopeHeldDuringRefresh(null, true)).toBeNull();
  });
});
