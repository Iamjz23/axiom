import type { APCause, APPracticeRecord, APRevision } from "../domain/apPractice";
import { request } from "./client";

export const practiceApi = {
  start: (prediction: APCause, requestKey: string) =>
    request<APPracticeRecord>("/api/ap-practice", {
      method: "POST", body: JSON.stringify({ prediction, requestKey }),
    }),
  resume: (id: string) =>
    request<APPracticeRecord>("/api/blueprints/" + encodeURIComponent(id) + "/ap-practice"),
  revise: (id: string, decisionId: string, revision: APRevision) =>
    request<APPracticeRecord>("/api/blueprints/" + encodeURIComponent(id) + "/ap-practice", {
      method: "POST", body: JSON.stringify({ decisionId, revision }),
    }),
};
