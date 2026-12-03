import { afterEach, beforeEach } from "vitest";
// jest-dom matchers (toHaveTextContent etc.). Safe under the node environment:
// it only extends expect and touches no DOM at import time.
import "@testing-library/jest-dom/vitest";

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
