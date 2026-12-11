"""Import depth routes (W7a): second-export changes, parsed rows, object grain.

These routes live in their own module so the import depth work does not touch
the shared route table. They delegate to the same import functions the existing
preview and commit routes use, so there is still ONE parse and ONE receipt per
file.

Register in the application factory with:

    from .import_depth_api import router as import_depth_router
    app.include_router(import_depth_router)
"""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Request
from pydantic import Field

from .errors import ApiProblem
from .imports import batches, diff
from .imports.mapping import Mapping
from .schemas import StrictModel

router = APIRouter(prefix="/api")


def _db(request: Request):
    return request.app.state.database


class ImportMappingIn(StrictModel):
    """The mapping the import screens send, plus the DATA-3 object grain."""

    case_key: str = Field(min_length=1, max_length=80)
    currency: str = Field(min_length=3, max_length=3)
    quantity: str | None = Field(default=None, max_length=80)
    unit_price: str | None = Field(default=None, max_length=80)
    activity: str | None = Field(default=None, max_length=80)
    timestamp: str | None = Field(default=None, max_length=80)
    parent_key: str | None = Field(default=None, max_length=80)
    role: str | None = Field(default=None, max_length=80)
    time_format: str | None = Field(default=None, max_length=40)
    time_zone: str | None = Field(default=None, max_length=60)
    locale: str = Field(default="en-CA", max_length=20)
    delimiter: str = Field(default=",", max_length=1)
    column_scopes: dict[str, Literal["private", "shareable"]] = Field(default_factory=dict)
    # DATA-1/DATA-3: the stable item a cancellation reverses, the object columns
    # one row names (column -> object type), and the shared-event grain column.
    item_key: str | None = Field(default=None, max_length=80)
    object_keys: dict[str, str] = Field(default_factory=dict)
    grain: str | None = Field(default=None, max_length=80)


def _mapping(payload: ImportMappingIn) -> Mapping:
    data = payload.model_dump()
    object_keys = data.pop("object_keys") or {}
    too_long = [kind for kind in object_keys.values() if not kind or len(kind) > 40]
    if too_long:
        raise ApiProblem(
            422,
            "invalid_mapping",
            "Every object column needs an object type of 1 to 40 characters.",
        )
    return Mapping(**data, object_keys=tuple(sorted(object_keys.items())))


class ImportPreviewIn(StrictModel):
    text: str = Field(min_length=1, max_length=5_000_000)
    mapping: ImportMappingIn


class ImportCommitIn(ImportPreviewIn):
    preview_fingerprint: str = Field(min_length=64, max_length=64)


class ImportChangesIn(StrictModel):
    """A second export to compare; the mapping may be omitted to reuse the stored one."""

    text: str = Field(min_length=1, max_length=5_000_000)
    mapping: ImportMappingIn | None = None


@router.post("/blueprints/{blueprint_id}/imports/preview-changes")
def preview_changes(blueprint_id: str, payload: ImportChangesIn, request: Request) -> dict:
    """Preview additions, corrections and exclusions in a second export. Writes nothing."""
    return diff.second_export_changes(
        _db(request),
        blueprint_id,
        payload.text,
        _mapping(payload.mapping) if payload.mapping is not None else None,
    )


@router.get("/blueprints/{blueprint_id}/imports/{import_id}/rows")
def read_import_rows(
    blueprint_id: str,
    import_id: str,
    request: Request,
    case_key: str | None = None,
    limit: int = 200,
    offset: int = 0,
) -> dict:
    """The parsed rows behind one receipt, with per-use dispositions and the trace link."""
    if limit < 1 or limit > 1000:
        raise ApiProblem(422, "invalid_limit", "Ask for between 1 and 1,000 rows.")
    if offset < 0:
        raise ApiProblem(422, "invalid_offset", "The offset cannot be negative.")
    return batches.import_rows(
        _db(request),
        blueprint_id,
        import_id,
        case_key=case_key,
        limit=limit,
        offset=offset,
    )


@router.post("/blueprints/{blueprint_id}/imports/object-preview")
def preview_object_import(blueprint_id: str, payload: ImportPreviewIn, request: Request) -> dict:
    """Preview an import whose rows name several business objects and a shared grain."""
    return batches.preview_import(
        _db(request), blueprint_id, payload.text, _mapping(payload.mapping)
    )


@router.post("/blueprints/{blueprint_id}/imports/object-commit", status_code=201)
def commit_object_import(blueprint_id: str, payload: ImportCommitIn, request: Request) -> dict:
    """Commit an object-grain import; one event can name every object the row names."""
    return batches.commit_import(
        _db(request),
        blueprint_id,
        payload.text,
        _mapping(payload.mapping),
        payload.preview_fingerprint,
    )


__all__ = ["router"]
