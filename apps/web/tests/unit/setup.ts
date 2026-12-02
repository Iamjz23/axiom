import { afterEach, beforeEach } from "vitest";

/**
 * Storage reset between cases, guarded so a pure-state suite never depends on a
 * DOM being ready: jsdom storage can be absent under a slow boot (a real flake
 * seen under `hermes verify`), and the reducer tests do not need it at all.
 */
beforeEach(() => {
  for (const store of [globalThis.localStorage, globalThis.sessionStorage]) {
    try {
      store?.clear();
    } catch {
      // Storage denied or absent in this environment: nothing to reset.
    }
  }
});

afterEach(async () => {
  const { cleanup } = await import("@testing-library/react");
  cleanup();
});
