"""Export and import routes: one archive out, one archive in.

The export is served from a repeatable-read transaction, the same mechanism the
snapshot route uses, so every row in the archive names one consistent state. The
import is one transaction: a refusal anywhere leaves the deployment untouched,
which is why an incompatible or tampered archive cannot leave a half notebook
behind.

Both routes are documented in the shared contract (`openapi.json`) and the
generated client is regenerated from it; adding them without doing that is what
this repo calls drift.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Response
from fastapi.responses import JSONResponse

from ..export.notebook_export import archive_bytes, archive_filename, export_notebook
from ..export.notebook_import import import_archive
from ..storage.access import require_notebook
from .auth import Context, MutationPrincipal, PrincipalDep
from .routes_notebooks import _notebook_uuid

router = APIRouter(prefix="/v1/notebooks")


@router.get("/{notebook_id}/export")
def export_notebook_route(notebook_id: str, principal: PrincipalDep, ctx: Context):
    """Download one notebook whole, as a versioned archive.

    `Content-Disposition` carries the filename so a browser saves the archive
    rather than rendering it, and the archive's own hash is echoed in a header so
    a caller can verify the download without parsing it.
    """
    nid = _notebook_uuid(notebook_id)
    with ctx.db.snapshot() as conn:
        require_notebook(conn, nid, principal)
        archive = export_notebook(conn, nid)
    return Response(
        content=archive_bytes(archive),
        media_type="application/json",
        headers={
            "Content-Disposition": 'attachment; filename="{}"'.format(
                archive_filename(archive["notebook"]["notebook"]["title"], nid)),
            # The hash of the archive's contents: a client that re-hashes the body
            # can tell a truncated download from a complete one.
            "X-Axiom-Content-Sha256": archive["content_sha256"],
            "X-Axiom-Archive-Version": str(archive["archive_version"]),
            "Cache-Control": "no-store",
        },
    )


@router.post("/import", status_code=201)
def import_notebook_route(payload: dict[str, Any], principal: MutationPrincipal,
                          ctx: Context):
    """Restore an archive. 201 on a real import, 200 when it was already here.

    A second import of the same archive is a no-op that reports what it skipped,
    200 rather than 201, so a caller can distinguish "restored" from "already
    present" without reading the body's counts.
    """
    with ctx.db.transaction() as conn:
        report = import_archive(conn, payload, owner_id=principal.user_id)
    return JSONResponse(report, status_code=201 if report["imported"] else 200)
