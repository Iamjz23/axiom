"""W9-R5: a four-place currency (CLF) commits, reads back and reconciles."""

from __future__ import annotations

from axiom.imports import batches
from test_import_round5 import make_db as make_import_db
from test_w9_r3 import TEXT, mapping


def test_r5_1_a_clf_import_previews_commits_and_reads_back_at_exponent_four(tmp_path):
    database, blueprint_id = make_import_db(tmp_path)
    preview = batches.preview_import(database, blueprint_id, TEXT, mapping("CLF"))
    assert preview["cohort"]["price_exponent"] == 4
    receipt = batches.commit_import(database, blueprint_id, TEXT, mapping("CLF"), preview["preview_fingerprint"])
    with database.write() as connection:
        stored = connection.execute("SELECT price_exponent FROM imports WHERE id=?", (receipt["id"],)).fetchone()
    assert stored["price_exponent"] == 4
    rows = batches.import_rows(database, blueprint_id, receipt["id"])
    assert rows["cohort"]["price_exponent"] == 4
    assert rows["cohort"]["value_minor"] == 10000000 and rows["reconciliation"]["ok"] is True
