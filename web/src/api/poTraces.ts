import { request, type ImportMapping } from "./client";

export const PO_MAPPING = {
  case_key: "purchase_line", activity: "activity", timestamp: "at",
  time_format: "%Y-%m-%dT%H:%M:%S.%f%z", delimiter: ",",
};
export const PO_HEADER = "purchase_line,trace,event_no,event_count,activity,at,goods_receipt,gr_based,consignment,coverage,basis";
export function poMapping(m: ImportMapping) {
  return Object.entries(PO_MAPPING).every(([name, value]) => m[name as keyof ImportMapping] === value)
    && !m.role && !m.quantity && !m.unit_price && !m.parent_key && !m.grain && !m.item_key
    && !m.time_zone && !Object.keys(m.object_keys ?? {}).length;
}

export type Posting = { activity: string; at: string | null; ordinal: number; row: number; tied: boolean };
export type Line = {
  ordinal: number; trace: number; events: Posting[]; coverage: "complete" | "unknown" | "censored";
  policy: "receipt_first" | "invoice_first_permitted" | "consignment" | "two_way" | "unknown";
  relation: "before" | "after" | "missing" | "tied" | "ambiguous" | "not_yet_observable" | "unknown" | "not_applicable";
  question: string; reason: string;
};
export type POReport = {
  version: "bpi2019-lines/1"; receipt: string; scope: "private" | "shareable"; local_only: true;
  basis: "synthetic" | "public"; lines: Line[]; source_version: number; event_count: number;
  csv_sha256_lf: string;
};
type Input = {
  base_rev: number; current: { import_id: string; fingerprint: string };
  confirmed_line: boolean; confirmed_authorized: boolean; expected_receipt?: string;
};
export const poTraces = {
  read: (branch: string, input: Input, signal: AbortSignal) =>
    request<POReport>("/api/branches/" + encodeURIComponent(branch) + "/po-traces", {
      method: "POST", body: JSON.stringify(input), signal, redirect: "error",
    }),
};
