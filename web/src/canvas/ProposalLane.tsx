import { Handle, MarkerType, Position, type NodeProps } from "@xyflow/react";
import type { BoardNode, BoardEdge } from "../domain/types";
import type { ProposalLane, Choice } from "../panels/Synthesis";

type Proposal = {
  index: number; choice: Choice; lane: ProposalLane; verification?: string;
};
const WORK = { width: 272, height: 132 };
const VERIFY = { width: 202, height: 102 };
const labels = { standardize: "Standardize", prefill: "Prefill + check", assist: "Assist + verify" };
const count = (n: number | null) => n ?? "Unknown";

/** Alternative cards are read-only projections with their own presentation
 * IDs. The store's cards, ports, topology and positions are never patched. */
export function ProposalNode({ data }: NodeProps) {
  const { choice, lane, index, verification } = data.projection as Proposal;
  const { input, model } = choice;
  const picked = lane.index === index;
  const total = model ? model.input.active_seconds + model.reviewSeconds : null;
  return (
    <>
      <Handle type="target" position={Position.Left} id="volume_in" isConnectable={false} />
      <Handle type="target" position={Position.Bottom} id="resource_in" isConnectable={false} />
      <Handle type="source" position={Position.Right} id="volume_out" isConnectable={false} />
      {verification && model ? (
        <article data-ghost-verification="" className="ghost-review" aria-label="Added verification step">
          <small>Added step</small><b>{verification}</b><span>{model.reviewSeconds} s · included in total</span>
        </article>
      ) : (
        <button type="button" className="ghost-option nodrag nopan" data-ghost-kind={input.kind}
          aria-pressed={picked} disabled={lane.locked} title={model?.detail || choice.issue}
          onClick={(event) => { event.stopPropagation(); lane.choose(index); }}
          onKeyDown={(event) => {
            if (event.key !== "Escape") event.stopPropagation();
            if (["ArrowDown", "ArrowUp"].includes(event.key)) {
              event.preventDefault();
              const next = (index + (event.key === "ArrowDown" ? 1 : -1) + lane.choices.length) % lane.choices.length;
              lane.choose(next);
              document.querySelectorAll<HTMLButtonElement>("[data-ghost-kind]")[next]?.focus({ preventScroll: true });
            }
          }}>
          <small>Option {index + 1}{picked && " · Selected"}</small>
          <b>{labels[input.kind]}</b>
          {model ? <>
            <span>Total / case<strong>{lane.seconds} → {total} s</strong></span>
            <span>Served<strong>{count(model.before.served)} → {count(model.after.served)}</strong></span>
          </> : <span>Check assumptions</span>}
        </button>
      )}
    </>
  );
}

function virtualNode(id: string, position: { x: number; y: number }, projection: Proposal) {
  const size = projection.verification ? VERIFY : WORK;
  return {
    id, type: "proposal", className: "node-proposal", position, ...size, measured: size,
    selected: false, draggable: false, selectable: false, connectable: false, focusable: false,
    data: { projection },
  } as unknown as BoardNode;
}

export function proposalGraph(nodes: BoardNode[], edges: BoardEdge[], lane: ProposalLane) {
  const target = nodes.find((node) => node.id === lane.targetId);
  if (!target) return null;
  const { x, y } = target.position;
  const selected = lane.choices[lane.index].model;
  let prefix = "studio-proposal-";
  while (nodes.some((n) => n.id.startsWith(prefix)) || edges.some((e) => e.id.startsWith(prefix))) prefix += "x";
  const choices = lane.choices.map((choice, index) => virtualNode(prefix + index, {
    x: x + 314, y: y + 100 - (lane.choices.length * 148 - 16) / 2 + index * 148,
  }, { lane, choice, index }));
  const current = choices[lane.index];
  const mapped = new Map([[target.id, current.id]]);
  const added: BoardNode[] = [];
  for (const id of selected?.addedNodeIds ?? []) {
    const step = selected?.preview.nodes.find((n) => n.id === id);
    if (!step) continue;
    const virtual = virtualNode(prefix + "verify-" + added.length, {
      x: x + 650 + added.length * 252, y: current.position.y + 16,
    }, { lane, choice: lane.choices[lane.index], index: lane.index, verification: step.data.title || "Verification" });
    added.push(virtual);
    mapped.set(id, virtual.id);
  }
  // Make a presentation-only lane immediately right of the selected card.
  // Shift complete columns, not just the selected step's direct successors.
  const gap = 342 + added.length * 252;
  const originals = nodes.map((node) => {
    const right = node.position.x > x;
    return {
      ...node, position: right ? { ...node.position, x: node.position.x + gap } : node.position,
      className: node.id === target.id ? "node-replaced" : "node-neighbor",
    };
  });
  const projected: BoardEdge[] = [];
  for (const edge of selected?.preview.edges ?? []) {
    if (!mapped.has(edge.source) && !mapped.has(edge.target)) continue;
    if (edge.relation !== "flows_to" && edge.relation !== "uses_resource") continue;
    const source = mapped.get(edge.source) ?? edge.source;
    const destination = mapped.get(edge.target) ?? edge.target;
    const original = edges.find((item) => item.id === edge.id);
    const isPrivate = original?.className?.includes("edge-private");
    const color = isPrivate ? "#e7bf57" : "#9ebfff";
    projected.push({
      ...edge, id: prefix + "wire-" + projected.length, source, target: destination,
      selectable: false, focusable: false, deletable: false, type: "insertable",
      className: "edge-proposal" + (isPrivate ? " edge-private" : ""),
      ariaLabel: edge.relation === "uses_resource" ? "Proposed resource use" : "Proposed flow",
      style: { stroke: color, strokeWidth: 2.3, strokeDasharray: isPrivate ? "2 6" : "6 5" },
      data: { curved: true, private: isPrivate },
      markerEnd: { type: MarkerType.ArrowClosed, color, width: 9, height: 9 },
    });
  }
  const flow=(edge:BoardEdge)=>edge.relation==="flows_to";
  const upstream=edges.find(e=>e.target===target.id && flow(e))?.source;
  const downstream=edges.find(e=>e.source===target.id && flow(e))?.target;
  return {
    nodes: [...originals, ...choices, ...added],
    edges: [...edges.map((edge) => ({ ...edge,
      className: (edge.className ?? "") + (edge.source === target.id || edge.target === target.id ? " edge-replaced" : " edge-neighbor"),
    })), ...projected],
    focus: [...new Set([upstream,target.id,...choices.map(n=>n.id),...added.map(n=>n.id),downstream].filter((id):id is string=>!!id))],
  };
}
