/**
 * The Decisions route: the release gate, mounted where a reader can reach it.
 *
 * The screen itself is `notebook/DecisionGate`, mounted here so the gate is linkable
 * and reachable from the primary navigation — a panel that only exists behind one
 * notebook's toggle is an orphan, the rule the frontier, debate, scenario and
 * experiments routes follow.
 *
 * This route needs no notebook to *read*: the five cases are committed eval inputs and
 * the chain is a pure function of them, so the whole release is legible on a fresh
 * install. It needs one to *decide*, because an acceptance is a write against a
 * notebook's own history — and a decision with nowhere to live would be a note rather
 * than a record.
 */
import type { AppState } from "./app";
import { DecisionGate } from "../notebook/DecisionGate";

export function DecisionsRoute({ state }: { state: AppState }) {
  return (
    <div className="route decisions-route">
      <header className="route-head">
        <h1>Decisions</h1>
      </header>
      <DecisionGate state={state} />
    </div>
  );
}
