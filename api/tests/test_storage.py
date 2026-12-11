"""Run: python test_storage.py -v. Uses temporary databases and the standard library."""
import hashlib
import json
import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, contextmanager
from pathlib import Path
from threading import Barrier


SCHEMA = Path(__file__).resolve().parents[1] / "axiom" / "schema.sql"
BASELINE = json.dumps({"nodes": [{"id": "press", "minutes": 12}], "edges": []})
ALTERED = json.dumps({"nodes": [{"id": "press", "minutes": 8}], "edges": []})


class Conflict(Exception):
    pass


class BudgetExceeded(Exception):
    pass


def connect(path):
    db = sqlite3.connect(path, isolation_level=None, timeout=5)
    db.execute("PRAGMA foreign_keys = ON")
    return db


@contextmanager
def write_transaction(db):
    db.execute("BEGIN IMMEDIATE")
    try:
        yield
        db.commit()
    except BaseException:
        db.rollback()
        raise


def save_snapshot(db, project, branch, expected_rev, graph_json):
    # One CAS statement. The handler validates graph topology, units and roles first.
    result = db.execute(
        """UPDATE branches SET graph_json=?, rev=rev+1
           WHERE blueprint_id=? AND id=? AND rev=?""",
        (graph_json, project, branch, expected_rev),
    )
    if result.rowcount != 1:
        raise Conflict("Stale revision or unavailable branch")
    return expected_rev + 1


def fork(db, project, parent, expected_rev, child, name, approved_graph=None):
    # approved_graph is the validated, user-approved Re-Wire preview, or None for a clone.
    # The SELECT and INSERT share a single SQLite statement and write transaction.
    result = db.execute(
        """INSERT INTO branches(id,blueprint_id,name,parent_id,parent_rev,rev,graph_json)
           SELECT ?,blueprint_id,?,id,rev,0,COALESCE(?,graph_json) FROM branches
           WHERE blueprint_id=? AND id=? AND rev=?""",
        (child, name, approved_graph, project, parent, expected_rev),
    )
    if result.rowcount != 1:
        raise Conflict("Parent changed or is unavailable")


def reserve_call(db, project, request_id, request_hash, action, day, amount, daily_limit):
    # Server computes the fingerprint and UTC day, model maximum and configured limits.
    # The caller may contact the provider only when this reports a NEW reservation.
    with write_transaction(db):
        prior = db.execute(
            "SELECT blueprint_id,request_hash,status FROM ai_runs WHERE request_id=?",
            (request_id,),
        ).fetchone()
        if prior:
            if prior[:2] != (project, request_hash):
                raise Conflict("Request ID already belongs to another request")
            return False, prior[2]
        used = db.execute(
            """SELECT COALESCE(SUM(COALESCE(charged_microusd,reserved_microusd)),0)
               FROM ai_runs WHERE budget_day=?""",
            (day,),
        ).fetchone()[0]
        if used + amount > daily_limit:
            raise BudgetExceeded("Daily limit exceeded")
        db.execute(
            """INSERT INTO ai_runs(request_id,blueprint_id,request_hash,action,budget_day,
                                   reserved_microusd,status) VALUES(?,?,?,?,?,?,'reserved')""",
            (request_id, project, request_hash, action, day, amount),
        )
    return True, "reserved"


def add_source(db, project, identifier, version, text):
    digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
    db.execute(
        """INSERT INTO sources(id,blueprint_id,source_key,version,title,source_type,captured_at,
                               source_text,sha256) VALUES(?,?,'job',?,'Job','posting',?,?,?)""",
        (identifier, project, version, "2026-12-01T12:00:00Z", text, digest),
    )


def record_field(db, project="p", branch="b", rev=0, node="press", source=None):
    db.execute(
        """INSERT INTO field_logs(id,blueprint_id,branch_id,branch_rev,node_id,source_id,
                                  observed_at,source_type,sample_scope,observation,verdict)
           VALUES('log',?,?,?,?,?,'2026-12-01','synthetic','one timing','sample','unresolved')""",
        (project, branch, rev, node, source),
    )


def record_drill(db, project="p", branch="b", rev=0, node="press", source=None):
    db.execute(
        """INSERT INTO drill_attempts(id,blueprint_id,branch_id,branch_rev,node_id,source_id,
                                      phase,family,variant_id,input_fingerprint,answers_json,score,assisted)
           VALUES('attempt',?,?,?,?,?,'mechanism','cap','cap-v1','inputs-v1','[8,"operator"]',2,0)""",
        (project, branch, rev, node, source),
    )


class StorageTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / "axiom.db"
        self.db = connect(self.path)
        self.addCleanup(self.db.close)
        self.db.executescript(SCHEMA.read_text(encoding="utf-8"))
        for project, branch in (("p", "b"), ("other", "other-b")):
            with write_transaction(self.db):
                self.db.execute("INSERT INTO blueprints VALUES(?,?,'business')", (project, project))
                self.db.execute("INSERT INTO branches(id,blueprint_id,graph_json) VALUES(?,?,?)",
                                (branch, project, BASELINE))
        add_source(self.db, "p", "src-1", 1, "Résumé\r\nProof? ")
        add_source(self.db, "other", "other-src", 1, "Other shop")

    def test_foreign_keys_on_each_connection_and_scoped_parent(self):
        with closing(connect(self.path)) as second:
            self.assertEqual(second.execute("PRAGMA foreign_keys").fetchone(), (1,))
            with self.assertRaises(sqlite3.IntegrityError):
                second.execute(
                    """INSERT INTO branches(id,blueprint_id,parent_id,parent_rev,graph_json)
                       VALUES('bad','p','other-b',0,?)""", (BASELINE,))
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_stale_writer_cannot_overwrite_snapshot(self):
        self.assertEqual(save_snapshot(self.db, "p", "b", 0, ALTERED), 1)
        with closing(connect(self.path)) as second:
            with self.assertRaises(Conflict):
                save_snapshot(second, "p", "b", 0, BASELINE)
            with self.assertRaises(Conflict):
                save_snapshot(second, "other", "b", 1, BASELINE)
        self.assertEqual(self.db.execute("SELECT graph_json,rev FROM branches WHERE id='b'").fetchone(),
                         (ALTERED, 1))

    def test_fork_uses_exact_parent_revision_and_is_independent(self):
        fork(self.db, "p", "b", 0, "clone", "Clone")
        fork(self.db, "p", "b", 0, "rewire", "Pool", ALTERED)
        save_snapshot(self.db, "p", "b", 0, ALTERED)
        with self.assertRaises(Conflict):
            fork(self.db, "p", "b", 0, "stale", "Stale")
        with self.assertRaises(Conflict):
            fork(self.db, "other", "b", 1, "cross", "Cross")
        rows = self.db.execute(
            "SELECT id,rev,parent_rev,graph_json FROM branches WHERE parent_id='b' ORDER BY id"
        ).fetchall()
        self.assertEqual(rows, [("clone", 0, 0, BASELINE), ("rewire", 0, 0, ALTERED)])

    def test_source_bytes_versions_permissions_and_private_default(self):
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("UPDATE sources SET source_text='changed' WHERE id='src-1'")
        with self.assertRaises(sqlite3.IntegrityError):
            add_source(self.db, "p", "duplicate-version", 1, "replaces")
        add_source(self.db, "p", "src-2", 2, "Résumé\nProof?")
        first, second = self.db.execute(
            "SELECT source_text,sha256,share_scope FROM sources WHERE blueprint_id='p' ORDER BY version"
        ).fetchall()
        self.assertEqual(first[0], "Résumé\r\nProof? ")
        self.assertNotEqual(first[1], second[1])
        self.assertEqual(first[2], "private")
        self.db.execute("UPDATE sources SET share_scope='shareable' WHERE id='src-1'")
        self.db.execute("UPDATE sources SET share_scope='private' WHERE id='src-1'")

    def test_field_and_drill_require_current_project_branch_source_and_node(self):
        for append in (record_field, record_drill):
            for args in ({"branch": "other-b"}, {"source": "other-src"}, {"rev": 1}, {"node": "missing"}):
                with self.subTest(append=append.__name__, args=args):
                    with self.assertRaises(sqlite3.IntegrityError):
                        append(self.db, **args)
            append(self.db, source="src-1")
        save_snapshot(self.db, "p", "b", 0, '{"nodes":[],"edges":[]}')
        self.assertEqual(self.db.execute("SELECT branch_rev FROM field_logs").fetchall(), [(0,)])
        self.assertEqual(self.db.execute("SELECT branch_rev FROM drill_attempts").fetchall(), [(0,)])

    def test_ai_repeat_conflict_unknown_charge_and_project_deletion(self):
        args = ("p", "request", "digest", "drill", "2026-12-01", 80, 100)
        self.assertEqual(reserve_call(self.db, *args), (True, "reserved"))
        self.assertEqual(reserve_call(self.db, *args), (False, "reserved"))
        with self.assertRaises(Conflict):
            reserve_call(self.db, "p", "request", "changed", "drill", "2026-12-01", 80, 100)
        self.db.execute("UPDATE ai_runs SET status='uncertain' WHERE request_id='request'")
        with self.assertRaises(BudgetExceeded):
            reserve_call(self.db, "p", "second", "digest2", "drill", "2026-12-01", 21, 100)
        self.db.execute("UPDATE ai_runs SET status='settled',charged_microusd=50 WHERE request_id='request'")
        self.assertEqual(reserve_call(self.db, *args), (False, "settled"))
        record_field(self.db, source="src-1")
        record_drill(self.db, source="src-1")
        fork(self.db, "p", "b", 0, "clone", "Clone")
        self.db.execute("DELETE FROM blueprints WHERE id='p'")
        self.assertEqual(self.db.execute("SELECT blueprint_id,charged_microusd FROM ai_runs").fetchone(),
                         (None, 50))
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM field_logs").fetchone(), (0,))
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM drill_attempts").fetchone(), (0,))
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(), [])
        reserve_call(self.db, "other", "second", "digest2", "drill", "2026-12-01", 50, 100)

    def test_two_connections_cannot_overspend_global_daily_cap(self):
        ready = Barrier(2)

        def try_reserve(index):
            with closing(connect(self.path)) as db:
                ready.wait(timeout=5)
                try:
                    reserve_call(db, "p", str(index), str(index), "challenge", "2026-12-01", 75, 100)
                    return "reserved"
                except BudgetExceeded:
                    return "over limit"

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(try_reserve, [1, 2]))
        self.assertCountEqual(results, ["reserved", "over limit"])
        self.assertEqual(self.db.execute("SELECT SUM(reserved_microusd) FROM ai_runs").fetchone(), (75,))


if __name__ == "__main__":
    unittest.main()
