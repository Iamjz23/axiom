"""M4.4 — retrieve passages and typed graph neighbours.

Every test here fails without the mechanism it names, and the ones that matter say
why in their own docstrings:

*   **FILTERED BEFORE RANKED.** The clause is not "the filters run", it is "they
    run before the rank and the count". The fixture proves it with counts, not
    just visible rows: a revoked source, a sibling workspace and a later-dated
    revision must change `counts.lexical_matches` and `counts.scope_passages`, and
    must never reach a snippet. The reversion in
    `test_the_scope_assertion_fails_when_the_filter_moves_after_ranking` moves the
    filter to a Python pass over ranked rows and records the failure message.
*   **THE LINKED-CLAIM QUERY.** A query seeded at a claim retrieves the passage the
    claim cites, and every such item says *how* it was reached — via `graph`, with
    `match_reason` naming the stance, and a `path` that walks seed → evidence.
*   **BOUNDED TRAVERSAL.** A cycle in the fixture cannot loop, and a node cap
    smaller than the neighbourhood is reported as `capped`, not silently applied.

The rest: exact terms retrieve the gold passage and say which terms matched; an
unanswerable query yields no supported answer *and says which kind of nothing it
is*; the context budget truncates explicitly; and every real payload validates
against `packages/contracts/retrieval-result.schema.json`.
"""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import UUID, uuid4

import jsonschema
import pytest

from axiom.domain import commands as C
from axiom.research.sources import (
    delete_source,
    ingest_text,
    mark_unavailable,
    revoke_rights,
)
from axiom.retrieval.search import retrieve
from axiom.storage.access import grant_access, revoke_access
from axiom.storage.db import Database
from axiom.storage.writer import commit_command
from conftest import db_rows
from repo import ROOT

RETRIEVAL_SCHEMA = json.loads(
    (ROOT / "packages" / "contracts" / "retrieval-result.schema.json")
    .read_text(encoding="utf-8"))

# --------------------------------------------------------------------------
# The corpus
# --------------------------------------------------------------------------
#
# Four sources that share the word "settlement", which is the point: any query for
# it finds all four unless the scope excludes them, so a leak is a count and not a
# subtlety. The revocation, the deletion and the unavailable mark each hit a
# different filter, so a test that passes cannot be passing for the wrong reason.

GOLD = (
    "Ontario settlement timing rule: a distributor operating in Ontario must "
    "settle a customer invoice within eleven days of intake.\n"
)

REVOKED = (
    "An internal licensed estimate says Ontario settlement takes nine days in "
    "practice.\n"
)

DELETED = "An old desk note claimed settlement took forty days.\n"

EU = (
    "European settlement timing rule: a distributor operating in the European "
    "Union must settle within thirty days.\n"
)

# The revision that replaces GOLD when the regulator republishes.
GOLD_REVISED = (
    "Ontario settlement timing rule: a distributor operating in Ontario must "
    "settle a customer invoice within eleven days of intake. This rule takes "
    "effect on 1 January 2027.\n"
)


def _lines(body: str) -> list[dict[str, Any]]:
    """One passage per non-empty line, with exact spans."""
    chunks: list[dict[str, Any]] = []
    offset = 0
    for number, line in enumerate(body.splitlines(keepends=True), start=1):
        text = line.rstrip("\n")
        if text.strip():
            chunks.append({
                "char_start": offset, "char_end": offset + len(text),
                "quote": text,
                "locator": {"kind": "line_range", "first": number, "last": number},
            })
        offset += len(line)
    return chunks


@pytest.fixture()
def notebook(owner):
    created = owner.create_notebook("M4.4 retrieval")
    return created["notebook_id"], created["branch_id"]


@pytest.fixture()
def db(database_url):
    database = Database(database_url).open()
    yield database
    database.close()


def _ingest(db: Database, notebook_id: str, *, key: str, title: str, body: str,
            **kwargs):
    with db.transaction() as conn:
        return ingest_text(conn, notebook_id=UUID(notebook_id), source_key=key,
                           title=title, origin=f"https://example.test/{key}",
                           body=body, chunks=_lines(body), **kwargs)


def _node(owner, notebook_id: str, branch_id: str, *, node_type: str = "claim",
          title: str = "Intake settles in eleven days",
          body: str = "The intake portal settles each invoice in eleven days.",
          status: str = "sourced_report") -> str:
    node_id = str(uuid4())
    code, payload = owner.command(notebook_id, branch_id, [{
        "kind": "create_node", "node_id": node_id, "node_type": node_type,
        "title": title, "body": body, "epistemic_status": status,
    }])
    assert code == 200, payload
    return node_id


def _edge(owner, notebook_id: str, branch_id: str, from_id: str, to_id: str,
          relation: str = "depends_on") -> str:
    edge_id = str(uuid4())
    code, payload = owner.command(notebook_id, branch_id, [{
        "kind": "connect_nodes", "edge_id": edge_id, "from_node_id": from_id,
        "to_node_id": to_id, "relation": relation,
    }])
    assert code == 200, payload
    return edge_id


def _attach(owner, notebook_id: str, branch_id: str, node_id: str,
            links: list[dict[str, Any]], revision: int = 1):
    response = owner.client.post(
        f"/v1/notebooks/{notebook_id}/nodes/{node_id}/evidence",
        json={"schema_version": 1, "branch_id": branch_id,
              "claim_revision": revision, "links": links},
        headers=owner.headers)
    assert response.status_code == 201, response.text
    return response.json()


def _passage_of(db: Database, notebook_id: str, source_id, needle: str) -> dict:
    with db.connection() as conn:
        rows = conn.execute(
            "SELECT passage_id, body FROM passages WHERE notebook_id = %s "
            "AND source_id = %s ORDER BY char_start", (notebook_id, source_id)
        ).fetchall()
    for row in rows:
        if needle in row["body"]:
            return row
    raise AssertionError(f"no passage of that source contains {needle!r}")


def _search(owner, notebook_id: str, **params) -> dict[str, Any]:
    response = owner.client.get(f"/v1/notebooks/{notebook_id}/retrieval",
                                params=params)
    assert response.status_code == 200, response.text
    return response.json()


def _texts(payload: dict[str, Any]) -> list[str]:
    return [item["text"] for item in payload["items"]]


def _ids(payload: dict[str, Any]) -> set[str]:
    return {item["item_id"] for item in payload["items"]}


