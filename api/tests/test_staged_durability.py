"""DATA-2: a staged import is durable across retries, crashes and cancels.

The review found that commit_staged read the staging file before locating a
receipt, so an identical retry after a successful commit (which deletes the
file) failed with 410 instead of returning the recorded receipt.
"""

from __future__ import annotations

import io
from pathlib import Path

import pytest

from axiom import store
from axiom.db import Database
from axiom.errors import ApiProblem
from axiom.graph import GraphIn
from axiom.imports.mapping import Mapping

TEXT = "case,qty,price,activity\nA1,1,10.00,observe\n"
MAPPING = Mapping(
    case_key="case",
    currency="CAD",
    quantity="qty",
    unit_price="price",
    activity="activity",
)


def staged(tmp_path: Path, title: str = "Durable stage") -> tuple[Database, str, str]:
    database = Database(tmp_path / f"{title.replace(' ', '_')}.db")
    database.initialize()
    created = store.create_blueprint(
        database, title=title, mode="business", graph=GraphIn(nodes=[], edges=[])
    )
    blueprint_id = created["blueprint"]["id"]
    row = store.stage_import(database, blueprint_id, source=io.BytesIO(TEXT.encode("utf-8")))
    return database, blueprint_id, row["id"]


def staged_path(database: Database, staging_id: str) -> Path:
    with database.connection() as connection:
        row = connection.execute(
            "SELECT path FROM import_staging WHERE id=?", (staging_id,)
        ).fetchone()
    return Path(row["path"])


def commit(database, blueprint_id, staging_id, fingerprint):
    return store.commit_staged(database, staging_id, MAPPING, fingerprint, blueprint_id)


def test_a_retry_after_the_bytes_are_gone_returns_the_receipt(tmp_path):
    database, blueprint_id, staging_id = staged(tmp_path)
    preview = store.preview_staged(database, staging_id, MAPPING, blueprint_id)
    first = commit(database, blueprint_id, staging_id, preview["preview_fingerprint"])
    assert not staged_path(database, staging_id).exists()
    record = store.get_staged_import(database, staging_id)
    assert record["state"] == "committed"
    assert record["receipt_import_id"] == first["id"]

    # The file is gone; the retry must read the durable link, not the bytes.
    again = commit(database, blueprint_id, staging_id, preview["preview_fingerprint"])
    assert again["id"] == first["id"]
    assert again["replayed"] is True
    with database.connection() as connection:
        assert connection.execute("SELECT COUNT(*) FROM imports").fetchone()[0] == 1


def test_a_crash_between_commit_and_cleanup_is_retried_on_start(tmp_path):
    database, blueprint_id, staging_id = staged(tmp_path)
    preview = store.preview_staged(database, staging_id, MAPPING, blueprint_id)
    commit(database, blueprint_id, staging_id, preview["preview_fingerprint"])
    path = staged_path(database, staging_id)
    # Simulate a crash after the state was written but before the unlink.
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(TEXT, encoding="utf-8")
    assert path.exists()
    assert store.sweep_staging(database) == 1
    assert not path.exists()


def test_a_crash_after_the_claim_resumes_the_same_import(tmp_path):
    database, blueprint_id, staging_id = staged(tmp_path)
    preview = store.preview_staged(database, staging_id, MAPPING, blueprint_id)
    with database.write() as connection:
        connection.execute(
            "UPDATE import_staging SET claim='committing', state='previewed' WHERE id=?",
            (staging_id,),
        )
    receipt = commit(database, blueprint_id, staging_id, preview["preview_fingerprint"])
    assert receipt["status"] == "committed"
    assert store.get_staged_import(database, staging_id)["state"] == "committed"
    assert not staged_path(database, staging_id).exists()


