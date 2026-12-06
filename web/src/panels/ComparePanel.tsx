import { useEffect, useState } from "react";
import { api } from "../api/client";
import { compareSides, dominance, sensitivity, sideOf, type CompareSide } from "../domain/compare";
import { fromGraphPayload } from "../domain/snapshot";
import { useBlueprint } from "../state/blueprint";

/**
 * Two saved branches are compared only on the same cohort, currency,
 * perspective and mandatory deadline. When those differ the table still shows
 * both conditions, but the delta column is empty and the reason is named.
 */
export function ComparePanel({ onClose }: { onClose: () => void }) {
  const branches = useBlueprint((state) => state.branches);
  const nodes = useBlueprint((state) => state.nodes);
  const edges = useBlueprint((state) => state.edges);
  const requestedUnits = useBlueprint((state) => state.requestedUnits);
  const branchName = useBlueprint((state) => state.branchName);
  const saveState = useBlueprint((state) => state.saveState);
  const [baseline, setBaseline] = useState<CompareSide | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const load = async () => {
      await useBlueprint.getState().saveNow();
      const base = branches.find((branch) => branch.parent_id === null);
      if (!base || branches.length < 2) {
        setError("Fork a branch first: comparison needs two saved revisions.");
        return;
      }
      const branch = await api.readBranch(base.id);
      const graph = fromGraphPayload(branch.graph);
      if (live) {
        setBaseline(
          sideOf({
            name: base.name,
            nodes: graph.nodes,
            edges: graph.edges,
            requestedUnits: graph.requestedUnits,
          }),
        );
      }
    };
    void load().catch((problem: unknown) => {
      if (live) setError(problem instanceof Error ? problem.message : "Could not load the baseline.");
    });
    return () => {
      live = false;
    };
    // The comparison is a snapshot taken when the drawer opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const current = sideOf({ name: branchName, nodes, edges, requestedUnits });
  const comparison = baseline ? compareSides(baseline, current) : null;

  return (
    <div className="drawer" role="dialog" aria-modal="true" aria-label="Compare branches" id="compare-panel">
      <header className="drawer__head">
        <h2>Compare</h2>
        <button type="button" className="quiet small" onClick={onClose}>
          Close
        </button>
      </header>
      <section className="drawer__body">
        {error && (
          <p id="compare-error" role="alert" className="error-text">
            {error}
          </p>
        )}
        {comparison && baseline && (
          <>
            <p className="small muted">
              {baseline.name} → {current.name}. Positive delta means the fork is higher.
            </p>
            {saveState !== "saved" && saveState !== "conflict" && (
              <p id="compare-draft" className="banner" role="status">
                The current branch has unsaved edits; this comparison includes the draft.
              </p>
            )}
            {!comparison.comparable && (
              <div id="compare-warning" className="banner" role="status">
                <strong>No headline delta.</strong> {comparison.reasons.join(" ")}
              </div>
            )}
            <p id="dominance" className="small muted">
              {dominance(baseline, current).reason}
            </p>
            <table className="compare-table">
              <thead>
                <tr>
                  <th scope="col">Measure</th>
                  <th scope="col">{baseline.name}</th>
                  <th scope="col">{current.name}</th>
                  <th scope="col">Delta</th>
                </tr>
              </thead>
              <tbody>
                {comparison.rows.map((row) => (
                  <tr key={row.label} data-row={row.label}>
                    <th scope="row">{row.label}</th>
                    <td>{row.left}</td>
                    <td>{row.right}</td>
                    <td>{comparison.comparable && row.delta !== null ? row.delta : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <h3>Node changes</h3>
            <ul id="node-changes">
              {comparison.nodeChanges.map((change) => (
                <li key={`${change.nodeId}-${change.field}`}>
                  {change.title} · {change.field}: {change.left} → {change.right}
                </li>
              ))}
              {comparison.nodeChanges.length === 0 && <li className="hint">No field changed.</li>}
            </ul>
            <p className="hint">
              The comparison uses each branch&apos;s own saved inputs. A five-day pooled promise
              fails a three-day buyer deadline even when its contribution is higher.
            </p>

            <h3>Sensitivity</h3>
            <table className="compare-table" id="sensitivity-table">
              <thead>
                <tr>
                  <th scope="col">Case</th>
                  <th scope="col">Orders</th>
                  <th scope="col">{baseline.name} served</th>
                  <th scope="col">{current.name} served</th>
                  <th scope="col">{baseline.name} contribution</th>
                  <th scope="col">{current.name} contribution</th>
                </tr>
              </thead>
              <tbody>
                {sensitivity(baseline, current, requestedUnits).map((row) => (
                  <tr key={row.label} data-case={row.label}>
                    <th scope="row">{row.label}</th>
                    <td>{row.units}</td>
                    <td>{row.leftServed}</td>
                    <td>{row.rightServed}</td>
                    <td>{row.leftContribution}</td>
                    <td>{row.rightContribution}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="hint">Three sampled volumes around the saved request, not probabilities.</p>
          </>
        )}
      </section>
    </div>
  );
}
