import type { BoardEdge } from "../domain/types";
import type { RoutePlan } from "../domain/routeEdit";

export type InsertKind = "process" | "split";

/**
 * W5a: the wire's insertion menu. The person picks what should sit on the wire,
 * reads the before/after rewire, and only then commits it; split is disabled
 * when the compiler or the one-split grammar cannot take it.
 */
export function InsertMenu({
  edge,
  kind,
  plan,
  error,
  splitReason,
  onChoose,
  onApply,
  onCancel,
}: {
  edge: BoardEdge;
  kind: InsertKind | null;
  plan: RoutePlan | null;
  error: string | null;
  splitReason: string | null;
  onChoose: (kind: InsertKind) => void;
  onApply: () => void;
  onCancel: () => void;
}) {
  return (
    <div
      className="insert-menu"
      id="insert-menu"
      role="dialog"
      aria-label="Insert on this wire"
      aria-modal="false"
    >
      <header className="insert-menu__head">
        <h3>Insert on this volume wire</h3>
        <span className="small muted">The wire is replaced in one undoable edit.</span>
      </header>
      <div className="insert-menu__choices" role="group" aria-label="What to insert">
        <button
          id="insert-process"
          type="button"
          className="button button--quiet"
          aria-pressed={kind === "process"}
          onClick={() => onChoose("process")}
        >
          Process step
        </button>
        <button
          id="insert-split"
          type="button"
          className="button button--quiet"
          aria-pressed={kind === "split"}
          disabled={splitReason !== null}
          title={splitReason ?? "Insert a split between this wire's cards"}
          onClick={() => onChoose("split")}
        >
          Split
        </button>
      </div>
      {splitReason ? (
        <p id="insert-split-reason" className="small muted">
          Split unavailable: {splitReason}
        </p>
      ) : null}
      <div id="insert-preview" className="insert-menu__preview" aria-live="polite">
        {error ? (
          <p id="insert-error" role="alert">
            {error}
          </p>
        ) : plan ? (
          <>
            <div>
              <h4>Before</h4>
              <ul>
                {plan.preview.before.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>
            <div>
              <h4>After</h4>
              <ul>
                {plan.preview.after.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>
          </>
        ) : (
          <p className="small muted">
            Choose a process step or a split to read the rewire before committing.
          </p>
        )}
      </div>
      <footer className="insert-menu__actions">
        <button
          id="insert-apply"
          type="button"
          className="button"
          disabled={plan === null}
          onClick={onApply}
        >
          Insert
        </button>
        <button
          id="insert-cancel"
          type="button"
          className="button button--quiet"
          onClick={onCancel}
        >
          Cancel
        </button>
        <span className="small muted" data-edge={edge.id}>
          Wire {edge.id}
        </span>
      </footer>
    </div>
  );
}
