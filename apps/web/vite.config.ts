import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// The browser talks to the same origin in production; Vite proxies /v1 to the
// local API so the development surface matches deployment.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/v1": { target: "http://127.0.0.1:8000", changeOrigin: false },
      "/healthz": { target: "http://127.0.0.1:8000", changeOrigin: false },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: true,
  },
  test: {
    // The reducer and selectors under test are pure state: no DOM is needed, so
    // pinning node avoids a jsdom boot flake and keeps the suite fast.
    environment: "node",
    globals: true,
    setupFiles: ["./tests/unit/setup.ts"],
    include: ["tests/unit/**/*.test.ts", "tests/unit/**/*.test.tsx"],
  },
});