def test_cancel_and_commit_cannot_both_win(tmp_path):
    database, blueprint_id, staging_id = staged(tmp_path)
    store.cancel_staged_import(database, staging_id)
    assert store.get_staged_import(database, staging_id)["state"] == "cancelled"
    with pytest.raises(ApiProblem) as cancelled:
        store.preview_staged(database, staging_id, MAPPING, blueprint_id)
    assert cancelled.value.code == "cancelled"
    with pytest.raises(ApiProblem) as commit_after_cancel:
        commit(database, blueprint_id, staging_id, "0" * 64)
    assert commit_after_cancel.value.code == "cancelled"

    database2, blueprint2, staging2 = staged(tmp_path, title="Committed stage")
    preview = store.preview_staged(database2, staging2, MAPPING, blueprint2)
    commit(database2, blueprint2, staging2, preview["preview_fingerprint"])
    with pytest.raises(ApiProblem) as cancel_after_commit:
        store.cancel_staged_import(database2, staging2)
    assert cancel_after_commit.value.code == "already_committed"

    database3, blueprint3, staging3 = staged(tmp_path, title="Claimed stage")
    store.preview_staged(database3, staging3, MAPPING, blueprint3)
    with database3.write() as connection:
        connection.execute(
            "UPDATE import_staging SET claim='committing' WHERE id=?", (staging3,)
        )
    with pytest.raises(ApiProblem) as busy:
        store.cancel_staged_import(database3, staging3)
    assert busy.value.code == "commit_in_progress"


def test_a_stage_is_owned_by_its_notebook(tmp_path):
    database, blueprint_id, staging_id = staged(tmp_path)
    other = store.create_blueprint(
        database, title="Other", mode="business", graph=GraphIn(nodes=[], edges=[])
    )
    with pytest.raises(ApiProblem) as wrong:
        store.preview_staged(database, staging_id, MAPPING, other["blueprint"]["id"])
    assert wrong.value.status == 404
    with pytest.raises(ApiProblem) as wrong_commit:
        commit(database, other["blueprint"]["id"], staging_id, "0" * 64)
    assert wrong_commit.value.status == 404


def test_a_committed_stage_without_a_link_is_not_replayed(tmp_path):
    database, blueprint_id, staging_id = staged(tmp_path)
    store.preview_staged(database, staging_id, MAPPING, blueprint_id)
    with database.write() as connection:
        connection.execute(
            "UPDATE import_staging SET state='committed', receipt_import_id=NULL WHERE id=?",
            (staging_id,),
        )
    with pytest.raises(ApiProblem) as error:
        commit(database, blueprint_id, staging_id, "0" * 64)
    assert error.value.code == "already_committed"


# --- R1-9: a staged file that is not UTF-8 is a 422, not a 500 ------------------

CP1252 = "case,qty,price,activity\nA1,1,10.00,café review\n".encode("cp1252")


def staged_cp1252(tmp_path: Path):
    database = Database(tmp_path / "cp1252.db")
    database.initialize()
    created = store.create_blueprint(
        database, title="Windows file", mode="business", graph=GraphIn(nodes=[], edges=[])
    )
    blueprint_id = created["blueprint"]["id"]
    row = store.stage_import(database, blueprint_id, source=io.BytesIO(CP1252))
    return database, blueprint_id, row["id"]


def test_a_non_utf8_stage_previews_as_a_named_422(tmp_path):
    database, blueprint_id, staging_id = staged_cp1252(tmp_path)
    with pytest.raises(ApiProblem) as error:
        store.preview_staged(database, staging_id, MAPPING, blueprint_id)
    assert (error.value.status, error.value.code) == (422, "invalid_import")
    assert "UTF-8" in error.value.message and "cp1252" in error.value.message
    # The file is still staged and unclaimed: the person can cancel it or stage again.
    record = store.get_staged_import(database, staging_id)
    assert record["state"] == "staged"


def test_a_non_utf8_commit_is_a_422_and_leaves_no_claim(tmp_path):
    database, blueprint_id, staging_id = staged_cp1252(tmp_path)
    with pytest.raises(ApiProblem) as error:
        commit(database, blueprint_id, staging_id, "0" * 64)
    assert (error.value.status, error.value.code) == (422, "invalid_import")
    with database.connection() as connection:
        row = connection.execute(
            "SELECT claim, state FROM import_staging WHERE id=?", (staging_id,)
        ).fetchone()
    assert row["claim"] is None, "a refused commit must not leave a claimed stage"
    assert row["state"] in ("staged", "previewed")
    # The same answer on a second attempt (not a stuck commit_in_progress).
    with pytest.raises(ApiProblem) as again:
        commit(database, blueprint_id, staging_id, "0" * 64)
    assert again.value.code == "invalid_import"
    # And the stage can still be cancelled.
    assert store.cancel_staged_import(database, staging_id)["state"] == "cancelled"


