import { create } from "zustand";
import { practiceApi } from "../api/apPractice";
import { AP_INITIAL, issuedPolicy, type APCause, type APExcerpt, type APFeedback, type APPracticeRecord, type APRevision } from "../domain/apPractice";
import { useBlueprint } from "./blueprint";

type Practice = {
  stage: "off" | "loading" | "predict" | "reveal" | "review" | "error";
  blueprintId: string | null;
  previousId: string | null;
  branchId: string | null;
  baseRev: number | null;
  decisionId: string | null;
  evidenceRevision: string | null;
  prediction: APCause | null;
  revision: APRevision | null;
  witnesses: APExcerpt[];
  review: APFeedback | null;
  policy?: APPracticeRecord["policy"];
  error: string | null;
  resume: (id: string | null) => Promise<void>;
  submit: (answer: APRevision) => Promise<void>;
};

const empty = {
  stage: "off" as const, blueprintId: null, previousId: null, branchId: null, baseRev: null,
  decisionId: null, evidenceRevision: null, prediction: null, revision: null, witnesses: [], review: null, policy: undefined, error: null,
};

// Titles are editable. Only the server-created metadata marker selects this UI.
// The server checks the sealed root and its policy on every read and commit.
export function isAPPractice(id: string | null): boolean {
  const state = useBlueprint.getState();
  return !!id && state.blueprintId === id && state.studioMeta?.practice === "ap-practice/1";
}

let generation = 0;
let retry: { prior: string | null; prediction: APCause; key: string } | null = null;

function accept(id: string, data: APPracticeRecord, previousId: string | null) {
  const revealing = data.stage === "reveal" && !data.revision && !data.review;
  const reviewed = data.stage === "review" && !!data.revision && !!data.review;
  // A newer server could change the opening exhibits while this page is open.
  // Do not attach a prediction to a different brief, branch or evidence set.
  const brief = AP_INITIAL.every(({ label, quote }, i) =>
    data.witnesses[i]?.label === label && data.witnesses[i]?.quote === quote);
  const digest = /^[a-f0-9]{64}$/;
  if (data.blueprintId !== id || (!revealing && !reviewed) || !brief || data.baseRev !== 0 ||
      data.branchId !== useBlueprint.getState().practiceBranchId ||
      !digest.test(data.decisionId) || !digest.test(data.evidenceRevision) ||
      data.witnesses.map((e) => e.id).join() !== "E1,E2,E3,E4,E5") {
    throw new Error("This exercise could not be verified. Reopen it.");
  }
  // A historical review may predate the rule. Never retroactively supply it,
  // and never let a new answer proceed without the server-issued version.
  if ((revealing || data.policy !== undefined) && !issuedPolicy(data.policy)) {
    throw new Error("The exercise policy is unavailable.");
  }
  useAPPractice.setState({ ...data, policy: data.policy, previousId, error: null });
}

function fail(id: string | null, previousId: string | null, error: unknown) {
  useAPPractice.setState({
    ...empty, blueprintId: id, previousId, stage: "error",
    error: error instanceof Error ? error.message : "Could not check this exercise.",
  });
}

export const useAPPractice = create<Practice>((set, get) => ({
  ...empty,
  async resume(id) {
    const token = ++generation;
    if (!id || !isAPPractice(id)) {
      set(empty);
      return;
    }
    const previousId = get().blueprintId === id || get().stage === "loading" ? get().previousId : null;
    set({ ...empty, stage: "loading", blueprintId: id, previousId });
    try {
      const data = await practiceApi.resume(id);
      if (token === generation && isAPPractice(id)) accept(id, data, previousId);
    } catch (error) {
      if (token === generation && isAPPractice(id)) fail(id, previousId, error);
    }
  },
  async submit(answer) {
    const { blueprintId: id, previousId, stage, decisionId } = get();
    if (stage !== "reveal" || !id || !decisionId || !isAPPractice(id) || !issuedPolicy(get().policy)) return;
    const token = ++generation;
    set({ stage: "loading", error: null });
    try {
      const data = await practiceApi.revise(id, decisionId, answer);
      if (token === generation && isAPPractice(id)) {
        if (data.decisionId !== decisionId || data.stage !== "review") throw new Error("Reopen the saved exercise.");
        accept(id, data, previousId);
      }
    } catch (error) {
      if (token === generation && isAPPractice(id)) fail(id, previousId, error);
    }
  },
}));

/** One explicit prediction creates one exercise. Retry a lost POST with the same key. */
export async function startAPPractice(prediction: APCause) {
  if (useAPPractice.getState().stage === "loading") return;
  const token = ++generation;
  const board = useBlueprint.getState();
  const previousId = board.blueprintId;
  useAPPractice.setState({ ...empty, stage: "loading", previousId });
  try {
    if (board.whatIf) throw new Error("Save or discard your what-if before starting a case.");
    await board.flushSave();
    const current = useBlueprint.getState();
    if (token !== generation || current.blueprintId !== previousId) return;
    if (current.saveState !== "saved" && current.saveState !== "idle") {
      throw new Error("Resolve pending changes before starting a case.");
    }
    if (!retry || retry.prior !== previousId || retry.prediction !== prediction) {
      retry = { prior: previousId, prediction, key: crypto.randomUUID().replaceAll("-", "") };
    }
    const data = await practiceApi.start(prediction, retry.key);
    if (token !== generation || useBlueprint.getState().blueprintId !== previousId) return;
    if (!await current.openBlueprint(data.blueprintId)) {
      throw new Error("The prediction was saved. Retry or open the practice case from your library.");
    }
    retry = null;
    // During openBlueprint the screen may have started a new, authoritative GET.
    if (token === generation && isAPPractice(data.blueprintId)) accept(data.blueprintId, data, previousId);
  } catch (error) {
    if (token === generation) {
      fail(null, previousId, error);
      throw error;
    }
  }
}
