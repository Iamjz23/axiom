import {
  runSweepRequest,
  type SweepWorkerRequest,
  type SweepWorkerResponse,
} from "./sweep.protocol";

/**
 * The sweep worker. It owns one synchronous sweep at a time and answers with a
 * plain result; generation IDs and the semantic-digest guard live in
 * state/jobs.ts, which ignores a reply that no longer describes the graph on
 * screen. The worker never touches the network, storage or the DOM.
 */
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<SweepWorkerRequest>) => void) | null;
  postMessage: (message: SweepWorkerResponse) => void;
};

scope.onmessage = (event: MessageEvent<SweepWorkerRequest>) => {
  const message = event.data;
  if (!message || message.type !== "sweep") return;
  try {
    scope.postMessage({ type: "result", id: message.id, result: runSweepRequest(message.request) });
  } catch (error) {
    scope.postMessage({
      type: "error",
      id: message.id,
      message: error instanceof Error ? error.message : "The sweep failed.",
    });
  }
};
