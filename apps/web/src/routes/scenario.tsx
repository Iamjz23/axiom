/**
 * The Scenario route: a scenario, its fork, and what the fork changed.
 *
 * The screen itself is `notebook/ScenarioComparison`, which is also mounted as a
 * panel inside a notebook. This route exists so a comparison is linkable and
 * reachable from the primary navigation — a panel that only exists behind one
 * notebook's toggle is an orphan, the same rule the frontier inbox follows.
 *
 * Which notebook? The most recent one, matching the frontier and discovery routes:
 * a scenario is about one notebook's branches, so a route with no notebook in the
 * path has to pick one the way the product already picks.
 */
import { useCallback, useEffect, useState } from "react";
import type { AppState } from "./app";
import { errorText } from "./app";
import { ScenarioComparison } from "../notebook/ScenarioComparison";

type Choice = { notebook_id: string; title: string; branch_id: string | null };

export function ScenarioRoute({ state }: { state: AppState }) {
  const [choice, setChoice] = useState<Choice | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Discovery depends on the client and the session, NOT on `state`'s identity:
  // `app.tsx` rebuilds that object on every render, and depending on it re-ran the
  // fetch after every announcement. The two fields are the real inputs.
  const client = state.client;
  const session = state.session;
  const announce = state.announce;

  const load = useCallback(async () => {
    if (!session) {
      setLoading(false);
      return;
    }
    try {
      const list = await client.listNotebooks();
      const first = list.items[0];
      if (!first) {
        setChoice(null);
        setLoading(false);
        return;
      }
      const snapshot = await client.snapshot(first.notebook_id);
      setChoice({
        notebook_id: first.notebook_id,
        title: first.title,
        branch_id: snapshot.branches[0]?.branch.branch_id ?? null,
      });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [client, session]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="route scenario-route">
      <header className="route-head">
        <h1>Scenario</h1>
        {choice && <p className="small muted">{choice.title}</p>}
      </header>

      {loading && <p className="muted">Reading the scenario…</p>}
      {error && (
        <p className="banner danger" role="alert">
          {error}
        </p>
      )}
      {!loading && !choice && !error && (
        <div className="empty-state" data-testid="scenario-no-notebook">
          <h2>No notebook yet</h2>
          <p className="muted">
            A scenario belongs to a notebook's observed figures. Begin one on Home
            and the 50-unit batch can be declared against it.
          </p>
        </div>
      )}
      {choice && !choice.branch_id && (
        <p className="banner danger" role="alert">
          This notebook has no branch, so there is nothing to fork.
        </p>
      )}
      {choice?.branch_id && (
        <ScenarioComparison
          state={{ ...state, announce }}
          notebookId={choice.notebook_id}
          branchId={choice.branch_id}
        />
      )}
    </div>
  );
}