# --------------------------------------------------------------------------
# 1. Exact terms retrieve the gold passage, and say which terms matched
# --------------------------------------------------------------------------

def test_exact_terms_retrieve_the_gold_passage_with_its_match_reason(
        notebook, owner, db):
    """The clause is "exact terms retrieve the gold passage".

    `matched_terms` must come from what PostgreSQL actually matched, not from a
    `term in body.lower()` guess: the query "eleven days" is stemmed to
    `eleven & day`, so a substring check would report "days" and a real check
    reports "days" only because the headline marked it. The gold passage must
    outrank the others, and an unrelated query must not move it.
    """
    notebook_id, branch_id = notebook
    gold = _ingest(db, notebook_id, key="S-GOLD", title="Ontario settlement rule",
                   body=GOLD, jurisdiction="CA-ON")
    _ingest(db, notebook_id, key="S-EU", title="European settlement rule",
            body=EU, jurisdiction="EU")

    gold_row = _passage_of(db, notebook_id, gold.source_id, "eleven days")
    result = _search(owner, notebook_id, q="eleven days", branch=branch_id)

    assert result["status"] == "ok", result["unsupported_reason"]
    assert result["answerable"] is True
    assert str(gold_row["passage_id"]) == result["items"][0]["item_id"], (
        "the passage containing the exact terms must rank first; got "
        f"{[item['item_id'] for item in result['items']]}")
    top = result["items"][0]
    assert top["via"] == "lexical"
    assert top["match_reason"] == "lexical_terms"
    assert "days" in top["match_terms"], top["match_terms"]
    assert top["passage"]["source_revision"] == 1
    assert top["passage"]["jurisdiction"] == "CA-ON"
    assert top["passage"]["char_end"] > top["passage"]["char_start"] >= 0
    assert "eleven days" in top["text"]

    # A query for something not in the corpus retrieves nothing, and says so.
    absent = _search(owner, notebook_id, q="depreciation schedule", branch=branch_id)
    assert absent["status"] == "empty_no_match"
    assert absent["items"] == []
    assert absent["answerable"] is False


# --------------------------------------------------------------------------
# 2. A linked-claim query retrieves its cited dependency, with mixed provenance
# --------------------------------------------------------------------------

def test_a_claim_query_retrieves_its_cited_evidence_with_its_path(
        notebook, owner, db):
    """A selected claim must reach the passage it cites, and say how.

    This is the mixed-path clause. The evidence passage does not contain the
    claim's words, so a lexical lane alone cannot find it — it arrives only because
    the traversal followed `claim_evidence`. Its `via` is `graph`, its
    `match_reason` names the stance, and its `path` records seed → evidence, so a
    reader can tell a walked result from a matched one. The node item and edge item
    around it are retrieved too, which is what "typed graph neighbors" means.
    """
    notebook_id, branch_id = notebook
    gold = _ingest(db, notebook_id, key="S-GOLD", title="Ontario settlement rule",
                   body=GOLD, jurisdiction="CA-ON")
    gold_row = _passage_of(db, notebook_id, gold.source_id, "eleven days")

    claim = _node(owner, notebook_id, branch_id)
    neighbour = _node(owner, notebook_id, branch_id, node_type="concept",
                      title="Intake queue", body="The queue is the bottleneck.",
                      status="inference")
    edge_id = _edge(owner, notebook_id, branch_id, claim, neighbour,
                    relation="depends_on")
    _attach(owner, notebook_id, branch_id, claim, [{
        "source_version_id": str(gold.source_id),
        "passage_id": str(gold_row["passage_id"]), "stance": "supports"}])

    result = _search(owner, notebook_id, q="eleven days", branch=branch_id,
                     seed=claim, max_depth=2, max_nodes=12)
    assert result["status"] == "ok"
    assert result["counts"]["graph_passages"] >= 1

    walked = next(item for item in result["items"]
                  if item["item_id"] == str(gold_row["passage_id"])
                  and item["via"] == "graph")
    assert walked["match_reason"] == "evidence_supports"
    assert walked["relation"] == "supports"
    assert walked["match_terms"] == [], (
        "a graph item matched no text and must not claim terms")
    assert walked["score"] is None, (
        "a graph item was not ranked against the query; a score would imply it was")
    kinds = [hop["kind"] for hop in walked["path"]]
    assert kinds[0] == "node" and kinds[-1] == "evidence", walked["path"]
    assert walked["path"][0]["id"] == claim
    assert walked["path"][-1]["relation"] == "supports"

    # The neighbouring concept and the edge that connects it are both retrieved,
    # each naming the typed relation it was reached through.
    node_items = [item for item in result["items"] if item["kind"] == "node"]
    assert any(item["item_id"] == neighbour for item in node_items)
    hop = next(item for item in result["items"] if item["kind"] == "edge")
    assert hop["item_id"] == edge_id
    assert hop["relation"] == "depends_on"
    assert hop["edge"]["from_node_id"] == claim
    assert hop["edge"]["to_node_id"] == neighbour
    assert result["traversal"]["edges_followed"] >= 1
    assert result["traversal"]["visited"] >= 2

    # The same passage is *also* a lexical hit, and the lexical item is a distinct
    # entry from the walked one: same quote, different provenance.
    lexical_ids = {item["item_id"] for item in result["items"]
                   if item["via"] == "lexical"}
    assert str(gold_row["passage_id"]) in lexical_ids, (
        "the lexical lane must still find the passage by its words")


def test_one_passage_cited_with_two_stances_keeps_both(notebook, owner, db):
    """Dissent must not be collapsed into support by a dedupe.

    The same passage can support one claim and contradict another, and a traversal
    that keyed its results by passage id alone would keep whichever it happened to
    see first — silently deleting a contradiction. Two entries, two stances, two
    reasons, and each path names the claim it came through.
    """
    notebook_id, branch_id = notebook
    gold = _ingest(db, notebook_id, key="S-GOLD", title="Ontario rule", body=GOLD)
    gold_row = _passage_of(db, notebook_id, gold.source_id, "eleven days")

    supports = _node(owner, notebook_id, branch_id, title="Eleven days is right",
                     body="Ontario settles in eleven days.")
    contradicts = _node(owner, notebook_id, branch_id, title="Eleven days is wrong",
                        body="Ontario settles faster than the rule says.")
    _edge(owner, notebook_id, branch_id, supports, contradicts,
          relation="contradicts")
    for claim, stance in ((supports, "supports"), (contradicts, "contradicts")):
        _attach(owner, notebook_id, branch_id, claim, [{
            "source_version_id": str(gold.source_id),
            "passage_id": str(gold_row["passage_id"]), "stance": stance}])

    result = _search(owner, notebook_id, seed=supports, branch=branch_id,
                     max_depth=2, max_nodes=12)
    walked = [item for item in result["items"]
              if item["kind"] == "passage"
              and item["item_id"] == str(gold_row["passage_id"])
              and item["via"] == "graph"]
    reasons = sorted(item["match_reason"] for item in walked)
    assert reasons == ["evidence_contradicts", "evidence_supports"], (
        f"both stances must survive the traversal; got {reasons}")
    # And each says which claim it came through, so neither path is a guess.
    for item in walked:
        assert item["path"][-1]["kind"] == "evidence"
        assert item["path"][-1]["relation"] == item["relation"]
    claims_named = {item["path"][-1]["id"] for item in walked}
    assert claims_named == {supports, contradicts}


