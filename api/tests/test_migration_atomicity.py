"""W1b: each forward migration is atomic with its user_version bump (handbook drill step 2).

Before this, `executescript` committed implicitly, so a statement failing in the middle of a
migration file left the earlier statements applied while `user_version` still named the older
schema; and migrations 014-022 carried no transaction at all.
"""

from __future__ import annotations

import re
import shutil
import sqlite3
from pathlib import Path

import pytest

from axiom import db as dbmod
from axiom.db import MIGRATIONS_DIR, SCHEMA_VERSION, Database, initialize, split_statements

V1 = Path(__file__).parent / "fixtures" / "schema_v1.sql"


def v1_database(path: Path) -> Path:
    connection = sqlite3.connect(path)
    connection.executescript(V1.read_text(encoding="utf-8"))
    connection.close()
    return path


def objects(path: Path) -> dict[tuple[str, str], str | None]:
    connection = sqlite3.connect(path)
    try:
        return {
            (kind, name): sql
            for kind, name, sql in connection.execute(
                "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'"
            )
        }
    finally:
        connection.close()


def user_version(path: Path) -> int:
    connection = sqlite3.connect(path)
    try:
        return connection.execute("PRAGMA user_version").fetchone()[0]
    finally:
        connection.close()


def broken_copy(tmp_path: Path, target: int) -> tuple[Path, Path]:
    """A copy of the migrations whose file for `target` fails right after its first statement."""
    directory = tmp_path / "migrations"
    shutil.copytree(MIGRATIONS_DIR, directory)
    script = next(directory.glob(f"{target:03d}_*.sql"))
    statements = split_statements(script.read_text(encoding="utf-8"))
    assert statements, "the migration must have a statement to apply before the failure"
    injected = statements[:1] + ["INSERT INTO no_such_table_w1b VALUES (1);"] + statements[1:]
    script.write_text("\n".join(injected) + "\n", encoding="utf-8")
    return directory, script


# 019 adds columns, 021 creates a table, 023 creates a table, 024 adds columns, 036 rebuilds two
# tables with foreign keys off.
@pytest.mark.parametrize("target", [19, 21, 23, 24, 36, 37, 38])
def test_a_failing_statement_leaves_the_prior_schema_untouched(tmp_path, target):
    """Expected: initialize raises; user_version stays at target-1; the objects in
    sqlite_master are byte-identical to the moment before the failing migration started
    (no half-added column, no half-created table); a clean re-run reaches SCHEMA_VERSION."""
    directory, script = broken_copy(tmp_path, target)

    # What the database looks like when the failing migration is about to start: the real
    # migrations up to target-1, applied to a second copy of the same v1 file.
    expected_path = v1_database(tmp_path / "expected.db")
    connection = dbmod.connect(expected_path)
    for step in range(2, target):
        dbmod.apply_migration(
            connection, step, dbmod.migration_script(step).read_text(encoding="utf-8")
        )
    connection.close()
    before = objects(expected_path)
    assert user_version(expected_path) == target - 1

    path = v1_database(tmp_path / "victim.db")
    with pytest.raises(sqlite3.OperationalError, match="no_such_table_w1b"):
        initialize(path, directory)
    assert user_version(path) == target - 1
    assert objects(path) == before
    connection = sqlite3.connect(path)
    assert connection.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    connection.close()

    # Repair the file (restore the shipped one) and re-run: it simply succeeds.
    script.write_text((MIGRATIONS_DIR / script.name).read_text(encoding="utf-8"), encoding="utf-8")
    initialize(path, directory)
    assert user_version(path) == SCHEMA_VERSION
    assert dbmod.SCHEMA_VERSION == SCHEMA_VERSION


def test_a_failure_keeps_every_existing_row(tmp_path):
    """Expected: the v1 notebook's blueprint is still readable after a failed upgrade."""
    directory, _ = broken_copy(tmp_path, 19)
    path = v1_database(tmp_path / "rows.db")
    connection = sqlite3.connect(path)
    connection.execute("INSERT INTO blueprints(id,title,mode) VALUES('bp','Keep me','business')")
    connection.commit()
    connection.close()
    with pytest.raises(sqlite3.OperationalError):
        initialize(path, directory)
    connection = sqlite3.connect(path)
    assert connection.execute("SELECT title FROM blueprints WHERE id='bp'").fetchone()[0] == "Keep me"
    connection.close()


def test_every_shipped_migration_is_pure_ddl_owned_by_the_runner():
    """Expected: no shipped migration after the baseline carries its own BEGIN, COMMIT or
    PRAGMA user_version; the runner owns both, so none can bump the version outside the
    transaction."""
    offenders = []
    for script in sorted(MIGRATIONS_DIR.glob("*.sql")):
        if script.name.startswith("000_"):
            continue
        for statement in split_statements(script.read_text(encoding="utf-8")):
            body = "\n".join(
                line for line in statement.splitlines() if not line.strip().startswith("--")
            )
            if re.match(r"\s*(BEGIN|COMMIT|END|ROLLBACK|PRAGMA\s+user_version)\b", body, re.I):
                offenders.append((script.name, body[:40]))
    assert offenders == []


def test_the_runner_refuses_a_script_that_controls_its_own_transaction(tmp_path):
    """Expected: RuntimeError naming the migration; the notebook is unchanged at its version."""
    path = v1_database(tmp_path / "v1.db")
    before = objects(path)
    connection = dbmod.connect(path)
    with pytest.raises(RuntimeError, match="runner owns"):
        dbmod.apply_migration(
            connection, 2, "CREATE TABLE x_w1b (a TEXT) STRICT;\nCOMMIT;\nPRAGMA user_version = 2;"
        )
    connection.close()
    assert user_version(path) == 1
    assert objects(path) == before


