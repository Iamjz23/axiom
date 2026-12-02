import { afterEach, beforeEach } from "vitest";
import { cleanup } from "@testing-library/react";

// One DOM reset per test; the suite never shares component state between cases.
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
});
