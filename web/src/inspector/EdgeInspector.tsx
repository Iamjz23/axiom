import type { EdgeDetail } from "../domain/edgeDetail";

/**
 * The inspector for a selected wire (W4a.5). Removing goes through the same
 * `deleteEdge` as the Wires list: one `record()`, so one undo restores it.
 */
export function EdgeInspector({
  detail,
  onRemove,
  onSelectEnd,
  onDeselect,
}: {
  detail: EdgeDetail;
  onRemove: () => void;
  onSelectEnd: (nodeId: string) => void;
  onDeselect: () => void;
}) {
  return (
    <div
      className="edge-inspector"
      id="edge-inspector"
      role="region"
      aria-label="Selected wire"
      tabIndex={-1}
      data-testid="edge-inspector"
      data-edge={detail.id}
      data-relation={detail.relation}
    >
      <h3 id="edge-title">Wire: {detail.relationLabel}</h3>
      <dl>
        <dt>Relation</dt>
        <dd id="edge-relation">
          {detail.relationLabel}
          {detail.arm ? ` (${detail.arm} arm)` : ""}
        </dd>
        <dt>From</dt>
        <dd>
          <button
            id="edge-source"
            type="button"
            className="quiet small"
            onClick={() => onSelectEnd(detail.source.id)}
          >
            {detail.source.title}
          </button>{" "}
          <span className="small muted">{detail.source.family}</span>
        </dd>
        <dt>To</dt>
        <dd>
          <button
            id="edge-target"
            type="button"
            className="quiet small"
            onClick={() => onSelectEnd(detail.target.id)}
          >
            {detail.target.title}
          </button>{" "}
          <span className="small muted">{detail.target.family}</span>
        </dd>
        <dt>Arithmetic</dt>
        <dd id="edge-arithmetic">
          {detail.carriesVolume
            ? "Enters the arithmetic as volume."
            : detail.annotation
              ? "Annotation only — never enters the arithmetic."
              : "Does not enter the arithmetic."}
        </dd>
        <dt>Contract</dt>
        <dd id="edge-contract">{detail.contract}</dd>
        <dt>Evidence</dt>
        <dd id="edge-evidence">
          {detail.evidence.length === 0 ? (
            <span className="muted">No claim is attached to either end.</span>
          ) : (
            <ul className="log-list">
              {detail.evidence.map((item) => (
                <li key={item.id} data-evidence={item.id}>
                  <strong>{item.title}</strong> · {item.review}
                  {item.sourceTitle ? ` · ${item.sourceTitle}` : ""}
                  {item.quote ? <blockquote className="small">{item.quote}</blockquote> : null}
                </li>
              ))}
            </ul>
          )}
        </dd>
      </dl>
      <div className="edge-inspector__actions">
        <button
          id="remove-selected-edge"
          type="button"
          className="button button--quiet"
          aria-label={`Remove wire: ${detail.summary}`}
          onClick={onRemove}
        >
          Remove wire
        </button>
        <button id="edge-deselect" type="button" className="button button--quiet" onClick={onDeselect}>
          Done
        </button>
      </div>
    </div>
  );
}
