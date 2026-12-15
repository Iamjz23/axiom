"""Transactional, scope-bound acknowledgement of one accepted branch save."""

from __future__ import annotations

import re
from dataclasses import dataclass

from .errors import ApiProblem
from .graph import GraphIn
from .replay import digest

VERSION = "branch-save/1"


def _conflict() -> ApiProblem:
    # Never disclose which other branch or which permission changed.
    return ApiProblem(409, "save_command_conflict", "This save cannot be acknowledged. Refresh and check the draft.")


def _policy(tx, project: str, branch: str) -> tuple[str, int]:
    from .envelope import _Pinned, read_envelope

    # Use the same transaction as the CAS, not a later/reopened connection.
    # Reinstate must not resurrect an old acknowledgement (the ABA case).
    stamp = read_envelope(_Pinned(tx), project, "print", branch, local_only=True)["policy_revision"]
    last = tx.execute("SELECT max(rowid) FROM withdrawals WHERE blueprint_id=?", (project,)).fetchone()[0]
    return stamp, last or 0


@dataclass(frozen=True)
class SaveCommand:
    key: str
    project: str
    branch: str
    expected: int
    request_digest: str
    policy: tuple[str, int]
    accepted: int | None

    @classmethod
    def bind(cls, tx, key: str, project: str, branch: str, expected: int, graph: GraphIn) -> SaveCommand:
        if not isinstance(key, str) or not re.fullmatch(r"[0-9a-f]{32}", key):
            raise ApiProblem(422, "invalid_save_command", "Check the save command.")
        prior = tx.execute("SELECT * FROM branch_save_commands WHERE command_id=?", (key,)).fetchone()
        if prior is not None and (
            prior["branch_id"] != branch or prior["base_rev"] != expected or prior["policy_version"] != VERSION
        ):
            raise _conflict()
        policy = _policy(tx, project, branch)
        # Bind the typed request *before* confidence normalization. Include
        # explicit nulls, geometry and sequence order, unlike a solver cache.
        checksum = digest([VERSION, project, branch, expected, policy,
                           graph.model_dump(mode="json", exclude_unset=True)])
        if prior is not None and prior["request_digest"] != checksum:
            raise _conflict()
        return cls(key, project, branch, expected, checksum, policy, prior["result_rev"] if prior else None)

    def record(self, tx, rev: int) -> None:
        if self.accepted is not None or rev != self.expected + 1 or self.policy != _policy(tx, self.project, self.branch):
            raise _conflict()
        tx.execute(
            """INSERT INTO branch_save_commands
               (command_id, branch_id, base_rev, result_rev, request_digest, policy_version)
               VALUES (?,?,?,?,?,?)""",
            (self.key, self.branch, self.expected, rev, self.request_digest, VERSION),
        )