def test_a_non_utf8_stage_is_a_422_over_http(tmp_path):
    from fastapi.testclient import TestClient

    from axiom.config import Settings
    from axiom.main import create_app

    client = TestClient(create_app(Settings.for_test(tmp_path)))
    created = client.post(
        "/api/blueprints",
        json={"title": "HTTP", "mode": "business", "graph": {"schema_version": 1, "nodes": [], "edges": []}},
    ).json()
    blueprint_id = created["blueprint"]["id"]
    staged_row = client.post(
        f"/api/blueprints/{blueprint_id}/imports/stage", content=CP1252,
        headers={"content-type": "text/csv"},
    )
    assert staged_row.status_code in (200, 201), staged_row.text
    staging_id = staged_row.json()["id"]
    mapping = {
        "case_key": "case", "currency": "CAD", "quantity": "qty",
        "unit_price": "price", "activity": "activity",
    }
    preview = client.post(
        f"/api/blueprints/{blueprint_id}/imports/staged/{staging_id}/preview",
        json={"mapping": mapping},
    )
    assert preview.status_code == 422, preview.text
    assert preview.json()["code"] == "invalid_import"
    commit_response = client.post(
        f"/api/blueprints/{blueprint_id}/imports/staged/{staging_id}/commit",
        json={"mapping": mapping, "preview_fingerprint": "0" * 64},
    )
    assert commit_response.status_code == 422, commit_response.text


# --- R2-5: a crash after the claim must not wedge the stage forever -----------------

LONG_AGO = "2000-01-01T00:00:00Z"


def _claim(database, staging_id, *, digest=None, taken=None):
    with database.write() as connection:
        connection.execute(
            "UPDATE import_staging SET claim='committing', mapping_digest=?, updated_at=COALESCE(?, updated_at) "
            "WHERE id=?",
            (digest, taken, staging_id),
        )


def test_an_expired_claim_no_longer_blocks_cancel_preview_or_another_mapping(tmp_path):
    database, blueprint_id, staging_id = staged(tmp_path, title="Dead claim one")
    store.preview_staged(database, staging_id, MAPPING, blueprint_id)
    _claim(database, staging_id, digest="d" * 64, taken=LONG_AGO)
    # Cancel takes the dead claim over.
    assert store.cancel_staged_import(database, staging_id)["state"] == "cancelled"
    with database.connection() as connection:
        assert (
            connection.execute("SELECT claim FROM import_staging WHERE id=?", (staging_id,)).fetchone()["claim"]
            is None
        )

    # Preview is no longer "being committed".
    database2, blueprint2, staging2 = staged(tmp_path, title="Dead claim two")
    _claim(database2, staging2, digest="d" * 64, taken=LONG_AGO)
    assert store.preview_staged(database2, staging2, MAPPING, blueprint2)["preview_fingerprint"]

    # A commit with a DIFFERENT mapping takes the dead claim over and finishes.
    database3, blueprint3, staging3 = staged(tmp_path, title="Dead claim three")
    preview = store.preview_staged(database3, staging3, MAPPING, blueprint3)
    _claim(database3, staging3, digest="d" * 64, taken=LONG_AGO)
    receipt = commit(database3, blueprint3, staging3, preview["preview_fingerprint"])
    assert receipt["status"] == "committed"
    assert store.get_staged_import(database3, staging3)["state"] == "committed"


def test_previewing_a_stage_with_a_dead_claim_does_not_revive_the_claim(tmp_path):
    """R3-4: the preview moves a staged import to `previewed` and used to stamp
    `updated_at`, which is the claim's own clock, so a dead claim looked fresh again."""
    database, blueprint_id, staging_id = staged(tmp_path, title="Dead claim kept dead")
    _claim(database, staging_id, digest="d" * 64, taken=LONG_AGO)
    with database.connection() as connection:
        assert connection.execute(
            "SELECT state FROM import_staging WHERE id=?", (staging_id,)
        ).fetchone()["state"] == "staged"
    store.preview_staged(database, staging_id, MAPPING, blueprint_id)
    with database.connection() as connection:
        row = connection.execute(
            "SELECT * FROM import_staging WHERE id=?", (staging_id,)
        ).fetchone()
    assert row["state"] == "previewed"
    assert row["updated_at"] == LONG_AGO
    assert store._claim_is_stale(row)  # noqa: SLF001
    # So the next preview, and a cancel, are still not "being committed".
    assert store.preview_staged(database, staging_id, MAPPING, blueprint_id)["preview_fingerprint"]
    assert store.cancel_staged_import(database, staging_id)["state"] == "cancelled"