# --------------------------------------------------------------------------
# 3. Traversal is bounded and says when it was cut
# --------------------------------------------------------------------------

def test_traversal_terminates_on_a_cycle_and_reports_its_bound(notebook, owner, db):
    """A cycle and a small node cap must both be visible, not silently survived.

    The fixture is a four-node chain that closes into a cycle — a → b → c → d → a —
    so an uncapped walk never terminates. With `max_depth=3` it must stop at three
    levels; with `max_nodes=2` it must refuse the third node *and* set `capped`,
    because a partial neighbourhood reported as complete is the failure that makes
    bounded traversal worse than none. `max_depth=1` must reach only the direct
    neighbour, which is the one bound a naive implementation gets wrong by walking
    breadth-first but reporting everything it queued.
    """
    notebook_id, branch_id = notebook
    a = _node(owner, notebook_id, branch_id, title="A", body="first")
    b = _node(owner, notebook_id, branch_id, title="B", body="second")
    c = _node(owner, notebook_id, branch_id, title="C", body="third")
    d = _node(owner, notebook_id, branch_id, title="D", body="fourth")
    _edge(owner, notebook_id, branch_id, a, b, relation="depends_on")
    _edge(owner, notebook_id, branch_id, b, c, relation="causes")
    _edge(owner, notebook_id, branch_id, c, d, relation="depends_on")
    _edge(owner, notebook_id, branch_id, d, a, relation="constrains")

    deep = _search(owner, notebook_id, seed=a, branch=branch_id, max_depth=3,
                   max_nodes=48)
    assert deep["traversal"]["depth_reached"] == 3
    assert deep["traversal"]["visited"] == 4, (
        "the cycle closes back on the seed, which is already known; a walk that "
        f"counts it again would never stop. visited was {deep['traversal']['visited']}")
    assert deep["traversal"]["capped"] is False, (
        "four nodes within depth 3 is a complete neighbourhood")
    assert {item["item_id"] for item in deep["items"] if item["kind"] == "node"} \
        == {b, c, d}

    narrow = _search(owner, notebook_id, seed=a, branch=branch_id, max_depth=3,
                     max_nodes=2)
    assert narrow["traversal"]["visited"] == 2, (
        "the seed plus one node is the whole cap; got "
        f"{narrow['traversal']['visited']}")
    assert narrow["traversal"]["capped"] is True
    assert narrow["traversal"]["refused"] >= 1
    assert any("bound" in note for note in narrow["notes"]), narrow["notes"]

    # Depth 1 reaches only the seeds' direct neighbours. `a` is adjacent to `b`
    # (a → b) and to `d` (d → a), so both are depth 1 and `c` is not: this is the
    # bound that a naive implementation gets wrong by walking breadth-first but
    # reporting everything it queued along the way.
    shallow = _search(owner, notebook_id, seed=a, branch=branch_id, max_depth=1,
                      max_nodes=48)
    assert shallow["traversal"]["depth_reached"] == 1
    reached = {item["item_id"] for item in shallow["items"] if item["kind"] == "node"}
    assert reached == {b, d}, (
        f"depth 1 from A must reach exactly its two neighbours; reached {reached}")
    assert c not in reached

    # And the cap is enforced, not merely reported: a request above the ceiling is
    # refused rather than quietly clamped, so a caller cannot believe it asked for
    # more than it got.
    refused = owner.client.get(
        f"/v1/notebooks/{notebook_id}/retrieval",
        params={"seed": a, "branch": branch_id, "max_depth": 9})
    assert refused.status_code == 422, refused.text


# --------------------------------------------------------------------------
# 4. A revoked source never appears — in rows, snippets or counts
# --------------------------------------------------------------------------

def test_a_revoked_source_never_appears_in_rows_snippets_or_counts(notebook, owner, db):
    """The count is the assertion, because the count is where the lie shows.

    `REVOKED` contains "settlement" and would rank second, so if the filter ran
    after the ranking it would still be counted — `lexical_matches` would read 2
    instead of 1 and `scope_passages` 1 instead of 0 — while a `LIMIT 1` might
    hide the row and let the bug ship. The test therefore asserts the numbers.
    """
    notebook_id, branch_id = notebook
    gold = _ingest(db, notebook_id, key="S-GOLD", title="Ontario rule", body=GOLD)
    revoked = _ingest(db, notebook_id, key="S-REVOKED", title="Licensed wire",
                      body=REVOKED)
    gold_row = _passage_of(db, notebook_id, gold.source_id, "eleven days")
    revoked_row = _passage_of(db, notebook_id, revoked.source_id, "nine days")

    before = _search(owner, notebook_id, q="settlement", branch=branch_id)
    assert before["counts"]["lexical_matches"] == 2
    assert before["counts"]["scope_passages"] == 2

    with db.transaction() as conn:
        revoke_rights(conn, notebook_id=UUID(notebook_id),
                      source_id=revoked.source_id)

    after = _search(owner, notebook_id, q="settlement", branch=branch_id)
    assert str(revoked_row["passage_id"]) not in _ids(after)
    assert str(gold_row["passage_id"]) in _ids(after)
    assert after["counts"]["lexical_matches"] == 1, (
        "the revoked passage must not be counted; a post-ranking filter would "
        f"still report 2 and got {after['counts']['lexical_matches']}")
    assert after["counts"]["scope_passages"] == 1, (
        "the revoked passage must not be in the denominator either")
    assert all("nine days" not in text for text in _texts(after)), (
        "revoked words must never reach a snippet")

    # The top-k must not silently shrink: asking for more than survives still
    # returns the survivor, not nothing.
    wide = _search(owner, notebook_id, q="settlement", branch=branch_id, limit=8)
    assert len(wide["items"]) == 1
    assert wide["counts"]["returned"] == 1


