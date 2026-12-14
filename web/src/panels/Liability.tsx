import { useEffect, useReducer, useState } from "react";
import { api, type SynthesisInfo } from "../api/client";
import { readProbePins } from "../api/probe";
import { liability, unproven, type Liability } from "../domain/liability";
import type { ProbeBoard } from "../domain/probe";
import { studioJob } from "../workers/studioJob";

type Options = {
  board: ProbeBoard; branchId: string | null; revision: number;
  saved: boolean; masked: boolean; suspended: boolean;
};

type Evidence = Liability & {
  key: string;
  receipt: SynthesisInfo | null;
  owner: string | null;
};
export type LiabilityView = Evidence & { suspended: boolean; digest: string };

const refresh = "Refresh this branch to check its saved tests.";

function matches(info: SynthesisInfo, board: ProbeBoard, branch: string, revision: number) {
  const raw = info?.synthesis;
  const engine = board.derived.routed ? board.derived.routedRun?.result.engineVersion
    : board.derived.projection.result?.engineVersion;
  return info?.stale === false && info.branch_id === branch && info.base_rev === revision &&
    !!info.parent_id && info.parent_id !== branch && info.parent_rev !== null &&
    Number.isSafeInteger(info.parent_rev) && info.parent_rev >= 0 &&
    raw?.version === 1 && !!engine && engine === raw.engine_version &&
    board.nodes.some((n) => n.id === raw.node_id && n.data.family === "process");
}

async function inspect(board: ProbeBoard, branch: string, revision: number, key: string,
  signal: AbortSignal): Promise<Evidence> {
  const no = (reason: string): Evidence => ({ ...unproven(reason), key, receipt: null, owner: null });
  const receipt = await api.readSynthesis(branch, revision);
  if (signal.aborted || receipt?.branch_id !== branch || receipt.base_rev !== revision || receipt.stale) return no(refresh);
  if (!receipt.synthesis) return no("Apply a proposal to test a saved candidate.");
  if (!matches(receipt, board, branch, revision)) return no(refresh);
  const owner = receipt.synthesis.fallback_owner?.trim();
  if (!owner) return { ...no("Assign a fallback owner."), receipt };
  const { pins } = await readProbePins(branch, revision, signal);
  const result = await studioJob(board, { type: "liability", pins, branch, revision, owner }, signal,
    () => liability(board, pins, branch, revision, owner));
  if (signal.aborted) return no(refresh);
  // Replay can span a concurrent parent edit. Only accept the same lineage
  // after the numerical work has finished; never cache a client verdict.
  const check = await api.readSynthesis(branch, revision);
  if (!matches(check, board, branch, revision) || check.parent_rev !== receipt.parent_rev ||
      check.parent_id !== receipt.parent_id || check.synthesis?.fallback_owner?.trim() !== owner) return no(refresh);
  return { ...result, key, receipt, owner };
}

export function useLiability({ board, branchId, revision, saved, masked, suspended }: Options): LiabilityView {
  const [generation, recheck] = useReducer((n: number) => n + 1, 0);
  const [entry, setEntry] = useState<Evidence | null>(null);
  const digest = board.derived.digest;
  const enabled = saved && !masked && !suspended && !!branchId && Number.isSafeInteger(revision) && revision >= 0;
  const key = JSON.stringify([branchId, revision, digest, board.derived.projection.result?.requested.units, generation]);
  const current = enabled && entry?.key === key ? entry : null;

  useEffect(() => {
    setEntry(null);
    if (!enabled || !branchId) return;
    const controller = new AbortController();
    const fail = () => {
      if (controller.signal.aborted) return;
      controller.abort();
      setEntry({ ...unproven(refresh), key, owner: null, receipt: null });
    };
    const timeout = window.setTimeout(fail, 15000);
    inspect(board, branchId, revision, key, controller.signal).then((record) => {
      window.clearTimeout(timeout);
      if (!controller.signal.aborted) setEntry(record);
    }).catch(fail);
    return () => { controller.abort(); window.clearTimeout(timeout); };
    // Deliberately depend on semantics, not drag coordinates or selection.
  }, [enabled, branchId, revision, key]);

  useEffect(() => {
    if (!current?.receipt) return;
    const onFocus = () => recheck();
    window.addEventListener("focus", onFocus);
    const lease = current.status === "BATTLE-TESTED" ? window.setTimeout(onFocus, 60000) : null;
    return () => {
      window.removeEventListener("focus", onFocus);
      if (lease !== null) window.clearTimeout(lease);
    };
  }, [current]);

  return {
    ...(current ?? { ...unproven(enabled ? "Checking this revision." : "Save a candidate revision first."),
      key, receipt: null, owner: null }),
    digest, suspended: !enabled,
  };
}
