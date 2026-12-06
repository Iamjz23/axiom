import type { GraphPayload } from "../domain/snapshot";

export type BlueprintSummary = { id: string; title: string; mode: string };
export type SourceSummary = {
  id: string;
  title: string;
  source_key: string;
  author: string | null;
  source_type: string;
  captured_at: string;
  as_of: string | null;
  url: string | null;
  sha256: string;
  share_scope: string;
  version: number;
};
export type SourceDetail = SourceSummary & { text: string };
export type Branch = {
  id: string;
  blueprint_id: string;
  name: string;
  parent_id: string | null;
  parent_rev: number | null;
  rev: number;
  graph: GraphPayload;
};
export type BranchMeta = { id: string; name: string; parent_id: string | null; rev: number };
export type BlueprintListItem = BlueprintSummary & { branches: BranchMeta[] };
export type BlueprintDetail = {
  blueprint: BlueprintSummary;
  branches: BranchMeta[];
  sources: SourceSummary[];
  private_logs: number;
};
export type StatePayload = {
  blueprint: BlueprintSummary | null;
  branch: Branch | null;
  sources: SourceSummary[];
  private_logs: number;
};
export type FieldLog = {
  id: string;
  branch_id: string;
  branch_rev: number;
  node_id: string;
  input_key: string | null;
  source_id: string | null;
  observed_at: string;
  contact_role: string | null;
  question_id: string | null;
  source_type: string;
  sample_scope: string;
  observation: string;
  value_text: string | null;
  unit: string | null;
  numerator: number | null;
  denominator: number | null;
  verdict: "supported" | "contradicted" | "unresolved";
  share_scope: string;
};
export type LocateResult = {
  status: "matched" | "missing" | "ambiguous";
  source_id: string;
  source_sha256: string;
  span?: { start: number; end: number };
  context: { prefix: string; match: string; suffix: string } | null;
};
export type DrillAttempt = {
  id: string;
  branch_id: string;
  branch_rev: number;
  node_id: string;
  source_id: string | null;
  phase: "mechanism" | "transfer";
  family: string;
  variant_id: string;
  input_fingerprint: string;
  answers: Array<string | number>;
  score: number;
  assisted: boolean;
  created_at: string;
};

export type ActionResult = {
  request_id: string;
  branch_id: string;
  base_rev: number;
  origin: "fixture" | "template" | "live";
  payload: Record<string, unknown>;
  warnings: string[];
};

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body) headers.set("Content-Type", "application/json");
  // One local operator: a stale cached list after a delete is a lie, so never
  // let the browser answer an API read from its cache.
  const response = await fetch(path, {
    cache: "no-store",
    ...init,
    headers,
    credentials: "same-origin",
  });
  const text = await response.text();
  const body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!response.ok) {
    throw new ApiError(
      response.status,
      (body.code as string) ?? "unavailable",
      (body.message as string) ?? response.statusText,
      body,
    );
  }
  return body as T;
}

