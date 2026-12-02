"""Run admission, cancellation and continuation."""

from __future__ import annotations

from typing import Any
from uuid import UUID, uuid4

from fastapi import APIRouter

from ..config import Settings
from ..domain.errors import invalid_request, not_found
from ..orchestration import runs as R
from ..storage.access import require_notebook
from .auth import Context, MutationPrincipal
from .routes_notebooks import _notebook_uuid

router = APIRouter(prefix="/v1/notebooks/{notebook_id}/runs")


def _uuid(raw: Any) -> UUID:
    if raw is None:
        raise invalid_request("a required id is missing")
    try:
        return UUID(str(raw))
    except ValueError as exc:
        raise not_found() from exc


def _provider_for(settings: Settings) -> tuple[str, str | None]:
    if settings.provider_mode == "hosted" and settings.hosted_api_key:
        return "hosted", settings.hosted_model
    return "replay", None


@router.post("", status_code=202)
def create_run(notebook_id: str, payload: dict[str, Any],
               principal: MutationPrincipal, ctx: Context):
    nid = _notebook_uuid(notebook_id)
    if payload.get("schema_version") != 1:
        raise invalid_request("schema_version must be 1")
    run_id = _uuid(payload.get("run_id"))
    branch_id = _uuid(payload.get("branch_id"))
    objective = str(payload.get("objective") or "").strip()
    if not objective:
        action = str(payload.get("action") or "explain")
        objective = f"{action.replace('_', ' ')} the selected scope"
    selected = payload.get("selected_node_ids") or []
    if not isinstance(selected, list) or not all(isinstance(x, str) for x in selected):
        raise invalid_request("selected_node_ids must be a list of ids")
    budget = R.RunLimits.parse(payload.get("budget") or {
        "max_elapsed_seconds": ctx.settings.max_run_elapsed_seconds,
        "max_provider_calls": ctx.settings.max_run_provider_calls,
        "max_cost_microusd": ctx.settings.max_run_cost_microusd,
    })
    provider, model = _provider_for(ctx.settings)
    with ctx.db.transaction() as conn:
        require_notebook(conn, nid, principal, minimum="editor")
        row = R.admit_run(
            conn, notebook_id=nid, branch_id=branch_id, owner_id=principal.user_id,
            run_id=run_id, objective=objective, selected_node_ids=selected,
            budget=budget, scope_kind=str(payload.get("scope_kind") or "node"),
            action=str(payload.get("action") or "explain"),
            user_text=payload.get("user_text"), provider=provider, model=model,
            policy_calls=ctx.settings.max_run_provider_calls,
            policy_cost=ctx.settings.max_run_cost_microusd,
            policy_seconds=ctx.settings.max_run_elapsed_seconds,
        )
        head = conn.execute("SELECT head_seq FROM notebooks WHERE notebook_id = %s",
                            (nid,)).fetchone()["head_seq"]
    return {
        "schema_version": 1,
        "notebook_id": str(nid),
        "run": R.run_json(row),
        "seq": int(head),
    }


@router.post("/{run_id}/cancel")
def cancel(notebook_id: str, run_id: str, payload: dict[str, Any],
           principal: MutationPrincipal, ctx: Context):
    nid, rid = _notebook_uuid(notebook_id), _uuid(run_id)
    command_id = _uuid(payload.get("command_id"))
    with ctx.db.transaction() as conn:
        require_notebook(conn, nid, principal, minimum="editor")
        row = R.cancel_run(conn, notebook_id=nid, run_id=rid,
                           owner_id=principal.user_id, command_id=command_id)
        head = conn.execute("SELECT head_seq FROM notebooks WHERE notebook_id = %s",
                            (nid,)).fetchone()["head_seq"]
    return {"schema_version": 1, "notebook_id": str(nid), "run": R.run_json(row),
            "seq": int(head)}


@router.post("/{run_id}/resume")
def resume(notebook_id: str, run_id: str, payload: dict[str, Any],
           principal: MutationPrincipal, ctx: Context):
    nid, rid = _notebook_uuid(notebook_id), _uuid(run_id)
    new_run_id = _uuid(payload.get("new_run_id"))
    budget = R.RunLimits.parse(payload.get("budget") or {
        "max_elapsed_seconds": ctx.settings.max_run_elapsed_seconds,
        "max_provider_calls": ctx.settings.max_run_provider_calls,
        "max_cost_microusd": ctx.settings.max_run_cost_microusd,
    })
    with ctx.db.transaction() as conn:
        require_notebook(conn, nid, principal, minimum="editor")
        row = R.resume_run(
            conn, notebook_id=nid, parent_run_id=rid, owner_id=principal.user_id,
            new_run_id=new_run_id, budget=budget,
            policy_calls=ctx.settings.max_run_provider_calls,
            policy_cost=ctx.settings.max_run_cost_microusd,
            policy_seconds=ctx.settings.max_run_elapsed_seconds,
        )
        head = conn.execute("SELECT head_seq FROM notebooks WHERE notebook_id = %s",
                            (nid,)).fetchone()["head_seq"]
    return {"schema_version": 1, "notebook_id": str(nid), "run": R.run_json(row),
            "seq": int(head)}
