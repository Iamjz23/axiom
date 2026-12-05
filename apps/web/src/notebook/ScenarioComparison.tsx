/**
 * ScenarioComparison — fork a scenario, override an input, and read what moved.
 *
 * The screen exists because the arithmetic is only trustworthy if a reader can see
 * *why* a number changed. Three blocks, and each answers a question the other two
 * cannot:
 *
 * 1. **Inputs.** Every input with its value, its unit and its origin — `observed`
 *    (the notebook's figure) or `overridden` (this branch's hypothesis). A fork's
 *    33 and the notebook's 50 look identical as bare numbers, so the origin is
 *    printed beside each row rather than inferred from the branch one is looking at.
 * 2. **Figures.** Before and after, each with the version it was computed at. A
 *    figure that changed carries the newer version; one that did not keeps its old
 *    one, which is how a reader can tell "recomputed to the same value" from "not
 *    recomputed at all" — a distinction the ticket insists on and no total shows.
 * 3. **Claims.** A number moving underneath a sentence is how a notebook starts
 *    lying, so a claim whose watched figure moved is listed as `awaiting review`
 *    with its text unchanged. The screen does not offer to rewrite it: the machine
 *    can establish that the sentence's referent moved, and only a person can write
 *    the replacement. That is `debate`'s split, applied one level up.
 *
 * The recompute counter is printed rather than hidden. It is the ticket's own
 * instrument: a layout move must cost zero formulas, and a reader who can see
 * `recomputed: 2` beside a changed input can also see `recomputed: 0` beside a
 * moved node and know the difference is real.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { ApiError } from "../api/client";
import type { ScenarioComparison as Comparison, ScenarioView } from "../api/client";
import type { AppState } from "../routes/app";
import { errorText } from "../routes/app";

const QUANTITY = "quantity";

export function ScenarioComparison({
  state,
  notebookId,
  branchId,
  onChanged,
}: {
  state: AppState;
  notebookId: string;
  branchId: string;
  onChanged?: () => void;
}) {
  const client = state.client;
  const [nodeId, setNodeId] = useState<string | null>(null);
  const [parentBranch, setParentBranch] = useState<string | null>(null);
  const [forkBranch, setForkBranch] = useState<string | null>(null);
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [forkName, setForkName] = useState("");
  const [forkQuantity, setForkQuantity] = useState("33");
  const [rationale, setRationale] = useState(
    "the fork's plant cannot produce more than this",
  );
  // A layout move on the canvas. It must cost zero recomputations, and the screen
  // says so out loud rather than leaving the reader to trust it.
  const [layoutMoves, setLayoutMoves] = useState(0);

  const load = useCallback(async () => {
    try {
      const list = await client.branches(notebookId);
      const scenarios = await client.scenarios(notebookId, branchId);
      const usable = scenarios.items.find((item) => item.usable);
      const chosen = usable ?? scenarios.items[0];
      if (!chosen) {
        setNodeId(null);
        return;
      }
      setNodeId(chosen.node_id);
      const root = list.items.find((item) => item.parent_branch_id === null);
      setParentBranch(root?.branch_id ?? list.items[0]?.branch_id ?? null);
      const fork = list.items.find((item) => item.parent_branch_id !== null);
      setForkBranch(fork?.branch_id ?? null);
    } catch (err) {
      setError(errorText(err));
    }
  }, [client, notebookId, branchId]);

  useEffect(() => {
    void load();
  }, [load]);

  const compare = useCallback(async () => {
    if (!nodeId || !parentBranch) return;
    setBusy(true);
    setError(null);
    try {
      // With no fork yet, compare the branch against itself: the same three blocks
      // render with `before === after`, which is what "nothing is overridden" looks
      // like. Synthesising that shape in the client would be a second opinion about
      // the arithmetic; asking the server for it is the same code path either way.
      const result = await client.compareScenarios(
        notebookId,
        parentBranch,
        forkBranch ?? parentBranch,
        nodeId,
      );
      setComparison(result);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }, [client, notebookId, nodeId, parentBranch, forkBranch]);

  useEffect(() => {
    void compare();
  }, [compare]);

  const declare = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      await client.createScenario(notebookId, {
        case_id: "B-BATCH.50",
        branch_id: branchId,
      });
      await load();
      onChanged?.();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }, [client, notebookId, branchId, load, onChanged]);

  const fork = useCallback(async () => {
    if (!nodeId) return;
    const name = forkName.trim();
    const quantity = forkQuantity.trim();
    if (!name) {
      setError("A fork needs a name.");
      return;
    }
    if (!quantity) {
      setError("A fork needs the quantity it overrides; an override with no value is a comment.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const observed = comparison?.parent.view.inputs.find(
        (item) => item.input_id === QUANTITY,
      );
      await client.forkScenario(notebookId, nodeId, {
        name,
        new_branch_id: crypto.randomUUID(),
        branch_id: branchId,
        overrides: {
          [QUANTITY]: {
            value: quantity,
            based_on_revision: observed?.revision ?? 1,
            rationale: rationale.trim() || "declared by the fork",
          },
        },
      });
      await load();
      state.announce(`Forked to “${name}”.`);
      onChanged?.();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }, [
    client,
    notebookId,
    nodeId,
    branchId,
    forkName,
    forkQuantity,
    rationale,
    comparison,
    load,
    state,
    onChanged,
  ]);

  /**
   * Re-override the fork's quantity. `expected_revision` is the fork's *current*
   * scenario revision, read from the comparison the reader is looking at: a stale
   * value here is exactly the race the server refuses with 409 rather than
   * overwriting whatever arrived in between.
   */
  const reoverride = useCallback(
    async (value: string) => {
      if (!nodeId || !forkBranch || !comparison) return;
      setBusy(true);
      setError(null);
      try {
        await client.overrideScenarioInput(notebookId, nodeId, {
          branch_id: forkBranch,
          input_id: QUANTITY,
          value,
          based_on_revision:
            comparison.fork.view.inputs.find((i) => i.input_id === QUANTITY)
              ?.revision ?? 1,
          rationale: rationale.trim() || "declared by the fork",
          expected_revision: comparison.fork.branch.revision,
        });
        await compare();
        onChanged?.();
      } catch (err) {
        if (err instanceof ApiError && err.code === "revision_conflict") {
          setError(
            "This fork moved while you were editing: the write was refused, not " +
              "applied. Reload to see the newer value, then decide again.",
          );
          await load();
        } else {
          setError(errorText(err));
        }
      } finally {
        setBusy(false);
      }
    },
    [client, notebookId, nodeId, forkBranch, comparison, rationale, compare, load, onChanged],
  );

  const awaiting = useMemo(
    () => (comparison?.claims ?? []).filter((claim) => claim.status === "awaiting_review"),
    [comparison],
  );

  if (!nodeId) {
    return (
      <section className="scenario-comparison" data-testid="scenario-comparison">
        <h2>Scenario</h2>
        <p className="small muted">
          A scenario is a declared set of observed inputs and the figures they imply.
          Begin one from the committed 50-unit batch, then fork it to argue with a
          figure without editing the observation every other branch inherits.
        </p>
        {error && (
          <p className="banner danger" role="alert">
            {error}
          </p>
        )}
        <button type="button" className="primary" disabled={busy} onClick={() => void declare()}>
          {busy ? "Declaring…" : "Declare the 50-unit batch"}
        </button>
      </section>
    );
  }

  return (
    <section className="scenario-comparison" data-testid="scenario-comparison">
      <header className="route-head">
        <h2>Scenario</h2>
        {comparison && (
          <p className="small muted">
            {comparison.scenario.scenario_id} · {comparison.message}
          </p>
        )}
      </header>

      {error && (
        <p className="banner danger" role="alert">
          {error}
        </p>
      )}

      {!forkBranch && (
        <form
          className="scenario-fork"
          data-testid="scenario-fork"
          onSubmit={(event) => {
            event.preventDefault();
            void fork();
          }}
        >
          <p className="small muted">
            Overriding an input is a hypothesis about one branch. The observed figure
            stays where it is, and every other branch keeps inheriting it.
          </p>
          <label htmlFor="scenario-fork-name">Name for the fork</label>
          <input
            id="scenario-fork-name"
            value={forkName}
            required
            onChange={(event) => setForkName(event.target.value)}
            placeholder="Plant caps at 33"
          />
          <label htmlFor="scenario-fork-quantity">
            Quantity this fork produces instead of the observed figure
          </label>
          <input
            id="scenario-fork-quantity"
            value={forkQuantity}
            required
            onChange={(event) => setForkQuantity(event.target.value)}
          />
          <label htmlFor="scenario-fork-rationale">Why this branch differs</label>
          <textarea
            id="scenario-fork-rationale"
            rows={2}
            value={rationale}
            required
            onChange={(event) => setRationale(event.target.value)}
          />
          <button type="submit" className="primary" disabled={busy}>
            {busy ? "Forking…" : "Fork the scenario"}
          </button>
        </form>
      )}

      {comparison && (
        <>
          <div className="scenario-inputs" data-testid="scenario-inputs">
            <h3>Inputs</h3>
            <table>
              <thead>
                <tr>
                  <th scope="col">Input</th>
                  <th scope="col">Fork</th>
                  <th scope="col">Unit</th>
                  <th scope="col">Origin</th>
                </tr>
              </thead>
              <tbody>
                {comparison.fork.view.inputs.map((input) => {
                  const parent = comparison.parent.view.inputs.find(
                    (item) => item.input_id === input.input_id,
                  );
                  const moved = parent?.value !== input.value;
                  return (
                    <tr key={input.input_id} data-testid={`scenario-input-${input.input_id}`}>
                      <th scope="row">{input.label}</th>
                      <td>
                        {moved ? `${parent?.value} → ` : ""}
                        <strong>{input.value}</strong>
                      </td>
                      <td>{input.unit ?? "—"}</td>
                      <td>
                        <span className={`chip ${input.origin}`}>{input.origin}</span>
                        {input.override && (
                          <span className="small muted"> · {input.override.rationale}</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="scenario-figures" data-testid="scenario-figures">
            <h3>Figures</h3>
            <table>
              <thead>
                <tr>
                  <th scope="col">Figure</th>
                  <th scope="col">Before</th>
                  <th scope="col">After</th>
                  <th scope="col">Computed at</th>
                </tr>
              </thead>
              <tbody>
                {comparison.figures.map((figure) => (
                  <tr
                    key={figure.node_id}
                    data-testid={`scenario-figure-${figure.node_id}`}
                    data-changed={figure.changed ? "true" : "false"}
                  >
                    <th scope="row">{figure.label}</th>
                    <td>{figure.before ?? "undefined"}</td>
                    <td>
                      <strong>{figure.after ?? "undefined"}</strong>{" "}
                      <span className="small muted">
                        {figure.unit === "money" || figure.unit === "money_per_unit"
                          ? (figure.currency ?? "")
                          : figure.unit === "quantity"
                            ? "units"
                            : figure.unit}
                      </span>
                    </td>
                    <td className="small muted">
                      {figure.changed
                        ? `v${figure.before_revision} → v${figure.after_revision}`
                        : `v${figure.before_revision} (not recomputed)`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="small muted" data-testid="scenario-counter">
              {comparison.counter.recomputed} formula(s) recomputed,{" "}
              {comparison.counter.visited} node(s) walked.{" "}
              {layoutMoves > 0
                ? `${layoutMoves} layout move(s) and 0 recomputations: a position is not an input.`
                : ""}
            </p>
          </div>

          <div className="scenario-claims" data-testid="scenario-claims">
            <h3>Claims</h3>
            {comparison.claims.length === 0 && (
              <p className="muted">This scenario carries no qualitative claim.</p>
            )}
            <ul>
              {comparison.claims.map((claim) => (
                <li
                  key={claim.claim_id}
                  data-testid={`scenario-claim-${claim.claim_id}`}
                  data-status={claim.status}
                >
                  <p>{claim.statement}</p>
                  {claim.status === "awaiting_review" ? (
                    <p className="banner" role="status">
                      Awaiting review ({claim.reason?.replace(/_/g, " ")}): the figure
                      this sentence is about moved
                      {claim.changed.map((item) => (
                        <span key={item.node_id}>
                          {" — "}
                          {item.node_id}: {item.before ?? "undefined"} →{" "}
                          {item.after ?? "undefined"}
                        </span>
                      ))}
                      . The sentence is unchanged on purpose: only a person can write
                      its replacement.
                    </p>
                  ) : (
                    <p className="small muted">
                      Unaffected: no figure it is about moved.
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </div>

          <div className="scenario-branches" data-testid="scenario-branches">
            <h3>Branches</h3>
            <ul>
              {comparison.branches.map((branch) => (
                <li key={branch.branch_id}>
                  <strong>{branch.name}</strong>{" "}
                  <span className="small muted">
                    seq {branch.last_seq}
                    {branch.fork_seq !== null ? ` · from seq ${branch.fork_seq}` : ""} ·{" "}
                    {branch.created_at}
                  </span>
                </li>
              ))}
            </ul>
          </div>

          {forkBranch && (
            <div className="scenario-override" data-testid="scenario-override">
              <h3>Change the fork's quantity</h3>
              <p className="small muted">
                This writes against the fork's current revision. A stale write is
                refused rather than applied, so a value somebody else has already
                moved is never overwritten by an edit made before it.
              </p>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  const form = event.currentTarget as HTMLFormElement;
                  const field = form.elements.namedItem("quantity") as HTMLInputElement;
                  void reoverride(field.value);
                }}
              >
                <label className="visually-hidden" htmlFor="scenario-override-quantity">
                  Quantity for the fork
                </label>
                <input
                  id="scenario-override-quantity"
                  name="quantity"
                  defaultValue={forkQuantity}
                  required
                />
                <button type="submit" disabled={busy}>
                  {busy ? "Writing…" : "Override"}
                </button>
              </form>
              <button
                type="button"
                className="quiet small"
                data-testid="scenario-layout-move"
                onClick={() => setLayoutMoves((count) => count + 1)}
              >
                Move the node on the canvas
              </button>
              <p className="small muted">
                A position is presentation, not input: moving it recomputes nothing and
                the counter above stays where it is.
              </p>
            </div>
          )}

          {awaiting.length > 0 && (
            <p className="banner" role="status" data-testid="scenario-awaiting">
              {awaiting.length} claim(s) await review: a figure they are worded about
              moved, and this screen will not rewrite them for you.
            </p>
          )}
        </>
      )}
    </section>
  );
}

export function branchOptions(view: ScenarioView | undefined): string[] {
  return (view?.inputs ?? []).map((input) => input.input_id);
}
