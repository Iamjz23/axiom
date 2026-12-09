/**
 * The browser session an assessment belongs to (M7.1).
 *
 * It is stable across a close and reload, and it is per browser, not per case:
 * one session can hold assessments of several cases without merging them.
 */
export function sessionId(): string {
  const key = "axiom-session-id";
  let value = sessionStorage.getItem(key);
  if (!value) {
    value = crypto.randomUUID();
    sessionStorage.setItem(key, value);
  }
  return value;
}
