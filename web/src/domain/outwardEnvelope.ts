import { simulateRouted } from "../engine/routed.mjs";
import { buildDocument, comparisonFacts, documentMarkdown, factsFrom, localSelection } from "./documents";
import type { DocumentKind, DocumentView } from "./documents";
import { permissionsFor, FACT_IDS, type FactId, type Permissions } from "./permittedFacts";
import { projectGraph } from "./project";
import { hasDecisionCard, projectRouted } from "./routedProjection";
import { summariseRouted, type RoutedSummary } from "./routedSummary";
import type { SweepSide } from "./sweep";
import type { BoardEdge, BoardNode } from "./types";

/**
 * The one authorization snapshot an outward artifact is built from
 * (handbook F05, M1.4, UX-06: "pass the returned source, log and dependency
 * restrictions to a pure builder, with no fallback to a previous render").
 *
 * Nothing in this module reads the network, the store or a clock. The caller
 * fetches the envelope once, passes the current time, and gets either a prepared
 * artifact or a named refusal. There is deliberately no parameter through which
 * an earlier render's sources, logs or blockers could be supplied instead.
 */

export type OutwardDestination = "markdown" | "print" | "provider" | "clipboard";

export type OutwardEnvelope = {
  envelope_id: string;
  /** Names the exact branch revision and sharing state this was decided for. */
  generation_id: string;
  blueprint_id: string;
  branch_id: string;
  branch_revision: number;
  destination: OutwardDestination;
  policy_revision: string;
  issued_at: string;
  expires_at: string;
  sources: Array<{
    id: string;
    source_key: string;
    version: number;
    scope: "private" | "shareable";
    captured_at: string;
  }>;
  logs: Array<{
    id: string;
    branch_id: string;
    node_id: string;
    input_key: string | null;
    source_id: string | null;
    scope: "private" | "shareable";
  }>;
  blocked: string[];
  reasons: Record<string, string[]>;
  /** W3c: what the withdrawal record currently withdraws. Absent from an older server. */
  withdrawn?: Array<{
    withdrawal_id: string;
    subject_kind: string;
    subject_id: string;
    reason: string;
    actor: string;
    recorded_at: string;
  }>;
  restricted: boolean;
  permitted_fact_ids: FactId[];
  withheld_fact_ids: FactId[];
  permitted_claim_ids: string[];
  permitted_fingerprint: string;
  /** PROOF-2: every stored source of this notebook is synthetic (absent from an older server). */
  synthetic?: boolean;
};

export type RefusalCode =
  | "unavailable"
  | "malformed"
  | "destination_mismatch"
  | "wrong_blueprint"
  | "wrong_branch"
  | "revision_mismatch"
  | "expired";

export type Refusal = { code: RefusalCode; message: string };

