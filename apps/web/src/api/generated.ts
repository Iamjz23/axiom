// GENERATED FILE — do not edit by hand.
// Source: packages/contracts/openapi.json (AXIOM notebook and run API 0.1.0)
// Regenerate: python packages/contracts/generate.py

export type Citation = {
  source_version_id: string;
  passage_id: string;
  stance: "supports" | "contradicts" | "context";
};

export type NodePatch = {
  title?: string;
  body?: string;
  epistemic_status?: "verified_observation" | "sourced_report" | "inference" | "assumption" | "hypothesis" | "unknown";
  citations?: Array<Citation>;
};

export type CreateNode = {
  kind: "create_node";
  node_id: string;
  node_type: "note" | "entity" | "concept" | "process" | "resource" | "economic" | "constraint" | "evidence" | "claim" | "assumption" | "question" | "weakness" | "opportunity" | "argument" | "experiment" | "simulation";
  title: string;
  body?: string;
  epistemic_status: "verified_observation" | "sourced_report" | "inference" | "assumption" | "hypothesis" | "unknown";
  citations?: Array<Citation>;
};

export type EditNode = {
  kind: "edit_node";
  node_id: string;
  expected_revision: number;
  patch: NodePatch;
};

export type ConnectNodes = {
  kind: "connect_nodes";
  edge_id: string;
  from_node_id: string;
  to_node_id: string;
  relation: "contains" | "depends_on" | "causes" | "constrains" | "pays" | "supplies" | "supports" | "contradicts" | "alternative_to" | "derived_from" | "calculates";
  epistemic_status: "verified_observation" | "sourced_report" | "inference" | "assumption" | "hypothesis" | "unknown";
  citations?: Array<Citation>;
};

export type ProposeRevision = {
  kind: "propose_revision";
  proposal_id: string;
  node_id: string;
  expected_revision: number;
  patch: NodePatch;
  rationale: string;
};

export type AcceptProposal = {
  kind: "accept_proposal";
  proposal_id: string;
  expected_revision: number;
};

export type RejectProposal = {
  kind: "reject_proposal";
  proposal_id: string;
  expected_revision: number;
};

export type ForkBranch = {
  kind: "fork_branch";
  new_branch_id: string;
  name: string;
  base_seq: number;
};

export type SetLayout = {
  kind: "set_layout";
  node_id: string;
  view_id: string;
  device_id: string;
  expected_revision: number;
  x: number;
  y: number;
  pinned: boolean;
};

export type UndoCommand = {
  kind: "undo_command";
  target_command_id: string;
};

export type RemoveEdge = {
  kind: "remove_edge";
  edge_id: string;
  expected_revision: number;
};

export type MoveOutline = {
  kind: "move_outline";
  node_id: string;
  expected_revision: number;
  parent_id: string | null;
  before_node_id: string | null;
};

export type CommandOperation = CreateNode | EditNode | ConnectNodes | ProposeRevision | AcceptProposal | RejectProposal | ForkBranch | SetLayout | UndoCommand | RemoveEdge | MoveOutline;

export type Command = {
  schema_version: 1;
  command_id: string;
  branch_id: string;
  operations: Array<CreateNode | EditNode | ConnectNodes | ProposeRevision | AcceptProposal | RejectProposal | ForkBranch | SetLayout | UndoCommand | RemoveEdge | MoveOutline>;
};

export type CommandReceipt = {
  schema_version: 1;
  notebook_id: string;
  branch_id: string;
  command_id: string;
  seq: number;
};

export type NotebookCreate = {
  schema_version: 1;
  notebook_id: string;
  title: string;
};

export type NotebookReceipt = {
  schema_version: 1;
  notebook_id: string;
  branch_id: string;
  seq: number;
};

export type Node = {
  node_id: string;
  revision: number;
  node_type: "note" | "entity" | "concept" | "process" | "resource" | "economic" | "constraint" | "evidence" | "claim" | "assumption" | "question" | "weakness" | "opportunity" | "argument" | "experiment" | "simulation";
  title: string;
  body: string;
  epistemic_status: "verified_observation" | "sourced_report" | "inference" | "assumption" | "hypothesis" | "unknown";
  citations: Array<Citation>;
  actor_kind: "owner" | "worker" | "system";
  actor_id: string;
  recorded_at: string;
  parent_id?: string | null;
  outline_order?: number;
};

export type Edge = {
  edge_id: string;
  revision: number;
  from_node_id: string;
  to_node_id: string;
  relation: "contains" | "depends_on" | "causes" | "constrains" | "pays" | "supplies" | "supports" | "contradicts" | "alternative_to" | "derived_from" | "calculates";
  epistemic_status: "verified_observation" | "sourced_report" | "inference" | "assumption" | "hypothesis" | "unknown";
  citations: Array<Citation>;
  actor_kind: "owner" | "worker" | "system";
  actor_id: string;
  recorded_at: string;
};

export type Proposal = {
  proposal_id: string;
  revision: number;
  node_id: string;
  target_revision: number;
  patch: NodePatch;
  rationale: string;
  status: "open" | "accepted" | "rejected";
  actor_kind: "owner" | "worker" | "system";
  actor_id: string;
  recorded_at: string;
};

export type BranchInfo = {
  branch_id: string;
  name: string;
  parent_branch_id: string | null;
  base_seq: number | null;
};