# --------------------------------------------------------------------------
# 5. A sibling workspace never appears, and a revoked grant closes the door
# --------------------------------------------------------------------------

def test_a_sibling_workspace_never_appears_even_when_the_service_is_called_directly(
        notebook, owner, other, db):
    """The route's `require_notebook` is one line; this proves the SQL is the other.

    A caller that reached `retrieve` without the route's guard — a future worker,
    an export job — must still see nothing, because the predicate requires a live
    `notebook_access` row. And "nothing" includes the counts: a notebook whose
    evidence was merely invisible would still leak its size.
    """
    notebook_id, branch_id = notebook
    _ingest(db, notebook_id, key="S-GOLD", title="Ontario rule", body=GOLD)

    http = other.client.get(f"/v1/notebooks/{notebook_id}/retrieval",
                            params={"q": "settlement"})
    assert http.status_code == 404, http.text
    assert "eleven" not in http.text and "Ontario" not in http.text

    with db.connection() as conn:
        direct = retrieve(conn, notebook_id=UUID(notebook_id),
                          principal_id=UUID(other.user_id), query="settlement")
    assert direct["items"] == [], (
        "the scope predicate must refuse a principal with no live grant even when "
        "the route guard is bypassed")
    assert direct["counts"]["lexical_matches"] == 0
    assert direct["counts"]["scope_passages"] == 0
    assert direct["status"] in ("empty_no_evidence", "empty_no_match")

    # A grant opens it; a revocation closes it again, and the counts follow.
    with db.transaction() as conn:
        grant_access(conn, UUID(notebook_id), UUID(other.user_id), "viewer")
    granted = other.client.get(f"/v1/notebooks/{notebook_id}/retrieval",
                               params={"q": "settlement"})
    assert granted.status_code == 200, granted.text
    assert len(granted.json()["items"]) == 1

    with db.transaction() as conn:
        revoke_access(conn, UUID(notebook_id), UUID(other.user_id))
    with db.connection() as conn:
        again = retrieve(conn, notebook_id=UUID(notebook_id),
                         principal_id=UUID(other.user_id), query="settlement")
    assert again["items"] == []
    assert again["counts"]["scope_passages"] == 0


# --------------------------------------------------------------------------
# 6. A later-dated revision never appears at an earlier cut
# --------------------------------------------------------------------------

def test_a_later_revision_and_a_later_claim_are_absent_at_an_earlier_cut(
        notebook, owner, db):
    """Two cuts, because retrieval has two clocks.

    The source lane is cut by `as_of`: the original capture is visible before the
    regulator republished and the successor is not, and after the republish the
    successor replaces it. The graph lane is cut by `as_of_seq`: a claim committed
    after the cut must not be reachable, because a traversal that ignored the
    sequence would answer with facts from the future.
    """
    notebook_id, branch_id = notebook
    first = _ingest(db, notebook_id, key="S-GOLD", title="Ontario rule", body=GOLD)
    original = _passage_of(db, notebook_id, first.source_id, "eleven days")

    with db.connection() as conn:
        captured = conn.execute(
            "SELECT captured_at FROM source_versions WHERE notebook_id = %s "
            "AND source_id = %s AND source_revision = 1",
            (notebook_id, first.source_id)).fetchone()["captured_at"]
    before_republish = captured + timedelta(milliseconds=1)

    # A cut before the republish sees revision 1 and only revision 1.
    early = _search(owner, notebook_id, q="settlement", branch=branch_id,
                    as_of=before_republish.isoformat())
    assert str(original["passage_id"]) in _ids(early)
    assert early["counts"]["lexical_matches"] == 1

    second = _ingest(db, notebook_id, key="S-GOLD", title="Ontario rule",
                     body=GOLD_REVISED,
                     supersede_reason="the regulator added a commencement date")
    assert second.revision == 2
    successor = _passage_of(db, notebook_id, first.source_id, "1 January 2027")

    # Now: the successor replaces the original, exactly once.
    now = _search(owner, notebook_id, q="settlement", branch=branch_id, limit=10)
    ids_now = _ids(now)
    assert str(successor["passage_id"]) in ids_now
    assert str(original["passage_id"]) not in ids_now, (
        "a superseded revision must never appear in a current answer")
    assert now["counts"]["lexical_matches"] == 1, (
        "the superseded and its successor are one fact, counted once; got "
        f"{now['counts']['lexical_matches']}")

    # At the earlier cut, the successor does not exist and was not counted.
    again = _search(owner, notebook_id, q="settlement", branch=branch_id,
                    as_of=before_republish.isoformat(), limit=10)
    assert str(successor["passage_id"]) not in _ids(again)
    assert all("1 January 2027" not in text for text in _texts(again)), (
        "a revision captured after the cut must not reach a snippet")
    assert again["counts"]["lexical_matches"] == 1, (
        "the successor must not contribute to the count at a cut before it existed")
    assert again["scope"]["as_of"] is not None

    # The graph lane obeys the sequence cut: a claim committed after it is absent.
    with db.connection() as conn:
        head = conn.execute("SELECT head_seq FROM notebooks WHERE notebook_id = %s",
                            (notebook_id,)).fetchone()["head_seq"]
    claim = _node(owner, notebook_id, branch_id)
    with db.connection() as conn:
        # A node that did not exist at the cut is refused, not silently answered
        # with an empty neighbourhood: "this claim is from the future" and "this
        # claim has no neighbours" are different facts, and a 404 is the honest
        # form of the first.
        with pytest.raises(Exception) as err:
            retrieve(conn, notebook_id=UUID(notebook_id),
                     principal_id=UUID(owner.user_id), branch_id=UUID(branch_id),
                     seed_node_id=UUID(claim), as_of_seq=int(head))
    assert "no such node" in str(err.value), err.value

    live = _search(owner, notebook_id, seed=claim, branch=branch_id)
    assert live["status"] in ("ok", "empty_no_neighbours")


# --------------------------------------------------------------------------
# 7. Lifecycle: unavailable is shown and marked; deleted is gone
# --------------------------------------------------------------------------

