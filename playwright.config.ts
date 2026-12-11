import { defineConfig, devices } from "@playwright/test";

// One origin: the built client is mounted by FastAPI, exactly as it ships.
// The gate builds `web/dist` first; this config starts its own server on a
// port that is not the development port, with its own data directory.
export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 45_000,
  expect: { timeout: 8_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: process.env.AXIOM_E2E_BASE ?? "http://127.0.0.1:8011",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    ...devices["Desktop Chrome"],
    viewport: { width: 1440, height: 900 },
  },
  webServer: process.env.AXIOM_E2E_BASE
    ? undefined
    : {
        command: "uv run --project api python -m axiom serve --port 8011",
        url: "http://127.0.0.1:8011/api/health",
        reuseExistingServer: false,
        timeout: 120_000,
        env: { AXIOM_DATA_DIR: ".e2e-data" },
      },
});
