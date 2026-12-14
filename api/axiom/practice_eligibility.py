"""A server-issued rehearsal cannot serve as an outside qualification project."""

from .errors import ApiProblem


def require_non_practice(connection, blueprint_id: str) -> None:
    # Use the persisted project marker, not a caller's synthetic flag, title,
    # branch, rev or a still-current solver. Even a stale exercise stays practice.
    found = connection.execute(
        """SELECT 1 FROM studio_imports
           WHERE blueprint_id=? AND json_extract(metadata_json, '$.practice') IS NOT NULL""",
        (blueprint_id,),
    ).fetchone()
    if found is not None:
        raise ApiProblem(
            422, "practice_not_eligible",
            "This project is a synthetic rehearsal. Record external work in a separate notebook.",
        )