def test_an_unavailable_source_is_marked_and_a_deleted_one_is_gone(notebook, owner, db):
    """The two lifecycle states must not collapse into one behaviour.

    An `unavailable` capture is intact, so hiding it would tell a reader the source
    is absent when it is merely unreachable — it is returned with a warning and
    counted in `counts.unavailable`. A deleted source is gone from rows, from the
    count and from the denominator, because it is not a finding about the evidence,
    it is the absence of it.
    """
    notebook_id, branch_id = notebook
    gold = _ingest(db, notebook_id, key="S-GOLD", title="Ontario rule", body=GOLD)
    gone = _ingest(db, notebook_id, key="S-DELETED", title="Old desk note",
                   body=DELETED)
    gold_row = _passage_of(db, notebook_id, gold.source_id, "eleven days")
    gone_row = _passage_of(db, notebook_id, gone.source_id, "forty days")

    assert _search(owner, notebook_id, q="settlement",
                   branch=branch_id)["counts"]["lexical_matches"] == 2

    with db.transaction() as conn:
        mark_unavailable(conn, notebook_id=UUID(notebook_id),
                         source_id=gold.source_id, revision=1,
                         reason="the regulator's site answered 503 on re-check")
    marked = _search(owner, notebook_id, q="settlement", branch=branch_id)
    item = next(i for i in marked["items"]
                if i["item_id"] == str(gold_row["passage_id"]))
    assert item["lifecycle"] == "unavailable"
    assert item["warning"] == "source_unavailable"
    assert marked["counts"]["unavailable"] == 1
    assert any("unavailable" in note for note in marked["notes"])

    with db.transaction() as conn:
        delete_source(conn, notebook_id=UUID(notebook_id),
                      source_id=gone.source_id, reason="withdrawn by the owner")
    after = _search(owner, notebook_id, q="settlement", branch=branch_id)
    assert str(gone_row["passage_id"]) not in _ids(after)
    assert all("forty days" not in text for text in _texts(after))
    assert after["counts"]["lexical_matches"] == 1
    assert after["counts"]["scope_passages"] == 1


# --------------------------------------------------------------------------
# 8. An unanswerable query yields no supported answer, and says which kind
# --------------------------------------------------------------------------

def test_an_unanswerable_query_says_which_kind_of_nothing_it_is(notebook, owner, db):
    """"No supported answer" is not one state, and collapsing them is the bug.

    Three failures look identical in a bare `items: []` and mean different things:
    the query had no searchable words, this notebook holds no evidence at all, or
    it holds evidence and none of it matches. A reader told "no results" in the
    first case would conclude the notebook is empty. Each must carry its own status
    and a reason, and `scope_passages` is what makes the distinction checkable.
    """
    notebook_id, branch_id = notebook
    empty = _search(owner, notebook_id, q="settlement")
    assert empty["status"] == "empty_no_evidence"
    assert empty["answerable"] is False
    assert empty["counts"]["scope_passages"] == 0
    assert "no evidence" in empty["unsupported_reason"]

    _ingest(db, notebook_id, key="S-GOLD", title="Ontario rule", body=GOLD)

    unmatched = _search(owner, notebook_id, q="depreciation schedule")
    assert unmatched["status"] == "empty_no_match"
    assert unmatched["answerable"] is False
    assert unmatched["counts"]["scope_passages"] == 1, (
        "the denominator proves the search had something to search")
    assert "none match" in unmatched["unsupported_reason"]

    stopwords = _search(owner, notebook_id, q="the of and")
    assert stopwords["status"] == "empty_unsearchable"
    assert stopwords["query"]["terms"] == 0
    assert "no searchable terms" in stopwords["unsupported_reason"]
    assert stopwords["counts"]["scope_passages"] > 0, (
        "the scope has evidence; the *query* is what could not be searched")

    lonely = _node(owner, notebook_id, branch_id, node_type="question",
                   title="An isolated question", body="Nobody has answered this.")
    isolated = _search(owner, notebook_id, seed=lonely, branch=branch_id)
    assert isolated["status"] == "empty_no_neighbours"
    assert "no live neighbour edge" in isolated["unsupported_reason"]

    for payload in (empty, unmatched, stopwords, isolated):
        assert payload["items"] == []
        assert payload["unsupported_reason"], (
            "an empty answer with no reason is the failure this field exists for")
        jsonschema.validate(payload, RETRIEVAL_SCHEMA)


# --------------------------------------------------------------------------
# 9. The context budget truncates explicitly
# --------------------------------------------------------------------------

def test_the_context_budget_truncates_and_says_that_it_did(notebook, owner, db):
    """A shortened answer that does not say it is shortened reads as complete.

    Three separate facts are asserted: nothing is returned above the cap, the
    budget block reports the drops, and an item whose text was cut carries
    `text_basis == "budget_clip"` rather than passing for a whole quote.
    """
    notebook_id, branch_id = notebook
    long_body = " ".join(
        f"Paragraph {n}: settlement is discussed at length here, with enough "
        f"words to occupy real space in the answer." for n in range(1, 9))
    with db.transaction() as conn:
        ingest_text(conn, notebook_id=UUID(notebook_id), source_key="S-LONG",
                    title="Long settlement memo", origin="https://example.test/S-LONG",
                    body=long_body,
                    chunks=[{"char_start": 0, "char_end": len(long_body),
                             "quote": long_body,
                             "locator": {"kind": "line_range", "first": 1,
                                         "last": 1}}])

    full = _search(owner, notebook_id, q="settlement", branch=branch_id,
                   budget_chars=20000, max_item_chars=4000)
    assert full["budget"]["truncated"] is False
    assert len(full["items"][0]["text"]) > 200

    tight = _search(owner, notebook_id, q="settlement", branch=branch_id,
                    budget_chars=80, max_item_chars=80)
    assert tight["budget"]["chars"] == 80
    assert tight["budget"]["used_chars"] <= 80, tight["budget"]
    assert tight["budget"]["truncated"] is True
    assert tight["budget"]["clipped"] >= 1
    assert tight["items"][0]["text_basis"] == "budget_clip"
    assert tight["items"][0]["text_truncated"] is True
    assert tight["items"][0]["text"].endswith("\u2026")
    assert len(tight["items"][0]["text"]) <= 80
    assert any("budget" in note for note in tight["notes"]), tight["notes"]
    # The passage id still names the whole quote even though the text was cut.
    assert tight["items"][0]["passage"]["char_end"] > len(tight["items"][0]["text"])


# --------------------------------------------------------------------------
# 10. Determinism: the same query yields the same ids
# --------------------------------------------------------------------------

