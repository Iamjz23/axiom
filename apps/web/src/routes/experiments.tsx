/**
 * The Experiments route: a bounded field test, its lifecycle and its funding gate.
 *
 * The screen itself is `notebook/ExperimentCard`, mounted here so a test is linkable
 * and reachable from the primary navigation — a panel that only exists behind one
 * notebook's toggle is an orphan, the same rule the frontier, debate and scenario
 * routes follow.
 *
 * This route needs no notebook and no branch: a field experiment is about a decision,
 * not about one notebook's graph, and the committed cases carry everything the screen
 * renders. Requiring a notebook would make the screen unreachable on a fresh install,
 * which is where a reader is most likely to want it.
 */
import type { AppState } from "./app";
import { ExperimentCard } from "../notebook/ExperimentCard";

export function ExperimentsRoute({ state }: { state: AppState }) {
  return (
    <div className="route experiments-route">
      <header className="route-head">
        <h1>Experiments</h1>
      </header>
      <ExperimentCard state={state} />
    </div>
  );
}
