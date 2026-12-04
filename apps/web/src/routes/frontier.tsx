/**
 * The Frontier route: a notebook's ranked questions, and the inbox.
 *
 * The screen itself is `notebook/DiscoveryInbox`, which is also mounted inside a
 * notebook as a panel. This route exists so the frontier is reachable from the
 * primary navigation — an inbox that only exists inside one notebook's tab is
 * hard to find and impossible to link to, and the ticket's word for that is an
 * orphan.
 *
 * Which notebook? The most recent one, matching the Discovery screen's rule: a
 * frontier is about one notebook's questions, and a route with no notebook in the
 * path has to pick one the same way the product already picks for discovery.
 */
import { useCallback, useEffect, useState } from "react";
import type { AppState } from "./app";
import { errorText } from "./app";
import { DiscoveryInbox } from "../notebook/DiscoveryInbox";

type Choice = { notebook_id: string; title: string; branch_id: string | null };

export function FrontierRoute({ state }: { state: AppState }) {
  const [choice, setChoice] = useState<Choice | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!state.session) {
      setLoading(false);
      return;
    }
    try {
      const list = await state.client.listNotebooks();
      const first = list.items[0];
      if (!first) {
        setChoice(null);
        setLoading(false);
        return;
      }
      const snapshot = await state.client.snapshot(first.notebook_id);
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
  }, [state]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="route frontier-route">
      <header className="route-head">
        <h1>Frontier</h1>
        {choice && <p className="small muted">{choice.title}</p>}
      </header>

      {loading && <p className="muted">Reading the frontier…</p>}
      {error && (
        <p className="banner danger" role="alert">
          {error}
        </p>
      )}
      {!loading && !choice && !error && (
        <div className="empty-state" data-testid="frontier-no-notebook">
          <h2>No notebook yet</h2>
          <p className="muted">
            A frontier is a notebook's own open questions. Begin one on Home and its
            questions will appear here.
          </p>
        </div>
      )}
      {choice && !choice.branch_id && (
        <p className="banner danger" role="alert">
          This notebook has no branch, so there is nothing to ask about.
        </p>
      )}
      {choice?.branch_id && (
        <DiscoveryInbox
          state={state}
          notebookId={choice.notebook_id}
          branchId={choice.branch_id}
        />
      )}
    </div>
  );
}