def test_the_same_query_yields_the_same_ids_in_the_same_order(notebook, owner, db):
    """Replayable search cases are the artifact, so the ordering must be stable.

    Two passages that rank identically are the case that breaks: without a
    tie-break on the stable id, PostgreSQL may return them in either order and a
    recorded case becomes unreplayable. The fixture makes the tie deliberate.
    """
    notebook_id, branch_id = notebook
    # Three different bodies that produce three identical ranks. They must differ,
    # because identical bytes collapse onto one revision via the content digest —
    # and they must rank the same, so the tie-break is what is really under test.
    _ingest(db, notebook_id, key="S-ONE", title="One",
            body="settlement settlement settlement note one\n")
    _ingest(db, notebook_id, key="S-TWO", title="Two",
            body="settlement settlement settlement note two\n")
    _ingest(db, notebook_id, key="S-THREE", title="Three",
            body="settlement settlement settlement note three\n")

    runs = [
        [item["item_id"] for item in
         _search(owner, notebook_id, q="settlement", branch=branch_id, limit=10)["items"]]
        for _ in range(4)
    ]
    assert all(run == runs[0] for run in runs), runs
    assert len(runs[0]) == 3
    # And the order is not merely stable but ascending by id, which is the rule
    # written down in the query: a stable accidental order is not a contract.
    assert runs[0] == sorted(runs[0]), (
        "equal-ranked passages must be ordered by their stable id, so a recorded "
        f"case replays elsewhere; got {runs[0]}")


# --------------------------------------------------------------------------
# 11. The contract artifact, against live payloads
# --------------------------------------------------------------------------

def test_every_retrieval_payload_validates_against_the_contract(notebook, owner, db):
    """The artifact must describe the payload, not an idea of it.

    Four payloads are validated: a lexical hit, a mixed lexical-plus-graph answer,
    a refused-by-cut answer and an empty one. The schema's `if/then` blocks are
    what make the important rules structural — a graph item may not carry a score
    or match terms, an empty answer may not claim to be answerable, and a passage
    item must name its source revision.
    """
    notebook_id, branch_id = notebook
    gold = _ingest(db, notebook_id, key="S-GOLD", title="Ontario rule", body=GOLD)
    gold_row = _passage_of(db, notebook_id, gold.source_id, "eleven days")
    claim = _node(owner, notebook_id, branch_id)
    other = _node(owner, notebook_id, branch_id, node_type="concept",
                  title="Queue", body="bottleneck")
    _edge(owner, notebook_id, branch_id, claim, other, relation="depends_on")
    _attach(owner, notebook_id, branch_id, claim, [{
        "source_version_id": str(gold.source_id),
        "passage_id": str(gold_row["passage_id"]), "stance": "supports"}])

    payloads = [
        _search(owner, notebook_id, q="eleven days", branch=branch_id),
        _search(owner, notebook_id, q="eleven days", branch=branch_id, seed=claim),
        _search(owner, notebook_id, q="depreciation", branch=branch_id),
        _search(owner, notebook_id, q="the and of", branch=branch_id),
    ]
    for payload in payloads:
        jsonschema.validate(payload, RETRIEVAL_SCHEMA)

    # The item-kind rules really discriminate, read from the payloads rather than
    # restated: every graph item has no score and no terms; every passage item
    # carries its source revision.
    mixed = payloads[1]
    graph_items = [item for item in mixed["items"] if item["via"] == "graph"]
    assert graph_items
    for item in graph_items:
        assert item["score"] is None
        assert item["match_terms"] == []
    for item in mixed["items"]:
        if item["kind"] == "passage":
            assert item["passage"]["source_revision"] >= 1
            assert item["passage"]["passage_id"] == item["item_id"]

    # And a payload that breaks the rule is refused, so the schema is not vacuous.
    broken = json.loads(json.dumps(payloads[0]))
    broken["items"][0]["score"] = 0.5
    broken["items"][0]["via"] = "graph"
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate(broken, RETRIEVAL_SCHEMA)

    # The empty states the schema allows must equal the ones the service emits.
    from axiom.retrieval import search as search_module
    assert set(search_module.STATUSES) == set(
        RETRIEVAL_SCHEMA["$defs"]["ResultStatus"]["enum"])
    assert set(search_module.MATCH_REASONS) == set(
        RETRIEVAL_SCHEMA["$defs"]["MatchReason"]["enum"])


# --------------------------------------------------------------------------
# 12. The filter position, proven failable
# --------------------------------------------------------------------------

