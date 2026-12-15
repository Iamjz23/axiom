import { MISSING_CLASSIFICATION } from "../engine/routed.mjs";
import { verifyPin, type FaultKind, type ProbeBoard, type ProbePin, type ProbeResult } from "./probe";

export type Liability = {
  status: "UNPROVEN" | "BATTLE-TESTED";
  count: number;
  criterion: string;
  reason: string;
};

export const CRITERION = "A fallback owner and two different single faults replayed on this saved revision. " +
  "Every eligible case served, required holds and refusals preserved, no deferrals or unknown gates. " +
  "Modeled throughput and authority only, not cost or field proof.";

export function unproven(reason: string, count = 0): Liability {
  return { status: "UNPROVEN", count, criterion: CRITERION, reason };
}

/** A refusal for a declared failed permission is not a capacity loss. Conversely,
 * a case released through that permission would invalidate the entire test. */
function satisfies({ derived }: ProbeBoard) {
  if (!derived.routed) {
    const row = derived.projection.result;
    return !!row && row.requested.units > 0 && row.requested.status === "pass" &&
      row.feasible?.units === row.requested.units && !row.requested.failedGates.length &&
      !row.requested.unknownGates.length && !derived.projection.diagnostics.some((d) => d.code === "gate_conflict") &&
      row.requested.pools.every((p) => p.state === "pass" && p.availableSeconds !== null && p.usedTicks !== null);
  }

  const spec = derived.routed.spec;
  const result = derived.routedRun?.result;
  if (!spec || !result || derived.routed.diagnostics.some((d) => d.code === "gate_conflict")) return false;
  const { ledger, trace } = result;
  if (!ledger.completedKnown || ledger.completed < 1 || ledger.capacityUnknown || ledger.deferred ||
      trace.length !== ledger.arrived || ledger.arrived !== spec.requestedUnits ||
      ledger.completed + ledger.held + ledger.rejected !== ledger.arrived ||
      ledger.pools.some((p) => p.availableSeconds === null || p.state === "unknown")) return false;

  const gates = new Map(spec.gates?.map((g) => [g.id, g.state]));
  if (spec.gates?.some((g) => g.state === "unknown") || spec.requiredGates?.some((id) => gates.get(id) !== "pass") ||
      (spec.hold && !gates.has(spec.hold.gateId))) return false;
  let completed = 0, rejected = 0, held = 0;
  for (const row of trace) {
    if (row.classification === "missing" && spec.missing?.disposition === "hold") {
      if (row.route !== "hold" || row.disposition !== "held" || row.heldAt !== MISSING_CLASSIFICATION) return false;
      held++;
      continue;
    }
    if (row.route === "hold") return false;
    if (row.route === "exception" && spec.hold && gates.get(spec.hold.gateId) === "fail") {
      if (row.disposition !== "rejected" || row.rejectedAt !== spec.hold.gateId) return false;
      rejected++;
      continue;
    }
    if (row.disposition !== "completed") return false;
    completed++;
  }
  return completed === ledger.completed && held === ledger.held && rejected === ledger.rejected;
}

function relevant(board: ProbeBoard, result: ProbeResult) {
  const [fault] = result.faults;
  const overlay = result.preview;
  if (!overlay || result.status !== "known" || !result.after) return false;
  if (fault.kind === "load_40" || fault.kind === "coupled_mix" || fault.kind === "shift_exception") {
    if (fault.kind !== "shift_exception" && result.after.requested <= result.before.requested) return false;
    const former = board.derived.routedRun?.result.ledger.pools;
    const latter = overlay.derived.routedRun?.result.ledger.pools;
    if (!board.derived.routed) return fault.kind === "load_40";
    // Extra arrivals that are all refused before consuming work, or an
    // easier mix, do not constitute an additional stress challenge.
    return !!former && !!latter && latter.some((p) => former.some((q) => q.id === p.id && p.usedSeconds > q.usedSeconds));
  }
  if (fault.kind !== "half_capacity" && fault.kind !== "reviewer_absent") return false;
  const node = board.nodes.find((n) => n.id === fault.node_id);
  const changed = overlay.nodes.find((n) => n.id === fault.node_id);
  if (!node || !changed || node.data.availableSeconds == null || changed.data.availableSeconds == null ||
      changed.data.availableSeconds >= node.data.availableSeconds) return false;
  const id = node.data.resourceId ?? node.id;
  const { derived } = board;
  if (derived.routed) return !!derived.routedRun?.result.ledger.pools.some((p) => p.id === id && p.usedSeconds > 0);
  return !!derived.projection.result?.requested.pools.some((p) =>
    p.id === id && p.usedTicks !== null && BigInt(p.usedTicks) > 0n);
}

/** The API stores recipes, never an authoritative verdict. Count different
 * fault kinds, not clicks, stacks, or copies of the same challenge. */
export function liability(board: ProbeBoard, pins: ProbePin[], branchId: string, rev: number,
  fallbackOwner: string | null): Liability {
  if (!branchId || !Number.isSafeInteger(rev) || rev < 0) return unproven("Save a candidate revision first.");
  if (!fallbackOwner?.trim()) return unproven("Assign a fallback owner.");
  if (!satisfies(board)) return unproven("Check service, capacity and permissions on the saved candidate.");
  const passed = new Set<FaultKind>();
  for (const pin of pins) {
    if (pin.faults.length !== 1 || passed.has(pin.faults[0].kind)) continue;
    const run = verifyPin(board, pin, branchId, rev);
    if (!run?.preview || !relevant(board, run) || !satisfies(run.preview)) continue;
    passed.add(pin.faults[0].kind);
    if (passed.size === 2) return {
      status: "BATTLE-TESTED", count: 2, criterion: CRITERION, reason: "Two modeled faults survived.",
    };
  }
  return unproven(passed.size + "/2 single faults survived. Pin a different challenge in Probe.", passed.size);
}
