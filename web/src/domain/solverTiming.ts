/** Opt-in local PerformanceTimeline timings. A benchmark sets the mark before
 * app boot. Only fixed stage names and durations; never graph data or IDs. */
const profile = typeof window !== "undefined" &&
  (window.performance?.getEntriesByName?.("axiom:profile", "mark").length ?? 0) > 0;

type Stage = "semantic" | "compile" | "solve" | "compare" | "serial";

export function timeStage<T>(stage: Stage, run: () => T): T {
  if (!profile) return run();
  const start = performance.now();
  try {
    return run();
  } finally {
    performance.measure("axiom:" + stage, { start });
  }
}