export type Layout = {
  view_id: string;
  device_id: string;
  node_id: string;
  revision: number;
  x: number;
  y: number;
  pinned: boolean;
};

export type Budget = {
  max_elapsed_seconds: number;
  max_provider_calls: number;
  max_cost_microusd: number;
};

export type RunCreate = {
  schema_version: 1;
  run_id: string;
  branch_id: string;
  objective: string;
  selected_node_ids: Array<string>;
  budget: Budget;
};

export type RunCancel = {
  schema_version: 1;
  command_id: string;
};

export type Run = {
  run_id: string;
  branch_id: string;
  revision: number;
  state: "queued" | "running" | "paused" | "completed" | "cancelled" | "failed";
  input_seq: number;
  objective: string;
  selected_node_ids: Array<string>;
  budget: Budget;
  stop_reason: string | null;
  updated_at: string;
  resumed_from_run_id?: string | null;
};

export type RunReceipt = {
  schema_version: 1;
  notebook_id: string;
  run: Run;
  seq: number;
};

export type BranchState = {
  branch: BranchInfo;
  nodes: Array<Node>;
  edges: Array<Edge>;
  proposals: Array<Proposal>;
  layouts: Array<Layout>;
};

export type Snapshot = {
  schema_version: 1;
  notebook_id: string;
  title: string;
  seq: number;
  branches: Array<BranchState>;
  runs: Array<Run>;
};

export type Error = {
  code: "invalid_request" | "unauthenticated" | "forbidden" | "not_found" | "revision_conflict" | "idempotency_mismatch" | "undo_conflict" | "history_unavailable" | "cursor_expired" | "invalid_operation" | "budget_limit" | "rate_limited" | "unavailable" | "archive_incompatible";
  message: string;
  target_id?: string;
  current_revision?: number;
  current_seq?: number;
  field_errors?: Array<{
  path: string;
  message: string;
}>;
  recovery_action?: string;
};

export type NodeUpsert = {
  kind: "node_upsert";
  value: Node;
};

export type EdgeUpsert = {
  kind: "edge_upsert";
  value: Edge;
};

export type ProposalUpsert = {
  kind: "proposal_upsert";
  value: Proposal;
};

export type LayoutUpsert = {
  kind: "layout_upsert";
  value: Layout;
};

export type RunUpsert = {
  kind: "run_upsert";
  value: Run;
};

export type RemoveObject = {
  kind: "remove_object";
  object_type: "node" | "edge" | "proposal";
  object_id: string;
  revision: number;
};

export type RemoveLayout = {
  kind: "remove_layout";
  node_id: string;
  view_id: string;
  device_id: string;
  revision: number;
};

export type RefreshSnapshot = {
  kind: "refresh_snapshot";
  reason: "notebook_created" | "branch_forked";
};

export type Event = {
  schema_version: 1;
  notebook_id: string;
  branch_id: string;
  seq: number;
  event_kind: "notebook_created" | "command_committed" | "run_updated";
  command_id: string | null;
  run_id: string | null;
  actor_kind: "owner" | "worker" | "system";
  actor_id: string;
  recorded_at: string;
  changes: Array<NodeUpsert | EdgeUpsert | ProposalUpsert | LayoutUpsert | RunUpsert | RemoveObject | RemoveLayout | RefreshSnapshot>;
};

export type EventChange = NodeUpsert | EdgeUpsert | ProposalUpsert | LayoutUpsert | RunUpsert | RemoveObject | RemoveLayout | RefreshSnapshot;

export type NotebookList = {
  items: Array<{
  notebook_id: string;
  title: string;
  updated_at: string;
}>;
  next_cursor: string | null;
};

export type RunResume = {
  schema_version: 1;
  new_run_id: string;
  budget: Budget;
};

export type ArchiveCounts = {
  branches: number;
  object_versions: number;
  object_placements: number;
  object_heads: number;
  layouts: number;
  sources: number;
  source_versions: number;
  passages: number;
  claim_evidence?: number;
  commands?: number;
  runs?: number;
  run_steps?: number;
  usage_ledger?: number;
  proposals_meta?: number;
  source_aliases?: number;
  notebook_events?: number;
};

export type NotebookArchive = {
  format: "axiom.notebook.archive";
  archive_version: number;
  min_reader_version: number;
  created_at: string;
  producer: {
  app: string;
  version: string;
};
  counts: ArchiveCounts;
  excluded: Record<string, unknown>;
  withheld: {
  source_versions: number;
  passages: number;
};
  notebook: Record<string, unknown>;
  content_sha256: string;
};

export type ImportReport = {
  schema_version: 1;
  notebook_id: string;
  imported: boolean;
  already_present: boolean;
  archive: {
  format: string;
  archive_version: number;
  created_at?: string;
  content_sha256: string;
  producer?: {
  app?: string;
  version?: string;
};
};
  counts: Record<string, unknown>;
  skipped: Record<string, unknown>;
  withheld?: Record<string, unknown>;
  warnings: Array<{
  code: string;
  message: string;
}>;
};

export const OPERATION_KINDS = [
  "create_node", "edit_node", "connect_nodes", "propose_revision",
  "accept_proposal", "reject_proposal", "fork_branch", "set_layout",
  "undo_command", "remove_edge", "move_outline",
] as const;

export type ErrorCode = Error["code"];
export type SnapshotSeq = Snapshot["seq"];
