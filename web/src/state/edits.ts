import { captureLayer, type LayerGraph } from "../domain/whatIf";

export type GraphSnapshot = LayerGraph;
type History = GraphSnapshot & { history: GraphSnapshot[]; future: GraphSnapshot[]; lastEditKey: string | null; lastEditAt: number };
const HISTORY_LIMIT = 20;
const EDIT_COALESCE_MS = 600;

export function pushHistory(history: GraphSnapshot[], before: GraphSnapshot) {
  return [...history, before].slice(-HISTORY_LIMIT);
}

/** A snapshot includes confidence and identity, not just the edited number.
 * Supply the clock explicitly; no timers or storage in history transitions. */
export function recordEdit(state: History, key: string | undefined, now: number) {
  if (key && key === state.lastEditKey && now - state.lastEditAt < EDIT_COALESCE_MS) return { lastEditAt: now };
  return { history: pushHistory(state.history, captureLayer(state)), future: [], lastEditKey: key ?? null, lastEditAt: now };
}

export function travelEdit(state: History, direction: "undo" | "redo") {
  const back = direction === "undo";
  const step = back ? state.history.at(-1) : state.future[0];
  if (!step) return null;
  const now = captureLayer(state);
  return {
    step,
    history: back ? state.history.slice(0, -1) : pushHistory(state.history, now),
    future: back ? [now, ...state.future].slice(0, HISTORY_LIMIT) : state.future.slice(1),
  };
}
