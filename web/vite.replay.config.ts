import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

/**
 * The replay bundle: the same domain modules the browser runs, compiled for
 * Node and loaded by `infra/replay/run.mjs`. Kept out of the app bundle so the
 * browser never pays for it and the runner cannot drift from the UI.
 */
export default defineConfig({
  build: {
    outDir: "replay-dist",
    emptyOutDir: true,
    target: "node24",
    lib: {
      entry: fileURLToPath(new URL("./src/replay/entry.ts", import.meta.url)),
      formats: ["es"],
      fileName: () => "replay.mjs",
    },
  },
});