def test_the_scope_assertion_fails_when_the_filter_moves_after_ranking(
        notebook, owner, db, monkeypatch):
    """A test that passes in both the broken and fixed state is not a test.

    The clause is "filters before ranking". This is the in-suite reversion, and it
    breaks the mechanism the way a careless refactor really would: the service is
    wrapped so that its *unscoped* answer is computed first and then the witnesses
    are removed from `items` in Python — a post-ranking pass. Everything the fix
    protects is then visible in the numbers:

    * `counts.lexical_matches` and `counts.scope_passages` still count the revoked
      row, because they were computed before the pass;
    * `counts.returned` is the post-pass length, so the two disagree;
    * the *top-k* shrank, which is the "silently returns fewer than k" failure.

    A test that only checked `items` would pass in both states. This one asserts the
    count, which is exactly the field the defect corrupts. It is a permanent guard
    on the assertion, not on the feature: if a later refactor moves the filter back
    into a post-pass, this fails with the numbers that name it.
    """
    from axiom.retrieval import search as search_module

    notebook_id, branch_id = notebook
    gold = _ingest(db, notebook_id, key="S-GOLD", title="Ontario rule", body=GOLD)
    revoked = _ingest(db, notebook_id, key="S-REVOKED", title="Licensed wire",
                      body=REVOKED)
    gold_row = _passage_of(db, notebook_id, gold.source_id, "eleven days")
    revoked_row = _passage_of(db, notebook_id, revoked.source_id, "nine days")
    with db.transaction() as conn:
        revoke_rights(conn, notebook_id=UUID(notebook_id),
                      source_id=revoked.source_id)

    fixed = _search(owner, notebook_id, q="settlement", branch=branch_id)
    assert fixed["counts"]["lexical_matches"] == 1
    assert fixed["counts"]["scope_passages"] == 1
    assert str(revoked_row["passage_id"]) not in _ids(fixed)

    # Rank first, then filter: compute the answer with the rights and lifecycle
    # predicates removed, then drop the withheld passages in a Python pass. This is
    # the exact shape of the mistake the ticket forbids.
    original_scope = search_module._SCOPE
    original_lifecycle = search_module._LIFECYCLE_CURRENT
    original_retrieve = search_module.retrieve

    monkeypatch.setattr(
        search_module, "_SCOPE",
        """
      p.notebook_id = %(notebook)s
  AND p.deleted_at IS NULL
  AND v.deleted_at IS NULL
  AND s.deleted_at IS NULL
  {lifecycle}
  {branch}
""")
    monkeypatch.setattr(
        search_module, "_LIFECYCLE_CURRENT",
        "AND v.lifecycle IN ('active', 'superseded', 'unavailable')")

    def rank_then_filter(conn, *, notebook_id, principal_id, branch_id=None,
                         query=None, **kwargs):
        payload = original_retrieve(
            conn, notebook_id=notebook_id, principal_id=principal_id,
            branch_id=branch_id, query=query, **kwargs)
        allowed = {str(row["passage_id"]) for row in conn.execute(
            "SELECT p.passage_id FROM passages p JOIN source_versions v "
            "ON v.notebook_id = p.notebook_id AND v.source_id = p.source_id "
            "AND v.source_revision = p.source_revision "
            "WHERE p.notebook_id = %s AND v.rights <> 'restricted' "
            "AND p.deleted_at IS NULL",
            (notebook_id,)).fetchall()}
        kept = [item for item in payload["items"]
                if item["kind"] != "passage" or item["item_id"] in allowed]
        return {**payload, "items": kept,
                "counts": {**payload["counts"], "returned": len(kept)}}

    monkeypatch.setattr(search_module, "retrieve", rank_then_filter)
    # The route holds its own reference (`from ..retrieval.search import retrieve`),
    # so a reversion that only patched the module would leave the endpoint intact
    # and this test would pass in both states.
    from axiom.api import routes_sources
    monkeypatch.setattr(routes_sources, "retrieve", rank_then_filter)

    weakened = _search(owner, notebook_id, q="settlement", branch=branch_id)
    assert weakened["counts"]["lexical_matches"] == 2, (
        "with the scope predicate removed the revoked passage must be counted; the "
        f"count read {weakened['counts']['lexical_matches']}, so this assertion is "
        "not being derived from the filter the test reverted")
    assert weakened["counts"]["scope_passages"] == 2, (
        "and the denominator must grow too, which is the defect a rows-only test "
        "would miss entirely")
    assert str(revoked_row["passage_id"]) not in _ids(weakened), (
        "the Python pass still hides the row — which is precisely why the count, "
        "not the row list, is the assertion that catches this")
    assert weakened["counts"]["returned"] == 1
    assert weakened["counts"]["returned"] < weakened["counts"]["lexical_matches"], (
        "the top-k shrank silently: more matched than were returned, with nothing "
        "in the payload saying so")

    # Restoring the predicate restores the number; the module is not left broken.
    monkeypatch.setattr(search_module, "_SCOPE", original_scope)
    monkeypatch.setattr(search_module, "_LIFECYCLE_CURRENT", original_lifecycle)
    monkeypatch.setattr(search_module, "retrieve", original_retrieve)
    monkeypatch.setattr(routes_sources, "retrieve", original_retrieve)
    restored = _search(owner, notebook_id, q="settlement", branch=branch_id)
    assert restored["counts"]["lexical_matches"] == 1
    assert restored["counts"]["scope_passages"] == 1
    assert str(gold_row["passage_id"]) in _ids(restored)


# --------------------------------------------------------------------------
# 13. Branch isolation on a forked branch
# --------------------------------------------------------------------------

def test_a_sibling_branch_does_not_leak_its_own_evidence(notebook, owner, db):
    """A fork is a different reading, so its argument is its own.

    The parent cites the Ontario passage; the fork cites the European one. Scoped to
    either branch, only that branch's cited passage is material — the other is
    another branch's argument and must not appear. Unscoped (the whole library) both
    appear once, because the library is shared and only the *argument* is branched.
    This is the documented trade-off in `retrieval/search.py`, asserted so a later
    change to it is a decision rather than a drift.

    The fixture also records a real property of this codebase: forking copies object
    versions and placements but not `claim_evidence` rows, so the fork starts with
    no evidence links and gains only the ones attached in it. That is why the fork
    does not see the parent's citation here — not because the filter hides it, but
    because the row does not exist in that branch.
    """
    notebook_id, branch_id = notebook
    gold = _ingest(db, notebook_id, key="S-GOLD", title="Ontario rule", body=GOLD)
    eu = _ingest(db, notebook_id, key="S-EU", title="European rule", body=EU)
    gold_row = _passage_of(db, notebook_id, gold.source_id, "eleven days")
    eu_row = _passage_of(db, notebook_id, eu.source_id, "thirty days")

    parent_claim = _node(owner, notebook_id, branch_id, title="Parent claim")
    _attach(owner, notebook_id, branch_id, parent_claim, [{
        "source_version_id": str(gold.source_id),
        "passage_id": str(gold_row["passage_id"]), "stance": "supports"}])

    with db.connection() as conn:
        head = conn.execute("SELECT head_seq FROM notebooks WHERE notebook_id = %s",
                            (notebook_id,)).fetchone()["head_seq"]
    fork_id = str(uuid4())
    forked = owner.client.post(
        f"/v1/notebooks/{notebook_id}/branches",
        json={"branch_id": branch_id, "new_branch_id": fork_id,
              "name": "dissent fork", "base_seq": int(head),
              "command_id": str(uuid4())},
        headers=owner.headers)
    assert forked.status_code == 200, forked.text

    # The fork keeps the claim (it inherited the object version) and cites the
    # European passage as dissent.
    fork_claim = next(
        node for node in owner.snapshot(notebook_id)["branches"]
        if node["branch"]["branch_id"] == fork_id
        for node in node["nodes"] if node["node_id"] == parent_claim)
    assert fork_claim["node_id"] == parent_claim, (
        "the fork must inherit the claim object, or this test proves nothing")
    _attach(owner, notebook_id, fork_id, parent_claim, [{
        "source_version_id": str(eu.source_id),
        "passage_id": str(eu_row["passage_id"]), "stance": "contradicts"}])

    in_parent = _search(owner, notebook_id, q="settlement", branch=branch_id,
                        limit=10)
    assert str(gold_row["passage_id"]) in _ids(in_parent)
    assert str(eu_row["passage_id"]) not in _ids(in_parent), (
        "a passage only the sibling branch cites must not appear in this branch")

    in_fork = _search(owner, notebook_id, q="settlement", branch=fork_id, limit=10)
    assert str(eu_row["passage_id"]) in _ids(in_fork), (
        "the fork cites it, so it is the fork's own material")
    assert str(gold_row["passage_id"]) not in _ids(in_fork), (
        "the fork has no claim_evidence row for the Ontario passage, so it is not "
        "this branch's material either — the filter applies symmetrically")

    whole_library = _search(owner, notebook_id, q="settlement", limit=10)
    assert {str(gold_row["passage_id"]), str(eu_row["passage_id"])} <= _ids(
        whole_library), "an unscoped search is the whole notebook's library"