export const api = {
  state: () => request<StatePayload>("/api/state"),

  createBlueprint: (input: {
    title: string;
    mode?: string;
    graph: GraphPayload;
    blueprint_id?: string;
    branch_id?: string;
  }) =>
    request<{ blueprint: BlueprintSummary; branch_id: string; rev: number }>("/api/blueprints", {
      method: "POST",
      body: JSON.stringify({ mode: "business", ...input }),
    }),

  readBranch: (branchId: string) => request<Branch>(`/api/branches/${branchId}`),

  readBlueprint: (blueprintId: string) =>
    request<BlueprintDetail>(`/api/blueprints/${blueprintId}`),

  listBlueprints: () => request<{ items: BlueprintListItem[] }>("/api/blueprints"),

  saveBranch: (branchId: string, baseRev: number, graph: GraphPayload) =>
    request<{ id: string; rev: number }>(`/api/branches/${branchId}`, {
      method: "PUT",
      body: JSON.stringify({ base_rev: baseRev, graph }),
    }),

  forkBranch: (
    branchId: string,
    input: { child_id: string; name: string; base_rev: number; graph?: GraphPayload },
  ) =>
    request<Branch>(`/api/branches/${branchId}/fork`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  listSources: (blueprintId: string) =>
    request<{ items: SourceSummary[] }>(`/api/blueprints/${blueprintId}/sources`),

  addSource: (
    blueprintId: string,
    input: {
      title: string;
      text: string;
      author?: string | null;
      source_type?: string;
      captured_at?: string | null;
      as_of?: string | null;
      url?: string | null;
      share_scope?: "private" | "shareable";
      source_key?: string | null;
    },
  ) =>
    request<SourceSummary>(`/api/blueprints/${blueprintId}/sources`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  readSource: (sourceId: string) => request<SourceDetail>(`/api/sources/${sourceId}`),

  setSourceShare: (sourceId: string, shareScope: "private" | "shareable") =>
    request<SourceSummary>(`/api/sources/${sourceId}/share`, {
      method: "PATCH",
      body: JSON.stringify({ share_scope: shareScope }),
    }),

  locate: (sourceId: string, input: { start: number; end: number; quote: string }) =>
    request<LocateResult>(`/api/sources/${sourceId}/locate`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  listLogs: (branchId: string) =>
    request<{ items: FieldLog[] }>(`/api/branches/${branchId}/logs`),

  addLog: (
    branchId: string,
    input: {
      base_rev: number;
      node_id: string;
      input_key?: string | null;
      source_id?: string | null;
      observed_at: string;
      contact_role?: string | null;
      question_id?: string | null;
      source_type: string;
      sample_scope: string;
      observation: string;
      value_text?: string | null;
      unit?: string | null;
      numerator?: number | null;
      denominator?: number | null;
      verdict: "supported" | "contradicted" | "unresolved";
      share_scope?: "private" | "shareable";
    },
  ) =>
    request<FieldLog>(`/api/branches/${branchId}/logs`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  setLogShare: (logId: string, shareScope: "private" | "shareable") =>
    request<FieldLog>(`/api/logs/${logId}/share`, {
      method: "PATCH",
      body: JSON.stringify({ share_scope: shareScope }),
    }),

  setLogVerdict: (logId: string, verdict: "supported" | "contradicted" | "unresolved") =>
    request<FieldLog>(`/api/logs/${logId}`, {
      method: "PATCH",
      body: JSON.stringify({ verdict }),
    }),

  deleteLog: (logId: string) =>
    request<{ deleted: string }>(`/api/logs/${logId}`, { method: "DELETE" }),

  deleteDrill: (branchId: string, attemptId: string) =>
    request<{ deleted: string }>(`/api/branches/${branchId}/drill-attempts/${attemptId}`, {
      method: "DELETE",
    }),

  listDrills: (branchId: string) =>
    request<{ items: DrillAttempt[] }>(`/api/branches/${branchId}/drill-attempts`),

  addDrill: (
    branchId: string,
    input: {
      base_rev: number;
      node_id: string;
      source_id?: string | null;
      phase: "mechanism" | "transfer";
      family: string;
      variant_id: string;
      input_fingerprint: string;
      answers: Array<string | number>;
      score: number;
      assisted: boolean;
    },
  ) =>
    request<DrillAttempt>(`/api/branches/${branchId}/drill-attempts`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  runAction: (
    action: "deconstruct" | "challenge" | "rewire" | "drill" | "battle-card",
    input: {
      request_id: string;
      blueprint_id: string;
      branch_id: string;
      base_rev: number;
      target_id?: string | null;
      source_spans?: Array<{ source_id: string; start: number; end: number }>;
      args: Record<string, unknown>;
    },
    signal?: AbortSignal,
  ) =>
    request<ActionResult>(`/api/${action}`, {
      method: "POST",
      body: JSON.stringify(input),
      signal,
    }),
};
