import type { deriveReceipt, ReceiptChoices } from "../domain/caseReceipt";

export type CaseLine = ReturnType<typeof deriveReceipt>["lines"][number];
export type Role = keyof ReceiptChoices["picks"];
export const labels: Record<Role, string> = {
  requirements: "Requirements", contents: "Sent contents", terms: "Amounts", rule: "Approval rule",
  edited: "Entry", requested: "Requested", assigned: "Assigned", approval: "Approved",
  submitted: "Upload", receipt: "Receipt", deadline: "Cutoff", status: "Status only",
};

export const roles = Object.keys(labels) as Role[];

// These shortcuts only offer a role next to a complete source line. A hint
// is not a pick. No automatic scope binding, money parsing, or status claims.
export function deadlineHint(text: string) {
  const clocks = text.match(/\b\d{1,2}:\d{2}\b/g);
  if (clocks?.length !== 1) return null;
  const found = text.match(/\b(?:by|before)\s+((?:[01]\d|2[0-3]):[0-5]\d)\s+(inclusive|exclusive)\b/i);
  if (!found || /\b(?:not|unless|except|before|or)\b/i.test(text)) return null;
  return { cutoff: found[1], inclusive: found[2].toLowerCase() === "inclusive" };
}

function offer(line: CaseLine, revision: string): Role | null {
  const text = line.text;
  if (deadlineHint(text) && /\b(receipt|deadline|cutoff)\b/i.test(text)) return "deadline";
  if (/\b(must include|required items|must contain)\b/i.test(text)) return "requirements";
  if (/\b(approval rule|must approve|approval required)\b/i.test(text)) return "rule";
  if (!line.time || !revision || !text.split(/[^\p{L}\p{N}_-]+/u).includes(revision)) return null;
  if (/\b(not approved|not yet|never|did not|denied|revoked|rejected|refused|failed|pending|unconfirmed|not received)\b/i.test(text)) return null;
  const matches: Role[] = [];
  if (/\b(receipt\s*#|received\b)/i.test(text)) matches.push("receipt");
  if (/\b(upload (initiated|started)|submitted)\b/i.test(text)) matches.push("submitted");
  if (/\bassigned\b/i.test(text)) matches.push("assigned");
  if (/\brequested\b/i.test(text)) matches.push("requested");
  if (/\bapproved\b/i.test(text) && !/\b(status|CRM|last approval)\b/i.test(text)) matches.push("approval");
  if (/\b(entered|edited)\b/i.test(text)) matches.push("edited");
  return matches.length === 1 ? matches[0] : null;
}

// A visible foreign composite ID or a different number in the same ID
// series suppresses the shortcut. Unlabelled lines still require a human pick.
function anotherIdentity(text: string, record: string, revision: string) {
  for (const id of [record, revision]) {
    const family = id.match(/^([a-z]+)\d+$/i)?.[1]?.toLowerCase();
    if (family && [...text.matchAll(/(?<![\p{L}\p{N}_])([a-z]+)\d+(?![\p{L}\p{N}_])/giu)]
      .some(item => item[1].toLowerCase() === family && item[0] !== id)) return true;
  }
  return [...text.matchAll(/([\p{L}\p{N}_-]+)\/([\p{L}\p{N}_-]+)/gu)].some(
    ([, left, right]) => (right === revision && left !== record) || (left === record && right !== revision));
}

export function roleHints(lines: CaseLine[], revision: string, record: string) {
  const byRole = new Map<Role, CaseLine | null>();
  for (const line of lines) {
    if (anotherIdentity(line.text, record, revision)) continue;
    const role = offer(line, revision);
    if (role) byRole.set(role, byRole.has(role) ? null : line);
  }
  const result = new Map<number, Role>();
  for (const [role, line] of byRole) if (line) result.set(line.start, role);
  return result;
}
