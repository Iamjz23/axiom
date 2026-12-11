/**
 * The browser session an assessment belongs to (M7.1).
 *
 * It is stable across a tab close and reload (localStorage, not
 * sessionStorage), and it is per browser, not per case: one session can hold
 * assessments of several cases without merging them.
 */
export function sessionId(): string {
  const key = "axiom-session-id";
  let value = localStorage.getItem(key);
  if (!value) {
    value = crypto.randomUUID();
    localStorage.setItem(key, value);
  }
  return value;
}
