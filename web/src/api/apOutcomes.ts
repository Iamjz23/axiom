import { request } from "./client";

type Selection = { import_id: string; fingerprint: string };
export type APCheck = {
  base_rev: number; current: Selection; reference?: Selection;
  basis: "synthetic" | "redacted"; policy_id: string; required_role: string;
  window_start: string; cutoff: string; observed_through: string;
  confirmed_invoice: boolean; confirmed_authorized: boolean; expected_receipt?: string;
};

export type APMetric = {
  numerator: number | null; denominator: number | null; confirmed: number; unknown: number;
};
export type APReport = {
  status: "stop" | "unknown" | "descriptive";
  open: APMetric; unsafe: APMetric; authority_unknown: number;
  scope: "private" | "shareable"; source_version: number; records: number;
  invoices: number; duplicates: number; unassigned_rows: number; excluded: number;
  issues: Record<string, number>;
  witnesses: { invoice: number; lines: number[]; reasons: string[] }[];
};

export type APResult = {
  version: "ap-cutoff/1"; receipt: string; basis: APCheck["basis"]; local_only: true;
  current: APReport; reference: APReport | null;
  comparison: {
    state: "matched" | "displaced" | "different_cohort" | "blocked";
    newly_open: number | null; newly_cleared: number | null; same_advances: boolean | null;
  } | null;
};

export const apOutcomes = {
  check: (branchId: string, input: APCheck, signal: AbortSignal) =>
    request<APResult>("/api/branches/" + encodeURIComponent(branchId) + "/ap-outcomes", {
      method: "POST", body: JSON.stringify(input), signal, redirect: "error",
    }),
};
