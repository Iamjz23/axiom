"""HTTP surface for the AI-1 skill registry and the three new skills.

The five original actions keep their routes in `actions.py`. This module adds:

* `GET /api/skills` - every inspectable contract plus the registry digest;
* `GET /api/skills/{skill_id}` - one contract, or 404;
* `POST /api/stress`, `POST /api/audit`, `POST /api/teach-defend` - the
  skills D-57 found absent.

Every response from a skill route carries its contract, its reason and its
measures, exactly like the five original actions.

IT MUST BE MOUNTED IN `api/axiom/main.py` (not edited by this worker):

    from .skills_api import router as skills_router
    app.include_router(skills_router)

The router uses `prefix="/api"` like `proof_routes` and `drawer`, so the line
above is all that is required. A test mounts it onto a fresh app from
`create_app`, so the route is exercised now; production must add the line.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Request

from . import skills
from .actions import AuditIn, StressIn, TeachIn, run_skill
from .errors import ApiProblem

router = APIRouter(prefix="/api")


@router.get("/skills")
def list_skills() -> dict[str, Any]:
    """Every contract, with the digest that identifies this registry version."""
    return {
        "registry_version": skills.REGISTRY_VERSION,
        "registry_digest": skills.registry_digest(),
        "skills": skills.all_contracts(),
    }


@router.get("/skills/{skill_id}")
def one_skill(skill_id: str) -> dict[str, Any]:
    if skill_id not in skills.BY_ID:
        raise ApiProblem(404, "skill_not_found", f"No skill named {skill_id!r} is registered.")
    return {"registry_version": skills.REGISTRY_VERSION, "contract": skills.contract_for(skill_id)}


@router.post("/stress")
def stress(body: StressIn, request: Request) -> dict[str, Any]:
    return run_skill("stress", body, request)


@router.post("/audit")
def audit(body: AuditIn, request: Request) -> dict[str, Any]:
    return run_skill("audit", body, request)


@router.post("/teach-defend")
def teach_defend(body: TeachIn, request: Request) -> dict[str, Any]:
    return run_skill("teach-defend", body, request)
