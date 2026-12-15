import { studyCapacity } from "./studyCapacity";
import { breakpointProblem, fullLoadProposal, readTrial, searchBoundary, type Breakpoint, type Trial } from "./breakpointSearch";
import { compareWitnesses, type WitnessComparison } from "./decisionWitness";
import { editInline, getInlineControl } from "./inlineControl";
import { projectProbe, type ProbeBoard } from "./probe";
import { ghostOptions, previewGhost, type GhostInput } from "./synthesis";

export type { Breakpoint, Trial } from "./breakpointSearch";
export type BreakReport = {
  core: Breakpoint;
  passShare: Breakpoint | null;
  passShareMix: "current" | "extra" | null;
  reduced: Trial | null;
  extra: Trial | null;
  priority: WitnessComparison | null;
  controls: { kind: "current" | GhostInput["kind"] | "full_review"; trial: Trial;
    extra?: Trial | null; reduced?: Trial | null }[];
};

function contrasts(board: ProbeBoard) {
  const { nodes, edges } = board;
  const spec = board.derived.routed?.spec;
  const split = nodes.find(n => n.data.family === "decision");
  if (!spec || !split || Array.isArray(spec.cases)) return { extra: null, priority: null };
  const control = getInlineControl(nodes, edges, split.id);
  const extra = control && !control.lockReason && control.value != null && control.value < control.max
    ? projectProbe(editInline(nodes, edges, split.id, control.value + 1), edges, spec.requestedUnits) : null;
  if (!spec.cases.standard || !spec.cases.exception) return { extra, priority: null };
  const order = spec.order === "exception_first" ? "standard_first" as const : "exception_first" as const;
  const fieldMeta = { ...split.data.fieldMeta };
  delete fieldMeta.order;
  const reordered = nodes.map(n => n !== split ? n : { ...n, data: { ...n.data, order, fieldMeta,
    provenance: { ...n.data.provenance, order: "assumed" as const } } });
  const alt = projectProbe(reordered, edges, spec.requestedUnits);
  return { extra, priority: compareWitnesses(board, alt, "priority_test") };
}

/** An explicit, local stress exercise. Nothing is persisted. The changed mix is
 * a separate synthetic scenario, never a paired gain or a rewritten case list.
 * Exemption refers only to an added draft check, not release permission. */
export function stressBreakpoints(board: ProbeBoard, input: GhostInput, target: number): BreakReport | null {
  const p = breakpointProblem(board, input.node_id);
  if (!p || !Number.isSafeInteger(target) || target < 1 || target > p.spec.requestedUnits) return null;
  const selected = previewGhost(board, input);
  const current = readTrial(board, p.poolId, p.prior, 0);
  if (!selected || !current) return null;

  const core = searchBoundary(board, p, input, target, "active_seconds", previewGhost);
  const { extra, priority } = contrasts(board);
  const trial = (b: ProbeBoard, option: GhostInput) => {
    const g = b === board && option === input ? selected : previewGhost(b, option);
    return g && readTrial(g.preview, p.poolId, option.active_seconds, g.reviewSeconds);
  };
  const controls: BreakReport["controls"] = [{ kind: "current", trial: current,
    extra: extra && readTrial(extra, p.poolId, p.prior, 0) }];
  const add = (kind: BreakReport["controls"][number]["kind"], option: GhostInput) => {
    const row = trial(board, option);
    if (row) controls.push({ kind, trial: row, extra: extra && trial(extra, option) });
  };
  const options = ghostOptions(board, input.node_id).map(o => o.kind === input.kind ? input : o);
  if (!options.includes(input)) options.push(input);
  for (const o of options) add(o.kind, o);

  const assist = options.find(o => o.kind === "assist");
  let passShare: Breakpoint | null = null, passShareMix: BreakReport["passShareMix"] = null;
  if (assist?.review_seconds) {
    add("full_review", { ...assist, auto_pass_bps: 0 });
    // Prefer the actual mix. If all check shares fit (or none would), test
    // an adjacent declared mix only when it has its own interior crossing.
    const full = target === p.spec.requestedUnits;
    const alternate = full && !p.disputed && extra && fullLoadProposal(p, assist)?.minPassBps == null
      ? breakpointProblem(extra, input.node_id) : null;
    if (extra && alternate && fullLoadProposal(alternate, assist)?.minPassBps != null) {
      passShareMix = "extra";
      passShare = searchBoundary(extra, alternate, assist, target, "auto_pass_bps", previewGhost);
    } else {
      passShareMix = "current";
      passShare = searchBoundary(board, p, assist, target, "auto_pass_bps", previewGhost);
    }
  }

  let reduced: Trial | null = null;
  const pool = board.nodes.find(n => n.data.family === "constraint" && (n.data.resourceId ?? n.id) === p.poolId);
  const available = current.poolAvailableSeconds;
  if (pool && available != null && available >= 20 && (core.met || input.kind === "standardize")) {
    const cut = editInline(board.nodes, board.edges, pool.id, studyCapacity(available, 500, "remove_floor_v1").realized);
    const scaled = projectProbe(cut, board.edges, current.requested);
    // The limit and the proposed action are different experiments. Reuse a
    // result only when the tested step time is identical; never change mix.
    if (core.met) reduced = trial(scaled, { ...input, active_seconds: core.met.value });
    if (input.kind === "standardize") {
      const proposal = controls.find(c => c.kind === input.kind);
      if (proposal) proposal.reduced = core.met?.value === input.active_seconds ? reduced : trial(scaled, input);
    }
  }
  return { core, passShare, passShareMix, reduced, priority, controls,
    extra: controls.find(c => c.kind === input.kind)?.extra ?? null };
}
