/**
 * The invoice-exception register (handbook section 7, playbook 7).
 *
 * "Build an exception register with case key, duplicate candidate, receipt
 * reference, amount and currency, standard or exception path, verifier, decision
 * time and outcome." This module owns the row shape, the summary the disposition
 * memo prints, and the two stop conditions the handbook names: a confirmed
 * duplicate must never be released, and an unresolved case must have an age.
 */

export type ExceptionOutcome = "released" | "held" | "escalated";
export type ExceptionPath = "standard" | "exception";

export type ExceptionRow = {
  id: string;
  caseKey: string;
  duplicateCandidate: boolean;
  receiptReference: string;
  amountMinor: number | null;
  currency: "CAD" | "USD";
  path: ExceptionPath;
  verifier: string;
  decidedAt: string;
  outcome: ExceptionOutcome;
  note: string;
};

export type RegisterTotals = { currency: "CAD" | "USD"; amountMinor: number };

export type RegisterSummary = {
  rows: ExceptionRow[];
  released: number;
  held: number;
  escalated: number;
  duplicates: number;
  /** Released while flagged as a duplicate: the stop condition. */
  inappropriateReleases: ExceptionRow[];
  /** Held or escalated, with the days since the decision where a date exists. */
  unresolved: Array<{ row: ExceptionRow; ageDays: number | null }>;
  oldestUnresolvedDays: number | null;
  totals: RegisterTotals[];
  /** Two cases sharing a receipt reference: the pair a reviewer must explain. */
  ambiguousPair: [ExceptionRow, ExceptionRow] | null;
  ordinary: ExceptionRow | null;
  /** Fields the register cannot answer yet, in reading order. */
  unverified: string[];
};

function daysBetween(from: string, to: string): number | null {
  if (!from || !to) return null;
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return Math.max(0, Math.round((end - start) / 86_400_000));
}

export function registerSummary(rows: ExceptionRow[], today: string): RegisterSummary {
  const released = rows.filter((row) => row.outcome === "released");
  const held = rows.filter((row) => row.outcome === "held");
  const escalated = rows.filter((row) => row.outcome === "escalated");
  const duplicates = rows.filter((row) => row.duplicateCandidate);
  const inappropriateReleases = released.filter((row) => row.duplicateCandidate);

  const unresolved = [...held, ...escalated].map((row) => ({
    row,
    ageDays: daysBetween(row.decidedAt, today),
  }));
  const ages = unresolved
    .map((entry) => entry.ageDays)
    .filter((age): age is number => age !== null);
  const oldestUnresolvedDays = ages.length > 0 ? Math.max(...ages) : null;

  const totalsByCurrency = new Map<"CAD" | "USD", number>();
  for (const row of rows) {
    if (row.amountMinor === null) continue;
    totalsByCurrency.set(row.currency, (totalsByCurrency.get(row.currency) ?? 0) + row.amountMinor);
  }
  const totals = [...totalsByCurrency.entries()]
    .map(([currency, amountMinor]) => ({ currency, amountMinor }))
    .sort((left, right) => left.currency.localeCompare(right.currency));

  // The ambiguous pair: two different cases matched against one receipt.
  let ambiguousPair: [ExceptionRow, ExceptionRow] | null = null;
  for (let index = 0; index < rows.length && !ambiguousPair; index += 1) {
    const row = rows[index];
    if (!row.receiptReference) continue;
    const twin = rows
      .slice(index + 1)
      .find(
        (candidate) =>
          candidate.receiptReference === row.receiptReference && candidate.caseKey !== row.caseKey,
      );
    if (twin) ambiguousPair = [row, twin];
  }

  const ordinary = released.find((row) => !row.duplicateCandidate) ?? null;

  const unverified: string[] = [];
  const missingReceipt = rows.filter((row) => !row.receiptReference).length;
  const missingAmount = rows.filter((row) => row.amountMinor === null).length;
  const missingDate = rows.filter((row) => !row.decidedAt).length;
  const missingVerifier = rows.filter((row) => !row.verifier).length;
  if (missingReceipt) unverified.push(`${missingReceipt} case(s) without a receipt reference`);
  if (missingAmount) unverified.push(`${missingAmount} case(s) without an amount`);
  if (missingDate) unverified.push(`${missingDate} case(s) without a decision date`);
  if (missingVerifier) unverified.push(`${missingVerifier} case(s) without a named verifier`);
  if (oldestUnresolvedDays !== null) {
    unverified.push(`an unresolved case is ${oldestUnresolvedDays} day(s) old`);
  }

  return {
    rows,
    released: released.length,
    held: held.length,
    escalated: escalated.length,
    duplicates: duplicates.length,
    inappropriateReleases,
    unresolved,
    oldestUnresolvedDays,
    totals,
    ambiguousPair,
    ordinary,
    unverified,
  };
}

/** A row that is safe to store: the panel and the pack both go through this. */
export function validRow(row: Partial<ExceptionRow>): ExceptionRow | null {
  const caseKey = (row.caseKey ?? "").trim();
  if (!caseKey) return null;
  return {
    id: (row.id ?? `case-${caseKey.toLowerCase()}`).trim(),
    caseKey,
    duplicateCandidate: Boolean(row.duplicateCandidate),
    receiptReference: (row.receiptReference ?? "").trim(),
    amountMinor:
      typeof row.amountMinor === "number" && Number.isFinite(row.amountMinor) && row.amountMinor >= 0
        ? Math.round(row.amountMinor)
        : null,
    currency: row.currency === "USD" ? "USD" : "CAD",
    path: row.path === "exception" ? "exception" : "standard",
    verifier: (row.verifier ?? "").trim(),
    decidedAt: (row.decidedAt ?? "").trim(),
    outcome:
      row.outcome === "released" || row.outcome === "escalated" ? row.outcome : "held",
    note: (row.note ?? "").trim(),
  };
}
