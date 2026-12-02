"""Command vocabulary and semantic validation.

These models mirror `packages/contracts/openapi.json`. Unknown operation kinds
fail at parse time; every structural and semantic invariant the plan names is
checked here, before any row is written.
"""

from __future__ import annotations

import hashlib
import json
import re
from typing import Annotated, Any, Literal, Union

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter

from .errors import invalid_operation, invalid_request

NODE_TYPES = (
    "note", "entity", "concept", "process", "resource", "economic", "constraint",
    "evidence", "claim", "assumption", "question", "weakness", "opportunity",
    "argument", "experiment", "simulation",
)
EPISTEMIC = (
    "verified_observation", "sourced_report", "inference", "assumption",
    "hypothesis", "unknown",
)
RELATIONS = (
    "contains", "depends_on", "causes", "constrains", "pays", "supplies",
    "supports", "contradicts", "alternative_to", "derived_from", "calculates",
)
ACTOR_KINDS = ("owner", "worker", "system")

MAX_SEQ = 9_007_199_254_740_991
UUID_RE = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class Citation(Strict):
    source_version_id: str
    passage_id: str
    stance: Literal["supports", "contradicts", "context"]

    def key(self) -> tuple[str, str, str]:
        return (self.source_version_id, self.passage_id, self.stance)


class NodePatch(Strict):
    title: str | None = Field(default=None, min_length=1, max_length=240)
    body: str | None = Field(default=None, max_length=24000)
    epistemic_status: Literal[EPISTEMIC] | None = None  # type: ignore[valid-type]
    citations: list[Citation] | None = Field(default=None, max_length=64)

    def is_empty(self) -> bool:
        return not self.model_fields_set


class CreateNode(Strict):
    kind: Literal["create_node"]
    node_id: str
    node_type: Literal[NODE_TYPES]  # type: ignore[valid-type]
    title: str = Field(min_length=1, max_length=240)
    body: str = Field(default="", max_length=24000)
    epistemic_status: Literal[EPISTEMIC] = "unknown"  # type: ignore[valid-type]
    citations: list[Citation] = Field(default_factory=list, max_length=64)


class EditNode(Strict):
    kind: Literal["edit_node"]
    node_id: str
    expected_revision: int = Field(ge=1, le=MAX_SEQ)
    patch: NodePatch


class ConnectNodes(Strict):
    kind: Literal["connect_nodes"]
    edge_id: str
    from_node_id: str
    to_node_id: str
    relation: Literal[RELATIONS]  # type: ignore[valid-type]
    epistemic_status: Literal[EPISTEMIC] = "unknown"  # type: ignore[valid-type]
    citations: list[Citation] = Field(default_factory=list, max_length=64)


class ProposeRevision(Strict):
    kind: Literal["propose_revision"]
    proposal_id: str
    node_id: str
    expected_revision: int = Field(ge=1, le=MAX_SEQ)
    patch: NodePatch
    rationale: str = Field(min_length=1, max_length=4000)


class AcceptProposal(Strict):
    kind: Literal["accept_proposal"]
    proposal_id: str
    expected_revision: int = Field(ge=1, le=MAX_SEQ)


class RejectProposal(Strict):
    kind: Literal["reject_proposal"]
    proposal_id: str
    expected_revision: int = Field(ge=1, le=MAX_SEQ)


class ForkBranch(Strict):
    kind: Literal["fork_branch"]
    new_branch_id: str
    name: str = Field(min_length=1, max_length=160)
    base_seq: int = Field(ge=0, le=MAX_SEQ)


class SetLayout(Strict):
    kind: Literal["set_layout"]
    node_id: str
    view_id: str
    device_id: str
    expected_revision: int = Field(ge=0, le=MAX_SEQ)
    x: float
    y: float
    pinned: bool


class UndoCommand(Strict):
    kind: Literal["undo_command"]
    target_command_id: str


class RemoveEdge(Strict):
    kind: Literal["remove_edge"]
    edge_id: str
    expected_revision: int = Field(ge=1, le=MAX_SEQ)


class MoveOutline(Strict):
    kind: Literal["move_outline"]
    node_id: str
    expected_revision: int = Field(ge=1, le=MAX_SEQ)
    parent_id: str | None = None
    before_node_id: str | None = None


Operation = Annotated[
    Union[
        CreateNode, EditNode, ConnectNodes, ProposeRevision, AcceptProposal,
        RejectProposal, ForkBranch, SetLayout, UndoCommand, RemoveEdge, MoveOutline,
    ],
    Field(discriminator="kind"),
]

_OPERATION_ADAPTER: TypeAdapter[Any] = TypeAdapter(Operation)


class CommandEnvelope(Strict):
    schema_version: Literal[1]
    command_id: str
    branch_id: str
    operations: list[Any] = Field(min_length=1, max_length=64)


def parse_operation(raw: dict[str, Any]) -> Any:
    try:
        parsed = _OPERATION_ADAPTER.validate_python(raw)
    except Exception as exc:  # pydantic ValidationError
        detail = str(exc).splitlines()[0]
        raise invalid_operation(f"Unsupported or malformed operation: {detail}",
                                current_revision=None) from exc
    for field_name in ("node_id", "edge_id", "proposal_id", "new_branch_id",
                       "view_id", "device_id", "from_node_id", "to_node_id",
                       "parent_id", "before_node_id", "target_command_id"):
        value = getattr(parsed, field_name, None)
        if value is not None and not UUID_RE.match(str(value)):
            raise invalid_operation(f"{field_name} must be a UUID")
    if isinstance(parsed, ConnectNodes) and parsed.from_node_id == parsed.to_node_id:
        raise invalid_operation("an edge cannot connect a node to itself")
    if isinstance(parsed, NodePatch):
        raise invalid_operation("a patch is not an operation")
    if isinstance(parsed, (EditNode, ProposeRevision)) and parsed.patch.is_empty():
        raise invalid_operation("patch must change at least one field")
    if isinstance(parsed, CreateNode) and parsed.node_type == "note" and not parsed.title.strip():
        raise invalid_operation("a note requires a title")
    return parsed


def parse_envelope(payload: dict[str, Any]) -> CommandEnvelope:
    if not isinstance(payload, dict):
        raise invalid_request("body must be a JSON object")
    try:
        envelope = CommandEnvelope.model_validate(payload)
    except Exception as exc:
        raise invalid_operation(f"Malformed command envelope: {str(exc).splitlines()[0]}") from exc
    if not UUID_RE.match(envelope.command_id) or not UUID_RE.match(envelope.branch_id):
        raise invalid_request("command_id and branch_id must be UUIDs")
    return CommandEnvelope(
        schema_version=1,
        command_id=envelope.command_id.lower(),
        branch_id=envelope.branch_id.lower(),
        operations=[parse_operation(op) for op in envelope.operations],
    )


def canonical_payload_hash(envelope: CommandEnvelope) -> str:
    """Hash of the authenticated submission body, order preserving."""
    body = {
        "schema_version": 1,
        "command_id": envelope.command_id,
        "branch_id": envelope.branch_id,
        "operations": [op.model_dump(mode="json") for op in envelope.operations],
    }
    blob = json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


def operation_kinds(envelope: CommandEnvelope) -> list[str]:
    return [op.kind for op in envelope.operations]
