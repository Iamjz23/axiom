import { executePlanTask, type PlanRequest } from "./planTask";

const scope = self as unknown as {
  onmessage: (event: MessageEvent<PlanRequest>) => void;
  postMessage: (value: unknown) => void;
};

scope.onmessage = ({ data }) => {
  scope.postMessage({ id: data.id, result: executePlanTask(data) });
};
