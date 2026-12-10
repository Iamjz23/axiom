"""Pydantic boundary types.

Every request model is `extra="forbid"` and strict: a field added by a model or a
caller that the server did not define is a 422, never silently stored. Graph
variants are discriminated on `family`; the numeric fields stay nullable so an
unknown input can be saved and still block only the conclusion that depends on it.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

Family = Literal["demand", "process", "constraint", "economics", "evidence", "action"]
GateState = Literal["pass", "fail", "unknown"]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class Gate(StrictModel):
    id: str = Field(min_length=1, max_length=64)
    state: GateState
    reviewer: str | None = Field(default=None, max_length=120)
    condition: str | None = Field(default=None, max_length=300)
    measured: str | None = Field(default=None, max_length=300)
    # The source this gate rests on, as a structured link. It must be a source of the notebook
    # that owns the board (checked when the board is saved). Boards written before this field
    # carried the link as `source <id> · <title>` text in `measured`; that is still read.
    sourceId: str | None = Field(default=None, min_length=1, max_length=64)


class HealthOut(StrictModel):
    ok: bool
    version: str
    schema_version: int
    engine_version: str
    mode: Literal["fixture", "live"]