def test_the_splitter_keeps_trigger_bodies_whole():
    """Expected: the baseline's CREATE TRIGGER statements (their bodies contain `;`) each stay
    one statement, and every statement is complete."""
    text = (MIGRATIONS_DIR / "000_baseline.sql").read_text(encoding="utf-8")
    statements = split_statements(text)
    triggers = [item for item in statements if re.search(r"CREATE TRIGGER", item, re.I)]
    assert len(triggers) == len(re.findall(r"^CREATE TRIGGER", text, re.M | re.I))
    assert len(triggers) >= 3
    assert all(re.search(r"\bEND\s*;\s*$", item, re.I) for item in triggers)
    assert all(sqlite3.complete_statement(item) for item in statements)


def test_an_unterminated_script_is_refused(tmp_path):
    """Expected: RuntimeError, nothing applied."""
    path = v1_database(tmp_path / "v1.db")
    connection = dbmod.connect(path)
    with pytest.raises(RuntimeError, match="unterminated"):
        dbmod.apply_migration(connection, 2, "CREATE TABLE y_w1b (a TEXT) STRICT")
    connection.close()
    assert user_version(path) == 1


def test_a_migration_another_process_already_went_past_converges(tmp_path):
    """R2-4: process A waited for the write lock while process B migrated to a LATER
    version. Seeing `current > target` is not a corrupt file; the step is applied."""
    path = v1_database(tmp_path / "v1.db")
    initialize(path)
    assert user_version(path) == SCHEMA_VERSION
    before = objects(path)
    connection = dbmod.connect(path)
    try:
        # A script that would fail if it ran proves it did not run.
        dbmod.apply_migration(connection, 2, "INSERT INTO no_such_table_r24 VALUES (1);")
        dbmod.apply_migration(connection, SCHEMA_VERSION, "INSERT INTO no_such_table_r24 VALUES (1);")
        assert not connection.in_transaction
    finally:
        connection.close()
    assert user_version(path) == SCHEMA_VERSION
    assert objects(path) == before
    # A step that is genuinely out of order is still refused.
    connection = dbmod.connect(path)
    try:
        with pytest.raises(RuntimeError, match="expected schema"):
            dbmod.apply_migration(connection, SCHEMA_VERSION + 2, "CREATE TABLE z_r24 (a TEXT) STRICT;")
    finally:
        connection.close()


# ---------------------------------------------------------------- fresh == upgraded


def _body_parts(sql: str) -> list[str]:
    """The comma-separated column and constraint definitions of a CREATE TABLE, order-free.

    ALTER TABLE ADD COLUMN appends a column at the end and keeps comments, so the stored text
    of an upgraded table differs from a fresh one even when the table is the same.
    """
    sql = re.sub(r"--[^\n]*", "", sql)
    head, _, rest = sql.partition("(")
    body, _, tail = rest.rpartition(")")
    parts, depth, current = [], 0, ""
    for char in body:
        if char == "(":
            depth += 1
        elif char == ")":
            depth -= 1
        if char == "," and depth == 0:
            parts.append(current)
            current = ""
        else:
            current += char
    parts.append(current)
    normal = [re.sub(r"\s+", " ", part).strip() for part in parts]
    return sorted(normal + [re.sub(r"\s+", " ", head + tail).strip()])


def structure(path: Path) -> dict:
    result: dict = {}
    for (kind, name), sql in objects(path).items():
        if sql is None:
            continue
        if kind == "table":
            result[(kind, name)] = _body_parts(sql)
        else:
            result[(kind, name)] = re.sub(r"\s+", " ", re.sub(r"--[^\n]*", "", sql)).strip()
    return result


def test_a_fresh_install_and_an_upgrade_from_v1_have_the_same_schema(tmp_path):
    """Expected: identical sqlite_master object sets (tables, indexes, triggers) with the same
    column/constraint definitions, and the same user_version, whether the notebook was created
    from schema.sql or upgraded from the v1 baseline through every migration."""
    fresh = tmp_path / "fresh.db"
    Database(fresh).initialize()
    upgraded = v1_database(tmp_path / "upgraded.db")
    Database(upgraded).initialize()

    assert user_version(fresh) == user_version(upgraded) == SCHEMA_VERSION
    assert set(objects(fresh)) == set(objects(upgraded))
    a, b = structure(fresh), structure(upgraded)
    differing = sorted(key for key in a if a[key] != b[key])
    assert differing == []
    # The comparison must be able to fail: dropping a column from one side is detected.
    broken = sqlite3.connect(upgraded)
    broken.execute("ALTER TABLE protocol_sessions DROP COLUMN rubric_version")
    broken.commit()
    broken.close()
    assert structure(fresh) != structure(upgraded)


# ---------------------------------------------------------------- newer data


def test_a_newer_notebook_refuses_writes_and_is_not_modified(tmp_path):
    """Expected: both initialize and Database.write raise RuntimeError naming the newer build,
    and the bytes on disk are unchanged."""
    path = tmp_path / "future.db"
    database = Database(path)
    database.initialize()
    connection = sqlite3.connect(path)
    connection.execute(f"PRAGMA user_version = {SCHEMA_VERSION + 5}")
    connection.close()
    before = path.read_bytes()
    with pytest.raises(RuntimeError, match="newer build"):
        Database(path).initialize()
    with pytest.raises(RuntimeError, match="newer build"):
        with Database(path).write() as writer:
            writer.execute(
                "INSERT INTO blueprints(id,title,mode) VALUES('bp_future','Nope','business')"
            )
    assert path.read_bytes() == before
