/**
 * The outline: the canonical reading order and the only place containment moves.
 *
 * Keyboard model follows the W3C tree view pattern — arrows move focus or expand
 * a branch, Space toggles, Enter opens details — and focus is deliberately
 * separate from selection (a focus ring and a labelled selected state mean
 * different things).
 */
import { useEffect, useRef } from "react";
import type { Node } from "../api/generated";
import { childrenOf, type BranchModel } from "../sync/model";

type Props = {
  branch: BranchModel;
  selectedId: string | null;
  expanded: Set<string>;
  onSelect: (nodeId: string) => void;
  onToggle: (nodeId: string) => void;
  onMove: (nodeId: string, parentId: string | null, beforeNodeId: string | null) => void;
  onReorderHint: (message: string) => void;
};

const STATUS_LABEL: Record<string, string> = {
  verified_observation: "verified observation",
  sourced_report: "sourced report",
  inference: "inference",
  assumption: "assumption",
  hypothesis: "hypothesis",
  unknown: "unknown",
};

export function Outline({
  branch, selectedId, expanded, onSelect, onToggle, onMove, onReorderHint,
}: Props) {
  const listRef = useRef<HTMLUListElement>(null);

  // Roving focus: exactly one row is tabbable at all times, so Tab reaches the
  // tree even when nothing is selected (a dismissed inspector must not leave the
  // outline unreachable by keyboard).
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const target = selectedId
      ? list.querySelector<HTMLElement>(`[data-node-id="${selectedId}"]`)
      : null;
    if (target) {
      target.tabIndex = 0;
      return;
    }
    // Nothing selected: the first visible row carries the tab stop.
    const first = list.querySelector<HTMLElement>('[role="treeitem"]');
    if (first) first.tabIndex = 0;
  }, [selectedId, branch]);

  function visibleRows(): HTMLElement[] {
    if (!listRef.current) return [];
    return Array.from(listRef.current.querySelectorAll<HTMLElement>('[role="treeitem"]'));
  }

  function focusRow(nodeId: string) {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-node-id="${nodeId}"]`);
    if (!el) return;
    for (const row of visibleRows()) row.tabIndex = -1;
    el.tabIndex = 0;
    el.focus();
  }

  /**
   * When selection is cleared by closing the inspector, the row that was selected
   * must take focus back — otherwise a keyboard user is dropped at the top of the
   * document. The outline owns this because it owns the rows and the roving tab
   * stop, so nothing has to race a re-render from outside.
   */
  const lastSelected = useRef<string | null>(null);
  useEffect(() => {
    if (selectedId) {
      lastSelected.current = selectedId;
      return;
    }
    const previous = lastSelected.current;
    if (!previous) return;
    lastSelected.current = null;
    // The inspector unmounts in this same commit and can claim the caret back
    // after a first successful focus. Assert the row across a few frames and
    // stop as soon as focus is actually there, which is the state we want.
    let frames = 0;
    const attempt = () => {
      const el = listRef.current?.querySelector<HTMLElement>(`[data-node-id="${previous}"]`);
      if (el && document.activeElement !== el) {
        for (const row of visibleRows()) row.tabIndex = -1;
        el.tabIndex = 0;
        el.focus();
      }
      frames += 1;
      if (frames < 20 && document.activeElement !== el) requestAnimationFrame(attempt);
    };
    requestAnimationFrame(attempt);
  }, [selectedId]);

  function onKeyDown(event: React.KeyboardEvent<HTMLElement>, node: Node, index: number) {
    const rows = visibleRows();
    const current = rows.indexOf(event.currentTarget);
    const hasChildren = childrenOf(branch, node.node_id).length > 0;
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        if (rows[index + 1]) focusRow(rows[index + 1]!.dataset.nodeId!);
        break;
      case "ArrowUp":
        event.preventDefault();
        if (rows[index - 1]) focusRow(rows[index - 1]!.dataset.nodeId!);
        break;
      case "ArrowRight":
        event.preventDefault();
        if (hasChildren) {
          if (!expanded.has(node.node_id)) onToggle(node.node_id);
          else if (rows[current + 1]) focusRow(rows[current + 1]!.dataset.nodeId!);
        }
        break;
      case "ArrowLeft":
        event.preventDefault();
        if (hasChildren && expanded.has(node.node_id)) onToggle(node.node_id);
        else if (node.parent_id) focusRow(node.parent_id);
        break;
      case " ":
        event.preventDefault();
        if (hasChildren) onToggle(node.node_id);
        else onSelect(node.node_id);
        break;
      case "Enter":
        event.preventDefault();
        onSelect(node.node_id);
        break;
      case "Home":
        event.preventDefault();
        if (rows[0]) focusRow(rows[0].dataset.nodeId!);
        break;
      case "End":
        event.preventDefault();
        if (rows.at(-1)) focusRow(rows.at(-1)!.dataset.nodeId!);
        break;
      case "Escape":
        break;
      default:
        break;
    }
  }

  function rows(parentId: string | null, depth: number, out: { node: Node; index: number }[] = []) {
    for (const node of childrenOf(branch, parentId)) {
      out.push({ node, index: out.length });
      if (expanded.has(node.node_id)) rows(node.node_id, depth + 1, out);
    }
    return out;
  }

  const flat = rows(null, 0);

  return (
    <nav className="outline" aria-label="Notebook outline">
      <div className="outline-head">
        <h2 id="outline-title">Outline</h2>
        <span className="small muted">{Object.keys(branch.nodes).length} objects</span>
      </div>
      <ul role="tree" aria-labelledby="outline-title" ref={listRef} className="outline-tree">
        {flat.map(({ node, index }) => {
          const kids = childrenOf(branch, node.node_id);
          const isOpen = expanded.has(node.node_id);
          const isSelected = selectedId === node.node_id;
          return (
            <li key={node.node_id} role="none" style={{ marginLeft: depthPx(index, flat, branch) }}>
              <div
                role="treeitem"
                aria-level={levelOf(branch, node)}
                aria-selected={isSelected}
                aria-expanded={kids.length ? isOpen : undefined}
                data-node-id={node.node_id}
                tabIndex={isSelected ? 0 : -1}
                className={`outline-row${isSelected ? " selected" : ""}`}
                onClick={() => onSelect(node.node_id)}
                onKeyDown={(event) => onKeyDown(event, node, index)}
                draggable
                onDragStart={(event) => {
                  event.dataTransfer.setData("text/axiom-node", node.node_id);
                }}
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault();
                  const dragged = event.dataTransfer.getData("text/axiom-node");
                  if (!dragged || dragged === node.node_id) return;
                  onMove(dragged, node.parent_id ?? null, node.node_id);
                  onReorderHint("Moved before the target row.");
                }}
              >
                <button
                  type="button"
                  className="twist"
                  tabIndex={-1}
                  aria-hidden={kids.length === 0}
                  disabled={kids.length === 0}
                  onClick={(event) => {
                    event.stopPropagation();
                    onToggle(node.node_id);
                  }}
                >
                  {kids.length === 0 ? "·" : isOpen ? "▾" : "▸"}
                </button>
                <span className="outline-title-text">{node.title}</span>
                <span className={`tag ${node.epistemic_status}`}>
                  {STATUS_LABEL[node.epistemic_status] ?? node.epistemic_status}
                </span>
                <span className="visually-hidden">
                  {kids.length ? `, ${kids.length} children` : ""}
                  {isSelected ? ", selected" : ""}
                </span>
              </div>
              {isSelected && (
                <div className="outline-actions">
                  <button
                    type="button"
                    className="quiet small"
                    onClick={() => onMove(node.node_id, null, null)}
                  >
                    Move to root
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** Depth is computed from the row sequence so an indented row can never lie
 * about its parent (the outline is the authority, not a stored depth int). */
function depthPx(index: number, _flat: { node: Node; index: number }[],
                branch: BranchModel): number {
  const node = _flat[index]!.node;
  let depth = 0;
  let current = node;
  const seen = new Set<string>();
  while (current.parent_id && !seen.has(current.node_id)) {
    seen.add(current.node_id);
    const parent = branch.nodes[current.parent_id];
    if (!parent) break;
    depth += 1;
    current = parent;
  }
  return depth * 14;
}

function levelOf(branch: BranchModel, node: Node): number {
  let depth = 1;
  let current = node;
  const seen = new Set<string>();
  while (current.parent_id && !seen.has(current.node_id)) {
    seen.add(current.node_id);
    const parent = branch.nodes[current.parent_id];
    if (!parent) break;
    depth += 1;
    current = parent;
  }
  return depth;
}
