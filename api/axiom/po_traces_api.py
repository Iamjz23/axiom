"""A separate local-only PO-line review; never infer an invoice or AP outcome."""
from fastapi import APIRouter, Request
from pydantic import Field

from .errors import ApiProblem
from .imports import po_traces as po
from .local_checks import DIGEST, Selection, local_check, read_snapshot
from .schemas import StrictModel

router = APIRouter(prefix="/api")


class TraceCheck(StrictModel):
    base_rev: int = Field(ge=0)
    current: Selection
    confirmed_line: bool
    confirmed_authorized: bool
    expected_receipt: str | None = Field(default=None, pattern=DIGEST)


def _profile(header, mapping):
    if (tuple(header) != po.COLUMNS or mapping.case_key != "purchase_line"
            or mapping.activity != "activity" or mapping.timestamp != "at"
            or mapping.time_format != po.CLOCK or mapping.delimiter != ","
            or any((mapping.role, mapping.parent_key, mapping.quantity, mapping.unit_price,
                    mapping.item_key, mapping.grain, mapping.object_keys, mapping.time_zone))):
        raise ApiProblem(422, "po_mapping_required", "Use the purchase-line recipe, without amounts or actors.")


@router.post("/branches/{branch_id}/po-traces")
def check_traces(branch_id: str, payload: TraceCheck, request: Request) -> dict:
    if not payload.confirmed_line or not payload.confirmed_authorized:
        raise ApiProblem(422, "po_consent", "Confirm the purchase-line grain and local review permission.")
    with local_check(request, branch_id, payload, po.VERSION) as (tx, bp, withdrawn, receipt):
        parsed, source, scope = read_snapshot(tx, bp, payload.current, withdrawn, _profile)
        try:
            summary = po.summarize(parsed, source["source_text"])
        except ValueError:
            raise ApiProblem(422, "po_unverified", "Cannot reconcile all twelve purchase lines. Use the original extract or the labeled synthetic file.") from None
        return {**summary, "receipt": receipt, "version": po.VERSION, "local_only": True,
                "scope": scope, "source_version": source["version"]}