# --------------------------------------------------------------------------
# 14. The indexes the scope predicate needs are the ones it uses
# --------------------------------------------------------------------------

def test_the_scope_predicates_have_indexes_they_can_actually_use(notebook, owner, db):
    """The migration's claim, checked against the planner rather than the file.

    `008_retrieval_scope.sql` says the branch filter and the edge endpoint probe are
    index-backed. A migration that created an index with a slightly different
    expression would still pass a "does the index exist" check and still be a
    sequential scan, so this asserts the shapes the queries actually need: an
    index on `claim_evidence (notebook_id, passage_id, ...)` and a partial
    expression index on each edge endpoint.
    """
    notebook_id, branch_id = notebook
    agrees = db_rows(
        db.url,
        "SELECT indexname, indexdef FROM pg_indexes "
        "WHERE schemaname = 'public' AND tablename IN "
        "('claim_evidence', 'object_versions')")

    by_name = {row["indexname"]: row["indexdef"] for row in agrees}
    assert "claim_evidence_passage_idx" in by_name
    passage_index = by_name["claim_evidence_passage_idx"]
    assert "(notebook_id, passage_id, branch_id)" in passage_index, passage_index

    for name, column in (("object_versions_edge_from_idx", "from_node_id"),
                         ("object_versions_edge_to_idx", "to_node_id")):
        assert name in by_name, f"{name} is missing; traversal would scan"
        definition = by_name[name]
        assert column in definition, definition
        assert "object_kind = 'edge'" in definition, (
            "the endpoint index must be partial on edges, or it indexes every "
            f"node version for nothing: {definition}")

    assert "object_versions_recorded_idx" in by_name

    # The branch filter's probe is a real index scan, not a scan of the table.
    with db.connection() as conn:
        plan = conn.execute(
            """EXPLAIN (FORMAT JSON)
               SELECT 1 FROM claim_evidence
                WHERE notebook_id = %s AND passage_id = %s AND branch_id = %s""",
            (notebook_id, uuid4(), branch_id)).fetchall()
    text = json.dumps(plan, default=str)
    assert "claim_evidence_passage_idx" in text, (
        "the branch filter's correlated probe does not use the index this ticket "
        f"added; plan was {text}")


# --------------------------------------------------------------------------
# 15. The documented limit on a sequence cut is real, and stated
# --------------------------------------------------------------------------

def test_a_sequence_cut_does_not_pretend_to_order_evidence_links(notebook, owner, db):
    """The one cut this schema cannot make exactly, asserted so it stays honest.

    `claim_evidence` records `created_at` and no commit sequence, so a sequence cut
    can order object versions but not the links. Rather than guessing, the service
    documents that only a timestamp cut orders links, and this test pins both halves
    of that: an attachment made after an `as_of_seq` cut is *still* followed (the
    limit is real, not hidden), while an attachment made after an `as_of` cut is not
    (the timestamp path genuinely filters). A future migration that adds a sequence
    to `claim_evidence` will make the first assertion fail, which is the signal to
    tighten it — not a silent behaviour change.
    """
    notebook_id, branch_id = notebook
    gold = _ingest(db, notebook_id, key="S-GOLD", title="Ontario rule", body=GOLD)
    gold_row = _passage_of(db, notebook_id, gold.source_id, "eleven days")
    claim = _node(owner, notebook_id, branch_id, title="Claim about settlement")

    with db.connection() as conn:
        head = conn.execute("SELECT head_seq FROM notebooks WHERE notebook_id = %s",
                            (notebook_id,)).fetchone()["head_seq"]
        # The claim's own commit time: after the claim exists, before the link does.
        # Using `now()` here instead would cut before the seed itself and the test
        # would pass for the wrong reason — a 404, not a filtered link.
        pad = conn.execute(
            "SELECT recorded_at FROM object_versions WHERE notebook_id = %s "
            "AND object_id = %s ORDER BY revision DESC LIMIT 1",
            (notebook_id, claim)).fetchone()["recorded_at"]

    _attach(owner, notebook_id, branch_id, claim, [{
        "source_version_id": str(gold.source_id),
        "passage_id": str(gold_row["passage_id"]), "stance": "supports"}])
    with db.connection() as conn:
        link_time = conn.execute(
            "SELECT created_at FROM claim_evidence WHERE notebook_id = %s "
            "AND claim_id = %s", (notebook_id, claim)).fetchone()["created_at"]
    assert link_time > pad, (
        "the fixture needs the link to be created strictly after the cut, or the "
        "timestamp assertion would hold for the wrong reason")

    # A sequence cut taken *before* the attach still follows the link: the limit.
    with db.connection() as conn:
        seq_cut = retrieve(conn, notebook_id=UUID(notebook_id),
                           principal_id=UUID(owner.user_id),
                           branch_id=UUID(branch_id), seed_node_id=UUID(claim),
                           as_of_seq=int(head))
    assert str(gold_row["passage_id"]) in {item["item_id"] for item in seq_cut["items"]}, (
        "claim_evidence carries no commit sequence, so a sequence cut cannot order "
        "it; if this ever fails, the schema gained a sequence and retrieval should "
        "use it")

    # A timestamp cut taken before the attach does not: the filter is real.
    with db.connection() as conn:
        time_cut = retrieve(conn, notebook_id=UUID(notebook_id),
                            principal_id=UUID(owner.user_id),
                            branch_id=UUID(branch_id), seed_node_id=UUID(claim),
                            as_of=pad)
    assert str(gold_row["passage_id"]) not in {
        item["item_id"] for item in time_cut["items"]}, (
        "a link created after the timestamp cut must not be followed")
    assert time_cut["status"] == "empty_no_neighbours"