def test_previewing_an_unclaimed_stage_still_stamps_it(tmp_path):
    database, blueprint_id, staging_id = staged(tmp_path, title="No claim")
    with database.write() as connection:
        connection.execute(
            "UPDATE import_staging SET updated_at=? WHERE id=?", (LONG_AGO, staging_id)
        )
    store.preview_staged(database, staging_id, MAPPING, blueprint_id)
    with database.connection() as connection:
        row = connection.execute(
            "SELECT claim, updated_at FROM import_staging WHERE id=?", (staging_id,)
        ).fetchone()
    assert row["claim"] is None
    assert row["updated_at"] != LONG_AGO


def test_a_fresh_claim_still_blocks_cancel_and_a_different_mapping(tmp_path):
    database, blueprint_id, staging_id = staged(tmp_path, title="Live claim")
    preview = store.preview_staged(database, staging_id, MAPPING, blueprint_id)
    _claim(database, staging_id, digest="d" * 64)
    with pytest.raises(ApiProblem) as busy:
        store.cancel_staged_import(database, staging_id)
    assert busy.value.code == "commit_in_progress"
    with pytest.raises(ApiProblem) as conflict:
        commit(database, blueprint_id, staging_id, preview["preview_fingerprint"])
    assert conflict.value.code == "mapping_conflict"
    with pytest.raises(ApiProblem) as being:
        store.preview_staged(database, staging_id, MAPPING, blueprint_id)
    assert being.value.code == "commit_in_progress"


# --- R2-6: two identical concurrent commits, and who owns the claim ------------------


def test_the_loser_of_two_identical_commits_is_answered_from_the_receipt(tmp_path, monkeypatch):
    from axiom.imports import batches

    database, blueprint_id, staging_id = staged(tmp_path, title="Race")
    preview = store.preview_staged(database, staging_id, MAPPING, blueprint_id)
    digest = store._mapping_digest(MAPPING)  # noqa: SLF001
    # The winner holds the claim and is mid-flight when the loser arrives.
    _claim(database, staging_id, digest=digest)
    real_read = store.read_staged_text
    state = {"won": None}

    def read_after_the_winner_finished(db, identifier):
        monkeypatch.setattr(store, "read_staged_text", real_read)
        state["won"] = batches.commit_import(
            db, blueprint_id, TEXT, MAPPING, preview["preview_fingerprint"], stage_id=identifier
        )
        store._cleanup_stage_file(  # noqa: SLF001
            _stage_row(db, identifier)
        )
        return real_read(db, identifier)  # the bytes are gone and the stage is committed

    monkeypatch.setattr(store, "read_staged_text", read_after_the_winner_finished)
    answer = commit(database, blueprint_id, staging_id, preview["preview_fingerprint"])
    assert answer["id"] == state["won"]["id"]
    assert answer["replayed"] is True
    with database.connection() as connection:
        assert connection.execute("SELECT COUNT(*) FROM imports").fetchone()[0] == 1


def _stage_row(db, identifier):
    with db.connection() as connection:
        return connection.execute("SELECT * FROM import_staging WHERE id=?", (identifier,)).fetchone()


def test_a_commit_that_did_not_take_the_claim_never_releases_it(tmp_path):
    database, blueprint_id, staging_id = staged(tmp_path, title="Not mine")
    store.preview_staged(database, staging_id, MAPPING, blueprint_id)
    digest = store._mapping_digest(MAPPING)  # noqa: SLF001
    _claim(database, staging_id, digest=digest)  # someone else's, fresh, same mapping
    # This caller resumes it, then fails (a stale preview fingerprint is a 409).
    with pytest.raises(ApiProblem) as refused:
        commit(database, blueprint_id, staging_id, "0" * 64)
    assert refused.value.code == "preview_changed"
    assert _stage_row(database, staging_id)["claim"] == "committing"

    # A commit that DID take the claim still releases it when it fails.
    database2, blueprint2, staging2 = staged(tmp_path, title="Mine")
    store.preview_staged(database2, staging2, MAPPING, blueprint2)
    with pytest.raises(ApiProblem):
        commit(database2, blueprint2, staging2, "0" * 64)
    assert _stage_row(database2, staging2)["claim"] is None
