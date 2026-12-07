import type { BoardEdge, BoardNode } from "./types";

/**
 * Handbook 939: an assist-with-review preset for unstructured intake. It
 * copies the branch and inserts a machine extraction step with a retry cost and
 * a human review step in the shared operator pool, keeping the accountable
 * release. It never changes the parent branch.
 */
export type PresetGraph = {
  nodes: BoardNode[];
  edges: BoardEdge[];
  nextNodeNumber: number;
};

export function assistWithReview(
  nodes: BoardNode[],
  edges: BoardEdge[],
  nextNodeNumber: number,
): PresetGraph {
  const demand = nodes.find((node) => node.data.family === "demand");
  const economics = nodes.find((node) => node.data.family === "economics");
  const operatorPool = nodes.find((node) => node.data.family === "constraint");
  const taken = new Set(nodes.map((node) => node.id));
  let number = nextNodeNumber;
  const nextId = (prefix: string) => {
    while (taken.has(`${prefix}-${number}`)) number += 1;
    const id = `${prefix}-${number}`;
    taken.add(id);
    number += 1;
    return id;
  };

  const machinePoolId = nextId("machine-pool");
  const machineId = nextId("step");
  const reviewId = nextId("step");
  const operatorResource = operatorPool?.data.resourceId ?? operatorPool?.id ?? "operator";

  const machinePool: BoardNode = {
    id: machinePoolId,
    type: "card",
    position: { x: 760, y: 560 },
    data: {
      family: "constraint",
      title: "Machine minutes",
      resourceId: "machine",
      resourceLabel: "machine minutes this week",
      availableSeconds: 3_600,
      detail: "One extraction machine, 60 spare minutes.",
    },
  };
  const machine: BoardNode = {
    id: machineId,
    type: "card",
    position: { x: 200, y: 150 },
    data: {
      family: "process",
      title: "Machine extraction",
      actor: "Machine",
      tag: "Physical Cap",
      artifactIn: demand?.data.title ?? "Request",
      artifactOut: "Extracted fields",
      owner: "Machine operator",
      resourceId: "machine",
      batchSize: 1,
      activeSeconds: 30,
      setupSeconds: 0,
      reworkBps: 2_500,
      rateCentsPerHour: 0,
      unitCents: 25,
      repeatCents: 25,
      setupCents: 0,
      gates: [],
      failure: "A bad extraction reaches the buyer when no one checks it.",
    },
  };
  const review: BoardNode = {
    id: reviewId,
    type: "card",
    position: { x: 450, y: 150 },
    data: {
      family: "process",
      title: "Human review",
      actor: "Reviewer",
      tag: "Human Liability",
      artifactIn: "Extracted fields",
      artifactOut: "Accepted packet",
      owner: "Reviewer",
      resourceId: operatorResource,
      batchSize: 1,
      activeSeconds: 60,
      setupSeconds: 0,
      reworkBps: 2_500,
      rateCentsPerHour: 4_500,
      unitCents: 0,
      repeatCents: 0,
      setupCents: 0,
      gates: [{ id: "authorized_reviewer", state: "pass" }],
      failure: "An unauthorized reviewer releases work before sign-off.",
    },
  };

  const nextNodes = [...nodes.map((node) => ({ ...node, data: { ...node.data } })), machinePool, machine, review];
  const nextEdges: BoardEdge[] = [
    ...edges,
    {
      id: `pool-${machineId}`,
      source: machinePoolId,
      target: machineId,
      sourceHandle: "resource_out",
      targetHandle: "resource_in",
      relation: "uses_resource",
    },
  ];
  if (operatorPool) {
    nextEdges.push({
      id: `pool-${reviewId}`,
      source: operatorPool.id,
      target: reviewId,
      sourceHandle: "resource_out",
      targetHandle: "resource_in",
      relation: "uses_resource",
    });
  }

  // Rebuild the one serial route after inserting the machine and review steps.
  // Keep every existing process in flow order: a route with more than one step
  // must not lose its later steps when the preset is applied.
  const flowNext = new Map(
    edges
      .filter((edge) => edge.relation === "flows_to")
      .map((edge) => [edge.source, edge.target]),
  );
  const orderedProcesses: BoardNode[] = [];
  const visited = new Set<string>();
  let cursor = demand ? flowNext.get(demand.id) : undefined;
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    const node = nodes.find((candidate) => candidate.id === cursor);
    if (node?.data.family === "process") orderedProcesses.push(node);
    cursor = flowNext.get(cursor);
  }
  for (const process of nodes.filter((node) => node.data.family === "process")) {
    if (!orderedProcesses.some((node) => node.id === process.id)) {
      orderedProcesses.push(process);
    }
  }

  const kept = nextEdges.filter((edge) => edge.relation !== "flows_to");
  const sequence = [demand, machine, review, ...orderedProcesses, economics].filter(
    (node): node is BoardNode => Boolean(node),
  );
  for (let index = 0; index + 1 < sequence.length; index += 1) {
    kept.push({
      id: `flow-assist-${index}`,
      source: sequence[index].id,
      target: sequence[index + 1].id,
      sourceHandle: "volume_out",
      targetHandle: "volume_in",
      relation: "flows_to",
    });
  }
  return { nodes: nextNodes, edges: kept, nextNodeNumber: number };
}