const DESTINATIONS: readonly OutwardDestination[] = ["markdown", "print", "provider", "clipboard"];
const SCOPES = new Set(["private", "shareable"]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isString = (value: unknown): value is string => typeof value === "string";
const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(isString);

/**
 * Accept a response only when every field the policy depends on is present and
 * well typed. A truncated or hand-edited payload is a refusal, never a
 * best-effort envelope: absence of a restriction must not read as permission.
 */
export function parseEnvelope(raw: unknown): OutwardEnvelope | null {
  if (!isRecord(raw)) return null;
  const facts = raw.permitted_fact_ids;
  const withheld = raw.withheld_fact_ids;
  const known = new Set<string>(FACT_IDS);
  if (
    !isString(raw.envelope_id) ||
    !isString(raw.generation_id) ||
    !isString(raw.blueprint_id) ||
    !isString(raw.branch_id) ||
    !Number.isInteger(raw.branch_revision) ||
    !isString(raw.destination) ||
    !DESTINATIONS.includes(raw.destination as OutwardDestination) ||
    !isString(raw.policy_revision) ||
    !isString(raw.issued_at) ||
    !isString(raw.expires_at) ||
    Number.isNaN(Date.parse(raw.expires_at)) ||
    !Array.isArray(raw.sources) ||
    !Array.isArray(raw.logs) ||
    !isStringList(raw.blocked) ||
    !isRecord(raw.reasons) ||
    typeof raw.restricted !== "boolean" ||
    !isStringList(facts) ||
    !isStringList(withheld) ||
    !facts.every((fact) => known.has(fact)) ||
    !withheld.every((fact) => known.has(fact)) ||
    !isStringList(raw.permitted_claim_ids) ||
    !isString(raw.permitted_fingerprint)
  ) {
    return null;
  }
  const sources = raw.sources;
  const logs = raw.logs;
  const wellFormed =
    sources.every(
      (entry) =>
        isRecord(entry) &&
        isString(entry.id) &&
        isString(entry.captured_at) &&
        isString(entry.scope) &&
        SCOPES.has(entry.scope),
    ) &&
    logs.every(
      (entry) =>
        isRecord(entry) &&
        isString(entry.id) &&
        isString(entry.branch_id) &&
        isString(entry.scope) &&
        SCOPES.has(entry.scope),
    );
  return wellFormed ? (raw as unknown as OutwardEnvelope) : null;
}

/** What the caller currently believes, to be compared with what the envelope decided. */
export type EnvelopeExpectation = {
  destination: OutwardDestination;
  blueprintId: string | null;
  branchId: string | null;
  /** The branch revision the artifact would be composed from. */
  revision: number;
  /** Epoch milliseconds, passed in so this stays pure. */
  now: number;
};

/** Null when the envelope may still be used for this moment, otherwise why not. */
export function checkEnvelope(
  envelope: Pick<
    OutwardEnvelope,
    "destination" | "blueprint_id" | "branch_id" | "branch_revision" | "expires_at"
  >,
  expected: EnvelopeExpectation,
): Refusal | null {
  if (envelope.destination !== expected.destination) {
    return {
      code: "destination_mismatch",
      message: `This authorization was issued for ${envelope.destination}, not ${expected.destination}. Prepare it again.`,
    };
  }
  if (envelope.blueprint_id !== expected.blueprintId) {
    return {
      code: "wrong_blueprint",
      message: "This authorization belongs to a different project. Prepare it again.",
    };
  }
  if (envelope.branch_id !== expected.branchId) {
    return {
      code: "wrong_branch",
      message: "This authorization belongs to a different branch. Prepare it again.",
    };
  }
  if (envelope.branch_revision !== expected.revision) {
    return {
      code: "revision_mismatch",
      message:
        `The branch is at revision ${expected.revision} but the sharing check was made for ` +
        `revision ${envelope.branch_revision}. Prepare it again.`,
    };
  }
  if (!(expected.now < Date.parse(envelope.expires_at))) {
    return {
      code: "expired",
      message: "The sharing check has expired. Prepare it again before this leaves the app.",
    };
  }
  return null;
}

/**
 * The permission decision for a document, from the envelope alone.
 *
 * The client rule (`permissionsFor`) is re-run over the returned scopes and
 * blockers, and the server's own permitted list is then applied on top. The two
 * are combined by withholding whatever either one withholds, so a disagreement
 * can only remove content.
 */
export function permissionsFromEnvelope(nodes: BoardNode[], envelope: OutwardEnvelope): Permissions {
  const here = envelope.logs.filter((log) => log.branch_id === envelope.branch_id);
  const elsewherePrivate = envelope.logs.filter(
    (log) => log.branch_id !== envelope.branch_id && log.scope === "private",
  ).length;
  const base = permissionsFor(nodes, {
    sources: envelope.sources.map((source) => ({ id: source.id, share_scope: source.scope })),
    logs: here.map((log) => ({
      id: log.id,
      share_scope: log.scope,
      node_id: log.node_id,
      input_key: log.input_key,
    })),
    // Observations on other branches still make the project restricted.
    privateLogs: elsewherePrivate,
    blocked: envelope.blocked,
  });
  const withheld = new Set<FactId>(base.withheld);
  const permitted = new Set<string>(envelope.permitted_fact_ids);
  for (const fact of FACT_IDS) if (!permitted.has(fact)) withheld.add(fact);
  for (const fact of envelope.withheld_fact_ids) withheld.add(fact);
  const claims = new Set(envelope.permitted_claim_ids);
  const reasons = [...base.reasons];
  for (const [key, why] of Object.entries(envelope.reasons)) {
    // The path stays for the operator; it is never written into an artifact.
    reasons.push(`${key}: ${why[0] ?? "blocked"}`);
  }
  return {
    ...base,
    restricted: base.restricted || envelope.restricted,
    withheld,
    claimVisible: (node) => base.claimVisible(node) && claims.has(node.id),
    reasons,
  };
}

/** The board state an artifact describes. Everything here is content, not permission. */
export type OutwardBoard = {
  title: string;
  route: string;
  requestedUnits: number;
  nodes: BoardNode[];
  edges: BoardEdge[];
  /** The branch revision this state was saved at. */
  revision: number;
  saved: boolean;
  /** A simulation has no independent authorization, even at the parent's revision. */
  whatIf?: boolean;
  branchName: string;
  blueprintId: string | null;
  branchId: string | null;
  selection: { claims: string[]; questions: string[] } | null;
  /** The compared baseline's sweep side, when one could be read. */
  baseline: { side: SweepSide | null; unavailable: string | null };
};

export type PreparedArtifact = {
  envelopeId: string;
  generationId: string;
  blueprintId: string;
  branchId: string;
  branchRevision: number;
  policyRevision: string;
  permittedFingerprint: string;
  destination: OutwardDestination;
  issuedAt: string;
  /** Epoch milliseconds. */
  expiresAt: number;
  kind: DocumentKind;
  view: DocumentView;
  markdown: string;
};

export type Composition =
  | { ok: true; artifact: PreparedArtifact }
  | { ok: false; refusal: Refusal };

const PREVIEW_REFUSAL: Refusal = {
  code: "revision_mismatch",
  message: "Save the What-If layer as a variant and recheck permissions before sharing.",
};

function routedSummaryFor(nodes: BoardNode[], edges: BoardEdge[]): RoutedSummary | null {
  if (!hasDecisionCard(nodes)) return null;
  const compiled = projectRouted(nodes, edges);
  if (!compiled.spec) return null;
  try {
    return summariseRouted(simulateRouted(compiled.spec), compiled.spec);
  } catch {
    return null;
  }
}

/**
 * Build one outward document from a returned envelope.
 *
 * Refuses, rather than falling back, when the envelope is for another
 * destination, project, branch or revision, or has expired. The projection, the
 * routed summary and the evidence cutoff are derived here from the board and the
 * envelope, so no earlier render's value can reach the page.
 */
export function composeOutward(input: {
  envelope: OutwardEnvelope;
  kind: DocumentKind;
  destination: OutwardDestination;
  board: OutwardBoard;
  now: number;
}): Composition {
  const { envelope, board } = input;
  if (board.whatIf) return { ok: false, refusal: PREVIEW_REFUSAL };
  const refusal = checkEnvelope(envelope, {
    destination: input.destination,
    blueprintId: board.blueprintId,
    branchId: board.branchId,
    revision: board.revision,
    now: input.now,
  });
  if (refusal) return { ok: false, refusal };

  const nodes = board.nodes;
  const demand = nodes.find((node) => node.data.family === "demand");
  const economics = nodes.find((node) => node.data.family === "economics");
  const cutoff = envelope.sources.reduce(
    (latest, source) => (source.captured_at > latest ? source.captured_at : latest),
    "",
  );
  const permissions = permissionsFromEnvelope(nodes, envelope);
  // The selection names claim cards by title. A card the envelope does not permit
  // must not come back in through that list.
  const hidden = new Set(
    nodes
      .filter((node) => node.data.family === "evidence" && !permissions.claimVisible(node))
      .map((node) => node.data.title),
  );
  const chosen = board.selection ?? localSelection(nodes);
  const selection = { ...chosen, claims: chosen.claims.filter((title) => !hidden.has(title)) };
  const facts = factsFrom({
    title: board.title,
    route: board.route,
    requestedUnits: board.requestedUnits,
    nodes,
    projection: projectGraph(nodes, board.edges, board.requestedUnits),
    routed: routedSummaryFor(nodes, board.edges),
    comparison: comparisonFacts({
      baseline: board.baseline.side,
      unavailable: board.baseline.unavailable,
      candidate: {
        name: board.branchName,
        nodes,
        edges: board.edges,
        requestedUnits: board.requestedUnits,
      },
    }),
    feeCents: economics?.data.pilotOffer?.feeCents ?? null,
    permissions,
    synthetic: envelope.synthetic === true,
    revision: board.revision,
    draft: !board.saved,
    selection,
    branch: board.branchName,
    timeBasis: demand?.data.period?.trim() || "one week",
    evidenceCutoff: cutoff ? cutoff.slice(0, 10) : "no source yet",
    // W7b: the page names the permission review it was composed from, so a
    // template cannot be printed as if it had passed a review it never saw.
    permissionReview: {
      policy: envelope.policy_revision,
      fingerprint: envelope.permitted_fingerprint,
      generation: envelope.generation_id,
      restricted: envelope.restricted,
    },
  });
  const view = buildDocument(input.kind, facts);
  return {
    ok: true,
    artifact: {
      envelopeId: envelope.envelope_id,
      generationId: envelope.generation_id,
      blueprintId: envelope.blueprint_id,
      branchId: envelope.branch_id,
      branchRevision: envelope.branch_revision,
      policyRevision: envelope.policy_revision,
      permittedFingerprint: envelope.permitted_fingerprint,
      destination: input.destination,
      issuedAt: envelope.issued_at,
      expiresAt: Date.parse(envelope.expires_at),
      kind: input.kind,
      view,
      markdown: documentMarkdown(view),
    },
  };
}

/**
 * Whether a prepared artifact may still be printed or sent. Evaluated again at
 * the moment of use, because preparing and printing are separate steps and the
 * branch or the clock may have moved in between.
 */
export function checkPrepared(
  artifact: PreparedArtifact,
  current: { blueprintId: string | null; branchId: string | null; revision: number; now: number; whatIf?: boolean },
): Refusal | null {
  if (current.whatIf) return PREVIEW_REFUSAL;
  return checkEnvelope(
    {
      destination: artifact.destination,
      blueprint_id: artifact.blueprintId,
      branch_id: artifact.branchId,
      branch_revision: artifact.branchRevision,
      expires_at: new Date(artifact.expiresAt).toISOString(),
    },
    { ...current, destination: artifact.destination },
  );
}


/** The shortest the preview waits before re-reading an envelope that has run out. */
export const MIN_ENVELOPE_REFRESH_MS = 5_000;
/** The longest a run of very short envelopes backs off to. */
export const MAX_ENVELOPE_BACKOFF_MS = 60_000;

/** R4-5: the preview re-reads this much BEFORE the envelope runs out (a tenth, at least 2 s). */
export const ENVELOPE_REFRESH_MARGIN_RATIO = 0.1;
export const MIN_ENVELOPE_REFRESH_MARGIN_MS = 2_000;

/**
 * R3-5: when the preview should read its envelope again. The wait is the
 * envelope's own lifetime (`expires_at - issued_at`, both stamped by the server),
 * never `expires_at - Date.now()`: a browser clock ahead of the server's would
 * make every envelope look already expired and re-read it every second.
 *
 * R4-5: the wait is shortened by a margin (a tenth of the lifetime, at least two
 * seconds) so the next envelope has arrived before this one expires, instead of the
 * read starting at the moment it lapses. The floor below still applies, so the
 * margin can never turn into reading every second.
 *
 * `streak` counts consecutive re-reads that were caused by expiry alone (not by a
 * saved revision or a sharing change). A lifetime under the floor doubles the wait
 * each time, up to a minute, so even a server that issues very short envelopes
 * cannot be asked for a new one every second.
 */
export function envelopeRefreshDelay(
  envelope: Pick<OutwardEnvelope, "issued_at" | "expires_at">,
  streak = 0,
): number {
  const lifetime = Date.parse(envelope.expires_at) - Date.parse(envelope.issued_at);
  const usable = Number.isFinite(lifetime) && lifetime > 0 ? lifetime : 0;
  if (usable >= MIN_ENVELOPE_REFRESH_MS) {
    const margin = Math.max(MIN_ENVELOPE_REFRESH_MARGIN_MS, usable * ENVELOPE_REFRESH_MARGIN_RATIO);
    return Math.max(MIN_ENVELOPE_REFRESH_MS, Math.round(usable - margin));
  }
  const backoff = MIN_ENVELOPE_REFRESH_MS * 2 ** Math.max(0, Math.min(streak, 10));
  return Math.min(backoff, MAX_ENVELOPE_BACKOFF_MS);
}

/**
 * R4-5: what the preview keeps on screen while it reads the next envelope. A read
 * caused by expiry alone has the same board, revision and sharing state as the
 * envelope it replaces, so that envelope stays (no blank flash) until the new one
 * arrives. A read caused by a saved revision or a sharing change must not keep it:
 * the old answer belongs to the old state.
 */
export function envelopeHeldDuringRefresh<T>(previous: T | null, causedByExpiry: boolean): T | null {
  return causedByExpiry ? previous : null;
}
