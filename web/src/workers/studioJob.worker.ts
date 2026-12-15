import { stressBreakpoints } from "../domain/breakpoints";
import { liability } from "../domain/liability";
import { projectProbe } from "../domain/probe";
import { fromGraphPayload } from "../domain/snapshot";
import { solveTarget } from "../domain/synthesis";
import type { StudioRequest } from "./studioJob";

const scope = self as unknown as {
  onmessage: (event: MessageEvent<StudioRequest>) => void;
  postMessage: (value: unknown) => void;
};

scope.onmessage = ({ data }) => {
  try {
    const { nodes, edges } = fromGraphPayload(data.graph);
    const board = projectProbe(nodes, edges, data.volume);
    if (board.derived.digest !== data.digest) throw new Error("Input changed");
    const { task } = data;
    const result = task.type === "solve" ? solveTarget(board, task.input, task.target)
      : task.type === "breakpoints" ? stressBreakpoints(board, task.input, task.target)
      : liability(board, task.pins, task.branch, task.revision, task.owner);
    scope.postMessage({ result });
  } catch {
    scope.postMessage({ result: null });
  }
};
