"""Scoped retrieval: lexical passages, and the typed graph around a selected node.

The lexical index is not new — `003_sources.sql` already stores
`passages.search_vector` with a GIN index, and `research/passage_search.py` already
ranks with `websearch_to_tsquery`. What this module adds is the part that is
dangerous when absent: **scope**, and **traversal**.

Four filters, and every one of them is a SQL predicate in the same statement that
computes the rank. That is the point of the ticket, not a style preference. A
post-ranking Python filter produces three specific lies:

* the match count is computed over rows the caller may not see, so a revoked
  source inflates it;
* `ts_headline` builds a snippet from text that was never filtered, so revoked
  words can be rendered as evidence;
* `LIMIT k` is applied before the filter, so the answer quietly returns fewer than
  k rows and reports nothing missing.

So the predicate block below is used by the count query *and* the hit query *and*
every graph lookup, and the rank is computed by the statement that applies it.
`ts_headline` runs in the select list of that same statement, so it can only ever
see rows that already passed the scope.

What each filter means here
---------------------------

**Workspace / permission.** `notebook_access` (001_core.sql) maps user → notebook
with `revoked_at`. The predicate requires a live grant for the *requesting user*.
The route also calls `require_notebook`, so a stranger gets a uniform 404; this
predicate is the second line, and a test calls the service directly with a
non-member to prove the SQL refuses on its own.

**Branch.** Passages are notebook-scoped in this schema: a source is imported into
a notebook, not into a branch, and `passages` carries no `branch_id`. Branching is
a fact about the *graph* and about *evidence links* (`claim_evidence.branch_id`),
so the filter is applied where the fact lives:

* traversal reads the nodes, edges, placements and evidence rows of the requested
  branch only. The same claim id in a sibling branch is a different revision with
  different support; following the sibling's rows would answer a question nobody
  asked.
* a lexical hit is admitted only when this branch holds it as evidence, or when no
  branch holds it at all. A passage a sibling has drawn into its argument is that
  branch's material, and it does not leak into this branch's results.

That rule costs something, and the cost is stated rather than hidden: a fork that
cites a library passage removes it from the parent branch's *scoped* search until
the parent cites it too. The alternative — treating every branch as the whole
library — is the leak the ticket names, and between the two this one fails closed.
Search without a branch for the whole notebook's library.

**As-of.** Two cuts, both optional:

* `as_of` (a timestamp) excludes a revision captured after the cut and — the part
  that makes history readable — a revision superseded *after* the cut.
  `lifecycle_changed_at` is the stored fact saying when the supersede happened, so
  at a cut before it the older revision was still the current one. Deletion has no
  history either: a tombstoned source is excluded at every cut. Rights carry no
  history in this schema, so a revoked source is excluded at every cut too; showing
  text after a licence lapsed would be worse than an incomplete past.
* `as_of_seq` (a notebook sequence) excludes claim revisions, edges and placements
  committed after it. When only `as_of` is given, the object cut is derived from the
  newest commit recorded at or before it, and every row also filters
  `recorded_at <= as_of`, so a clock that ran backwards cannot smuggle a later
  commit into an earlier answer. A sequence cut does not constrain evidence *links*:
  `claim_evidence` carries `created_at` and no sequence, so only a timestamp cut can
  order it. That limit is stated rather than papered over — a caller who needs an
  exact link cut must pass `as_of`.

**Lifecycle.** `superseded` never appears in a current query: the same fact twice,
in different words, is not two pieces of evidence. `unavailable` does appear,
because we still hold an intact capture — but it is marked and counted, so a reader
is never told that a source we can read is absent. Retrieval answers "what does this
notebook currently say"; `resolve_passage` is where a *pinned* citation to a
superseded revision is still resolved.

What is new
-----------

**Typed traversal.** From a selected claim or workflow node, follow two edge types
and nothing else: graph edges (node → neighbour, carrying their `relation`) and
claim → evidence links (carrying their `stance`). Depth and node count are capped,
so termination is a property of the design rather than of the data. Both caps are
reported in the result, so a truncated neighbourhood is visible instead of being
mistaken for a complete one.

**Mixed-path provenance.** Every item says how it was reached: `via` separates a
lexical hit from a graph find, `match_reason` names the hop type, and `path` is the
sequence of typed hops from the seed. A result reached by walking an edge cannot be
confused with one that matched the query.

**A context budget.** The returned text is capped in characters, per item and
overall. Truncation is always explicit — per item (`text_truncated`), in the budget
block (`truncated`, `dropped`), and in the notes — because a silently shortened
answer reads as a complete one.

**An empty-result route that says why.** `status` distinguishes

* `empty_unsearchable` — the query held no searchable terms, so nothing was asked;
* `empty_no_evidence` — there is no evidence in this scope at this cut to search;
* `empty_no_match` — the scope holds evidence and none of it matches;
* `empty_no_neighbours` — the selected node exists and has nothing around it.

`counts.scope_passages` is what makes the first two provable instead of asserted:
zero matches over a non-empty scope is a finding, zero matches over an empty scope
is not.
"""

from __future__ import annotations

import re
from datetime import datetime
from typing import Any
from uuid import UUID

from psycopg import Connection

from ..domain.errors import invalid_operation, not_found

SCHEMA_VERSION = 1

DEFAULT_LIMIT = 8
MAX_LIMIT = 40
DEFAULT_CONTEXT_BUDGET_CHARS = 4000
MAX_CONTEXT_BUDGET_CHARS = 20000
DEFAULT_MAX_DEPTH = 2
MAX_DEPTH_CEILING = 4
DEFAULT_MAX_NODES = 12
MAX_NODES_CEILING = 48
DEFAULT_MAX_ITEM_CHARS = 600
MIN_ITEM_CHARS = 80
SNIPPET_MAX_WORDS = 40
SNIPPET_MIN_WORDS = 12
MAX_GRAPH_PASSAGES = 40
MAX_QUERY_CHARS = 400

#: "No cut". The largest sequence the contract allows is 2**53-1, so this can never
#: collide with a real commit.
NO_CUT = 2**62

MATCH_REASONS = (
    "lexical_terms",
    "neighbour_relation",
    "evidence_supports",
    "evidence_contradicts",
    "evidence_context",
)

STATUSES = (
    "ok",
    "empty_no_match",
    "empty_no_evidence",
    "empty_unsearchable",
    "empty_no_neighbours",
)

# The markers `ts_headline` wraps around a matched word. Deliberately improbable in
# prose, so a source cannot fabricate a match by containing the marker itself.
_MARK_START = "\u27e6"
_MARK_END = "\u27e7"
_HEADLINE_OPTIONS = (
    f"StartSel={_MARK_START},StopSel={_MARK_END},"
    f"MaxWords={SNIPPET_MAX_WORDS},MinWords={SNIPPET_MIN_WORDS},"
    "MaxFragments=1,FragmentDelimiter=\u2026 "
)

_CLAIM_TYPES = ("claim", "argument", "evidence")

# --------------------------------------------------------------------------
# The scope predicate: one block, used by every query in this module
# --------------------------------------------------------------------------
#
# The only interpolated fragments are the literal predicate variants chosen by
# `_scope_sql`; ids, timestamps, query text and every limit are bound parameters.
_SCOPE = """
      p.notebook_id = %(notebook)s
  AND p.deleted_at IS NULL
  AND v.deleted_at IS NULL
  AND s.deleted_at IS NULL
  AND v.rights <> 'restricted'
  AND EXISTS (SELECT 1 FROM notebook_access na
               WHERE na.notebook_id = p.notebook_id
                 AND na.user_id = %(principal)s
                 AND na.revoked_at IS NULL)
  {lifecycle}
  {branch}
"""

_LIFECYCLE_CURRENT = "AND v.lifecycle IN ('active', 'unavailable')"

# At a cut, a revision superseded *before* the cut is the replacement and is
# excluded; one superseded *after* the cut was still current then, so it stays.
_LIFECYCLE_AS_OF = """AND v.captured_at <= %(as_of)s
  AND NOT (v.lifecycle = 'superseded' AND v.lifecycle_changed_at <= %(as_of)s)"""

_BRANCH_SCOPED = """
  AND (
        EXISTS (SELECT 1 FROM claim_evidence bce
                 WHERE bce.notebook_id = p.notebook_id
                   AND bce.branch_id = %(branch)s
                   AND bce.passage_id = p.passage_id)
     OR NOT EXISTS (SELECT 1 FROM claim_evidence ace
                     WHERE ace.notebook_id = p.notebook_id
                       AND ace.passage_id = p.passage_id)
      )
"""

_BRANCH_ANY = ""

_PASSAGE_JOINS = """
       FROM passages p
       JOIN source_versions v
         ON v.notebook_id = p.notebook_id AND v.source_id = p.source_id
        AND v.source_revision = p.source_revision
       JOIN sources s
         ON s.notebook_id = p.notebook_id AND s.source_id = p.source_id
"""

_PASSAGE_COLUMNS = """
       p.passage_id, p.source_id, p.source_revision, p.body, p.locator,
       p.char_start, p.char_end,
       v.title, v.origin, v.rights, v.synthetic, v.jurisdiction, v.lifecycle,
       v.captured_at
"""


def _iso(value: Any) -> str | None:
    if value is None:
        return None
    return value.isoformat().replace("+00:00", "Z")


def _scope_sql(*, scoped_branch: bool, as_of: datetime | None) -> str:
    return _SCOPE.format(
        lifecycle=_LIFECYCLE_AS_OF if as_of is not None else _LIFECYCLE_CURRENT,
        branch=_BRANCH_SCOPED if scoped_branch else _BRANCH_ANY,
    )


def _params(*, notebook_id: UUID, principal: UUID, branch_id: UUID | None,
            as_of: datetime | None) -> dict[str, Any]:
    return {"notebook": notebook_id, "principal": principal,
            "branch": branch_id, "as_of": as_of}


# --------------------------------------------------------------------------
# Validation
# --------------------------------------------------------------------------

def _bounded(name: str, value: int, low: int, high: int) -> int:
    if not isinstance(value, int) or isinstance(value, bool):
        raise invalid_operation(f"{name} must be an integer")
    if value < low or value > high:
        raise invalid_operation(f"{name} must be between {low} and {high}")
    return value


def _clean_query(text: str | None) -> str | None:
    if text is None:
        return None
    cleaned = " ".join(str(text).split())
    if not cleaned:
        return None
    if len(cleaned) > MAX_QUERY_CHARS:
        raise invalid_operation(
            f"a retrieval query is at most {MAX_QUERY_CHARS} characters")
    return cleaned


# --------------------------------------------------------------------------
# The lexical lane
# --------------------------------------------------------------------------

def _lexical_terms(conn: Connection, text: str) -> int:
    """How many lexemes the query holds after stop-word removal.

    `websearch_to_tsquery` never fails on input; for "the of and" it returns the
    empty query, and `@@` against an empty query is false for every row. Without
    this count, "your question contained no searchable words" would be
    indistinguishable from "this notebook says nothing about it".
    """
    row = conn.execute(
        "SELECT numnode(websearch_to_tsquery('english', %(text)s)) AS n",
        {"text": text},
    ).fetchone()
    return int(row["n"])


def _scope_passages(conn: Connection, *, notebook_id: UUID, principal: UUID,
                    branch_id: UUID | None, as_of: datetime | None) -> int:
    """How many passages exist in this scope at all: the denominator of a search."""
    row = conn.execute(
        f"SELECT count(*) AS n {_PASSAGE_JOINS} WHERE "
        + _scope_sql(scoped_branch=branch_id is not None, as_of=as_of),
        _params(notebook_id=notebook_id, principal=principal, branch_id=branch_id,
                as_of=as_of),
    ).fetchone()
    return int(row["n"])


def _lexical_hits(conn: Connection, *, notebook_id: UUID, principal: UUID,
                  branch_id: UUID | None, as_of: datetime | None, text: str,
                  limit: int) -> list[dict[str, Any]]:
    """Ranked hits, filtered and counted by the statement that ranks them.

    The rank flag is `32` (normalisation 32 = rank/(rank+1)), not the default `0`.
    `ts_rank_cd` grows with the *length* of the passage, so the raw score ranks a
    long passage above a short one that contains the same terms more densely. The
    normalization makes the score comparable across passage lengths, which is what
    a reader expects from "which passage matches best". Passage lengths come from
    `section_chunks` (~600 tokens) or an importer's own anchors, so the two can
    differ by an order of magnitude within one notebook.
    """
    rows = conn.execute(
        f"""
        WITH q AS (SELECT websearch_to_tsquery('english', %(text)s) AS tsq)
        SELECT {_PASSAGE_COLUMNS},
               ts_rank_cd(p.search_vector, q.tsq, 32) AS score,
               ts_headline('english', p.body, q.tsq, %(headline)s) AS headline,
               count(*) OVER () AS matched_total
        {_PASSAGE_JOINS}
        CROSS JOIN q
        WHERE {_scope_sql(scoped_branch=branch_id is not None, as_of=as_of)}
          AND p.search_vector @@ q.tsq
        ORDER BY score DESC, p.passage_id
        LIMIT %(limit)s
        """,
        {**_params(notebook_id=notebook_id, principal=principal,
                   branch_id=branch_id, as_of=as_of),
         "text": text, "headline": _HEADLINE_OPTIONS, "limit": limit},
    ).fetchall()
    return [dict(row) for row in rows]


def _split_headline(headline: str | None, body: str) -> tuple[str, list[str]]:
    """Turn `ts_headline`'s marked text into a snippet and the words it matched.

    The terms come from what PostgreSQL actually matched, not from a
    `term in body.lower()` guess, so a hit cannot claim a term it did not use.
    """
    if not headline:
        return body, []
    terms: list[str] = []
    for found in re.findall(f"{_MARK_START}(.+?){_MARK_END}", headline):
        word = found.strip().strip(".,;:!?()[]\"'\u2014").lower()
        if word and word not in terms:
            terms.append(word)
    snippet = headline.replace(_MARK_START, "").replace(_MARK_END, "").strip()
    return snippet or body, terms


# --------------------------------------------------------------------------
# The graph lane
# --------------------------------------------------------------------------

def _object_cut(conn: Connection, *, notebook_id: UUID, as_of: datetime | None,
                as_of_seq: int | None) -> int:
    """The sequence a graph read is cut at.

    `as_of_seq` is exact. A timestamp is not a sequence, so the cut is the newest
    commit recorded at or before it; every query also filters `recorded_at`, so a
    clock that ran backwards cannot pull a later commit into an earlier answer.
    """
    if as_of_seq is not None:
        return int(as_of_seq)
    if as_of is None:
        return NO_CUT
    row = conn.execute(
        """SELECT coalesce(max(committed_seq), 0) AS seq
           FROM object_versions
           WHERE notebook_id = %s AND recorded_at <= %s""",
        (notebook_id, as_of),
    ).fetchone()
    return int(row["seq"])


def _live_nodes(conn: Connection, *, notebook_id: UUID, branch_id: UUID,
                cut_seq: int, as_of: datetime | None,
                ids: list[UUID]) -> list[dict[str, Any]]:
    """The live version of each node in one branch, as of the cut.

    Presence comes from the placement history rather than `object_heads`, for the
    reason M3.1 moved it there: the head describes today, and a tombstone written
    after the cut must not hide the object from the cut.
    """
    if not ids:
        return []
    row_filter = " AND v.recorded_at <= %(as_of)s" if as_of is not None else ""
    rows = conn.execute(
        f"""
        SELECT DISTINCT ON (v.object_id)
               v.object_id, v.object_kind, v.revision, v.data, v.epistemic_status,
               v.committed_seq, v.recorded_at
        FROM object_versions v
        JOIN (SELECT DISTINCT ON (object_id) object_id, tombstoned
                FROM object_placements
               WHERE notebook_id = %(notebook)s
                 AND branch_id = %(branch)s
                 AND placement_seq <= %(cut)s
               ORDER BY object_id, placement_seq DESC) pl
          ON pl.object_id = v.object_id
        WHERE v.notebook_id = %(notebook)s
          AND v.branch_id = %(branch)s
          AND v.object_kind = 'node'
          AND v.object_id = ANY(%(ids)s)
          AND v.committed_seq <= %(cut)s
          AND pl.tombstoned = false
          {row_filter}
        ORDER BY v.object_id, v.committed_seq DESC
        """,
        {"notebook": notebook_id, "branch": branch_id, "cut": cut_seq,
         "ids": ids, "as_of": as_of},
    ).fetchall()
    return [dict(row) for row in rows]


def _incident_edges(conn: Connection, *, notebook_id: UUID, branch_id: UUID,
                    cut_seq: int, as_of: datetime | None,
                    frontier: list[UUID]) -> list[dict[str, Any]]:
    """Live edges with at least one endpoint in the frontier, at the cut."""
    if not frontier:
        return []
    row_filter = " AND v.recorded_at <= %(as_of)s" if as_of is not None else ""
    rows = conn.execute(
        f"""
        SELECT DISTINCT ON (v.object_id)
               v.object_id, v.revision, v.data, v.epistemic_status
        FROM object_versions v
        JOIN (SELECT DISTINCT ON (object_id) object_id, tombstoned
                FROM object_placements
               WHERE notebook_id = %(notebook)s
                 AND branch_id = %(branch)s
                 AND placement_seq <= %(cut)s
               ORDER BY object_id, placement_seq DESC) pl
          ON pl.object_id = v.object_id
        WHERE v.notebook_id = %(notebook)s
          AND v.branch_id = %(branch)s
          AND v.object_kind = 'edge'
          AND v.committed_seq <= %(cut)s
          AND pl.tombstoned = false
          {row_filter}
          AND ((v.data->>'from_node_id')::uuid = ANY(%(frontier)s)
            OR (v.data->>'to_node_id')::uuid = ANY(%(frontier)s))
        ORDER BY v.object_id, v.committed_seq DESC
        """,
        {"notebook": notebook_id, "branch": branch_id, "cut": cut_seq,
         "frontier": frontier, "as_of": as_of},
    ).fetchall()
    return [dict(row) for row in rows]


def _evidence_links(conn: Connection, *, notebook_id: UUID, branch_id: UUID,
                    claim_id: UUID, revision: int,
                    as_of: datetime | None) -> dict[str, str]:
    """The evidence links a claim revision carries: passage id → stance.

    A link can live in the revision's own `citations` (written by `create_node` or
    `edit_node`) or in `claim_evidence` (the explicit attach step). Reading only one
    store would miss half the support; reading `claim_evidence` without branch and
    revision would follow a sibling branch's argument.
    """
    created = " AND created_at <= %(as_of)s" if as_of is not None else ""
    rows = conn.execute(
        f"""
        SELECT passage_id, stance
        FROM claim_evidence
        WHERE notebook_id = %(notebook)s
          AND branch_id = %(branch)s
          AND claim_id = %(claim)s
          AND claim_revision = %(revision)s
          {created}
        """,
        {"notebook": notebook_id, "branch": branch_id, "claim": claim_id,
         "revision": revision, "as_of": as_of},
    ).fetchall()
    return {str(row["passage_id"]): str(row["stance"]) for row in rows}


def _passages_by_id(conn: Connection, *, notebook_id: UUID, principal: UUID,
                    branch_id: UUID | None, as_of: datetime | None,
                    passage_ids: list[UUID]) -> dict[str, dict[str, Any]]:
    """Passages by id, through the same scope predicate as the lexical lane.

    A graph hop is not a permission: a passage reached by walking an edge is
    admitted only if it also passes workspace, rights, lifecycle, as-of and branch.
    """
    if not passage_ids:
        return {}
    rows = conn.execute(
        f"""SELECT {_PASSAGE_COLUMNS}
            {_PASSAGE_JOINS}
            WHERE {_scope_sql(scoped_branch=branch_id is not None, as_of=as_of)}
              AND p.passage_id = ANY(%(passage_ids)s)""",
        {**_params(notebook_id=notebook_id, principal=principal,
                   branch_id=branch_id, as_of=as_of),
         "passage_ids": passage_ids},
    ).fetchall()
    return {str(row["passage_id"]): dict(row) for row in rows}


def _traverse(conn: Connection, *, notebook_id: UUID, branch_id: UUID,
              cut_seq: int, as_of: datetime | None, seed_id: UUID,
              max_depth: int, max_nodes: int) -> dict[str, Any]:
    """Breadth-first walk over graph edges, capped in depth and in node count.

    The caps are what make termination a property of the design rather than of the
    data: at most `max_depth` levels, at most `max_nodes` distinct nodes, and each
    level's frontier deduplicated against what is already known, so a cycle cannot
    re-enter the queue.
    """
    seed_key = str(seed_id)
    depth_of: dict[str, int] = {seed_key: 0}
    parent: dict[str, tuple[str, str]] = {}
    edges: dict[str, dict[str, Any]] = {}
    frontier: list[UUID] = [seed_id]
    depth_reached = 0
    refused = 0

    for depth in range(1, max_depth + 1):
        if not frontier:
            break
        frontier_keys = {str(node) for node in frontier}
        rows = _incident_edges(conn, notebook_id=notebook_id, branch_id=branch_id,
                               cut_seq=cut_seq, as_of=as_of, frontier=frontier)
        next_frontier: list[UUID] = []
        for row in rows:
            edge_id = str(row["object_id"])
            if edge_id in edges:
                continue
            data = row["data"] or {}
            try:
                from_id = UUID(str(data.get("from_node_id")))
                to_id = UUID(str(data.get("to_node_id")))
            except (ValueError, TypeError):
                # An edge row that does not name two nodes is not traversable.
                continue
            if str(from_id) in frontier_keys:
                near, far = from_id, to_id
            elif str(to_id) in frontier_keys:
                near, far = to_id, from_id
            else:
                continue
            edges[edge_id] = {**row, "from_id": from_id, "to_id": to_id,
                              "near": near, "far": far, "depth": depth}
            far_key = str(far)
            if far_key in depth_of:
                continue
            if len(depth_of) >= max_nodes:
                refused += 1
                continue
            depth_of[far_key] = depth
            parent[far_key] = (str(near), edge_id)
            next_frontier.append(far)
        if rows:
            depth_reached = depth
        frontier = next_frontier

    capped = refused > 0 or bool(frontier)
    nodes = {str(row["object_id"]): row for row in _live_nodes(
        conn, notebook_id=notebook_id, branch_id=branch_id, cut_seq=cut_seq,
        as_of=as_of, ids=[UUID(key) for key in depth_of])}
    return {
        "nodes": nodes,
        "edges": edges,
        "depth_of": depth_of,
        "parent": parent,
        "visited": len(depth_of),
        "edges_followed": len(edges),
        "refused": refused,
        "depth_reached": depth_reached,
        "capped": capped,
        "max_depth": max_depth,
        "max_nodes": max_nodes,
    }


def _title_of(walk: dict[str, Any], node_key: str) -> str | None:
    row = walk["nodes"].get(node_key)
    return None if row is None else (row["data"] or {}).get("title")


def _path_to(walk: dict[str, Any], node_key: str) -> list[dict[str, Any]]:
    """The typed hops from the seed to one node, as the walk that was taken.

    Built from the parent chain rather than reconstructed from ids, so the path
    names the edge that was actually followed at each level.
    """
    hops: list[dict[str, Any]] = []
    cursor = node_key
    while cursor in walk["parent"]:
        parent_key, edge_id = walk["parent"][cursor]
        edge = walk["edges"][edge_id]
        relation = str((edge["data"] or {}).get("relation") or "related")
        hops.append({"kind": "node", "id": cursor, "relation": None,
                     "title": _title_of(walk, cursor)})
        hops.append({"kind": "edge", "id": edge_id, "relation": relation,
                     "title": None})
        cursor = parent_key
    hops.append({"kind": "node", "id": cursor, "relation": None,
                 "title": _title_of(walk, cursor)})
    hops.reverse()
    return hops


# --------------------------------------------------------------------------
# Budget
# --------------------------------------------------------------------------

def _clip(text: str, limit: int) -> str:
    if limit <= 1:
        return "\u2026"
    return text[: limit - 1].rstrip() + "\u2026"


def _apply_budget(items: list[dict[str, Any]], *, budget_chars: int,
                  max_item_chars: int) -> tuple[list[dict[str, Any]],
                                                dict[str, Any]]:
    """Cap each item's text, then stop when the whole answer would exceed budget.

    Two different shortenings are kept apart, because they mean different things:
    a *snippet* is a deliberate excerpt of a longer passage (the passage id and
    char span still name the whole text), while a *budget clip* means this answer
    is missing something it was asked for. Only the second sets
    `budget.truncated`; both set the item's own `text_truncated`, so a reader can
    always tell that what they see is not all of it.
    """
    kept: list[dict[str, Any]] = []
    used = 0
    dropped = 0
    clipped = 0
    for item in items:
        text = item["text"] or ""
        basis = item.get("text_basis") or "full"
        if len(text) > max_item_chars:
            text = _clip(text, max_item_chars)
            basis, clipped = "budget_clip", clipped + 1
        remaining = budget_chars - used
        if remaining <= 0:
            dropped += 1
            continue
        if len(text) > remaining:
            if kept:
                dropped += 1
                continue
            # The first item alone exceeds the budget: show a shortened version
            # rather than an empty answer to a question that did match.
            text = _clip(text, remaining)
            basis, clipped = "budget_clip", clipped + 1
        used += len(text)
        kept.append({**item, "text": text, "text_basis": basis,
                     "text_truncated": basis != "full"})
    return kept, {
        "chars": budget_chars,
        "used_chars": used,
        "max_item_chars": max_item_chars,
        "truncated": dropped > 0 or clipped > 0,
        "dropped": dropped,
        "clipped": clipped,
        "excerpted": sum(1 for item in kept if item["text_basis"] == "snippet"),
    }


# --------------------------------------------------------------------------
# Item shapes
# --------------------------------------------------------------------------

def _passage_item(row: dict[str, Any], *, via: str, reason: str,
                  terms: list[str], score: float | None, depth: int,
                  path: list[dict[str, Any]], relation: str | None = None,
                  text: str | None = None) -> dict[str, Any]:
    body = row["body"]
    shown = body if text is None else text
    return {
        "kind": "passage",
        "item_id": str(row["passage_id"]),
        "via": via,
        "match_reason": reason,
        "match_terms": terms,
        "relation": relation,
        "score": score,
        "depth": depth,
        "path": path,
        "text": shown,
        # `snippet` is a deliberate excerpt: the passage id and its char span
        # still name the whole text, so it is not a loss due to the budget.
        "text_basis": "full" if shown == body else "snippet",
        "text_truncated": shown != body,
        "lifecycle": row["lifecycle"],
        "warning": "source_unavailable" if row["lifecycle"] == "unavailable" else None,
        "passage": {
            "passage_id": str(row["passage_id"]),
            "source_id": str(row["source_id"]),
            "source_revision": row["source_revision"],
            "title": row["title"],
            "origin": row["origin"],
            "locator": row["locator"],
            "char_start": row["char_start"],
            "char_end": row["char_end"],
            "rights": row["rights"],
            "synthetic": row["synthetic"],
            "jurisdiction": row["jurisdiction"],
        },
        "node": None,
        "edge": None,
    }


def _node_item(row: dict[str, Any], *, reason: str, depth: int,
               relation: str | None, path: list[dict[str, Any]]) -> dict[str, Any]:
    data = row["data"] or {}
    title = data.get("title") or ""
    body = data.get("body") or ""
    return {
        "kind": "node",
        "item_id": str(row["object_id"]),
        "via": "graph",
        "match_reason": reason,
        "match_terms": [],
        "relation": relation,
        "score": None,
        "depth": depth,
        "path": path,
        "text": f"{title}\n\n{body}".strip() if body else title,
        "text_basis": "full",
        "text_truncated": False,
        "lifecycle": None,
        "warning": None,
        "passage": None,
        "node": {
            "node_id": str(row["object_id"]),
            "revision": row["revision"],
            "node_type": data.get("node_type"),
            "title": title,
            "epistemic_status": row["epistemic_status"],
        },
        "edge": None,
    }


def _edge_item(row: dict[str, Any], *, relation: str, depth: int,
               path: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "kind": "edge",
        "item_id": str(row["object_id"]),
        "via": "graph",
        "match_reason": "neighbour_relation",
        "match_terms": [],
        "relation": relation,
        "score": None,
        "depth": depth,
        "path": path,
        "text": relation,
        "text_basis": "full",
        "text_truncated": False,
        "lifecycle": None,
        "warning": None,
        "passage": None,
        "node": None,
        "edge": {
            "edge_id": str(row["object_id"]),
            "revision": row["revision"],
            "from_node_id": str(row["from_id"]),
            "to_node_id": str(row["to_id"]),
            "relation": relation,
            "epistemic_status": row["epistemic_status"],
        },
    }


# --------------------------------------------------------------------------
# The service
# --------------------------------------------------------------------------

def retrieve(
    conn: Connection,
    *,
    notebook_id: UUID,
    principal_id: UUID,
    branch_id: UUID | None = None,
    query: str | None = None,
    seed_node_id: UUID | None = None,
    as_of: datetime | None = None,
    as_of_seq: int | None = None,
    limit: int = DEFAULT_LIMIT,
    context_budget_chars: int = DEFAULT_CONTEXT_BUDGET_CHARS,
    max_depth: int = DEFAULT_MAX_DEPTH,
    max_nodes: int = DEFAULT_MAX_NODES,
    max_item_chars: int = DEFAULT_MAX_ITEM_CHARS,
) -> dict[str, Any]:
    """Retrieve passages and typed graph neighbours inside one enforced scope.

    Either `query`, `seed_node_id`, or both must be given. With both, the two lanes
    are merged into one list and every item keeps its own `via` and `path`, because
    a result reached by walking an edge must not look like one that matched text.
    """
    text = _clean_query(query)
    if text is None and seed_node_id is None:
        raise invalid_operation("retrieval needs a query, a selected node, or both")
    _bounded("limit", limit, 1, MAX_LIMIT)
    _bounded("context_budget_chars", context_budget_chars, MIN_ITEM_CHARS,
             MAX_CONTEXT_BUDGET_CHARS)
    _bounded("max_depth", max_depth, 1, MAX_DEPTH_CEILING)
    _bounded("max_nodes", max_nodes, 1, MAX_NODES_CEILING)
    _bounded("max_item_chars", max_item_chars, MIN_ITEM_CHARS, 4000)
    if branch_id is None and seed_node_id is not None:
        raise invalid_operation(
            "selecting a node needs a branch: a node id names a revision in one "
            "branch, and guessing the branch would answer a different question")

    cut_seq = _object_cut(conn, notebook_id=notebook_id, as_of=as_of,
                          as_of_seq=as_of_seq)

    lexical: list[dict[str, Any]] = []
    matched_total = 0
    terms_in_query = 0
    scope_passages = 0
    if text is not None:
        terms_in_query = _lexical_terms(conn, text)
        scope_passages = _scope_passages(conn, notebook_id=notebook_id,
                                         principal=principal_id,
                                         branch_id=branch_id, as_of=as_of)
        if terms_in_query:
            lexical = _lexical_hits(conn, notebook_id=notebook_id,
                                    principal=principal_id, branch_id=branch_id,
                                    as_of=as_of, text=text, limit=limit)
            if lexical:
                matched_total = int(lexical[0]["matched_total"])

    items: list[dict[str, Any]] = []
    for row in lexical:
        snippet, matched = _split_headline(row["headline"], row["body"])
        items.append(_passage_item(row, via="lexical", reason="lexical_terms",
                                   terms=matched, score=float(row["score"]),
                                   depth=0, path=[], text=snippet))

    seed_row: dict[str, Any] | None = None
    walk: dict[str, Any] | None = None
    if seed_node_id is not None and branch_id is not None:
        found = _live_nodes(conn, notebook_id=notebook_id, branch_id=branch_id,
                            cut_seq=cut_seq, as_of=as_of, ids=[seed_node_id])
        if not found:
            raise not_found(
                "no such node in this branch at this cut; a node id names a "
                "revision in one branch, and retrieval will not guess another")
        seed_row = found[0]
        walk = _traverse(conn, notebook_id=notebook_id, branch_id=branch_id,
                         cut_seq=cut_seq, as_of=as_of, seed_id=seed_node_id,
                         max_depth=max_depth, max_nodes=max_nodes)
        seed_key = str(seed_node_id)
        seed_path = [{"kind": "node", "id": seed_key, "relation": None,
                      "title": (seed_row["data"] or {}).get("title")}]

        # --- graph neighbours: one edge item and one node item per hop -----
        for edge_id in sorted(walk["edges"],
                              key=lambda key: (walk["edges"][key]["depth"], key)):
            edge = walk["edges"][edge_id]
            relation = str((edge["data"] or {}).get("relation") or "related")
            near_key, far_key = str(edge["near"]), str(edge["far"])
            path = seed_path if near_key == seed_key else _path_to(walk, near_key)
            path = path + [{"kind": "edge", "id": edge_id, "relation": relation,
                            "title": None},
                           {"kind": "node", "id": far_key, "relation": None,
                            "title": _title_of(walk, far_key)}]
            items.append(_edge_item(edge, relation=relation, depth=edge["depth"],
                                    path=path))
            far = walk["nodes"].get(far_key)
            if far is not None:
                items.append(_node_item(far, reason="neighbour_relation",
                                        depth=edge["depth"], relation=relation,
                                        path=path))

        # --- claim → evidence, for the seed and for every claim reached -----
        #
        # Keyed by (passage, stance, claim) rather than by passage alone: the same
        # passage can support one claim and contradict another, and collapsing those
        # into one label would silently drop the dissent — the one thing the evidence
        # model exists to preserve.
        wanted: dict[tuple[str, str, str], None] = {}
        for claim_key, node_row in sorted(walk["nodes"].items()):
            if (node_row["data"] or {}).get("node_type") not in _CLAIM_TYPES:
                continue
            links = _evidence_links(conn, notebook_id=notebook_id,
                                    branch_id=branch_id, claim_id=UUID(claim_key),
                                    revision=node_row["revision"], as_of=as_of)
            for citation in (node_row["data"] or {}).get("citations") or []:
                passage_id = citation.get("passage_id")
                if passage_id:
                    links.setdefault(str(passage_id),
                                     str(citation.get("stance") or "context"))
            for passage_id, stance in links.items():
                wanted[(passage_id, stance, claim_key)] = None

        if wanted:
            keys = sorted(wanted)[:MAX_GRAPH_PASSAGES]
            resolved = _passages_by_id(
                conn, notebook_id=notebook_id, principal=principal_id,
                branch_id=branch_id, as_of=as_of,
                passage_ids=[UUID(key[0]) for key in keys])
            graph_passages: list[dict[str, Any]] = []
            for passage_id, stance, claim_key in keys:
                row = resolved.get(passage_id)
                if row is None:
                    # Refused by the scope predicate, or deleted: a graph hop is
                    # not a permission, so nothing is shown and nothing is counted.
                    continue
                depth = walk["depth_of"].get(claim_key, 0) + 1
                path = seed_path if claim_key == seed_key else _path_to(walk,
                                                                       claim_key)
                path = path + [{"kind": "evidence", "id": claim_key,
                                "relation": stance, "title": None}]
                graph_passages.append(_passage_item(
                    row, via="graph", reason=f"evidence_{stance}", terms=[],
                    score=None, depth=depth, path=path, relation=stance))
            graph_passages.sort(key=lambda item: (item["depth"], item["item_id"]))
            items.extend(graph_passages)

    # --- status -----------------------------------------------------------
    unsupported: str | None = None
    if items:
        status = "ok"
    elif seed_node_id is not None:
        status = "empty_no_neighbours"
        unsupported = (
            "the selected node exists at this cut but has no live neighbour edge "
            "and no readable evidence link in this branch, so nothing was "
            "retrieved for it")
    elif text is not None and not terms_in_query:
        status = "empty_unsearchable"
        unsupported = (
            "the query contains no searchable terms, so nothing was actually "
            "asked and no answer is supported")
    elif text is not None and scope_passages > 0:
        status = "empty_no_match"
        unsupported = (
            f"{scope_passages} passage(s) exist in this scope and none match the "
            "query; that is a finding about this notebook, not an absence of "
            "evidence")
    else:
        status = "empty_no_evidence"
        unsupported = (
            "no evidence exists in this scope at this cut, so there is nothing to "
            "match against")

    # Lexical hits first (ranked), then the graph by depth. Deterministic: ties
    # break on kind then stable id, so the same query yields the same list.
    def _order(item: dict[str, Any]) -> tuple[int, float, int, str, str]:
        return (0 if item["via"] == "lexical" else 1, -(item["score"] or 0.0),
                item["depth"], item["kind"], item["item_id"])

    items.sort(key=_order)
    # Two kinds of duplicate, and only one of them is a duplicate.
    #
    # A node reached by two different edges is one node: the same id twice would
    # collapse in a consumer that keys by id and double-count in one that does not,
    # so the shallowest path is kept and the rest are dropped.
    #
    # A passage is *not* collapsed that way. The same passage reached by two
    # different stances is two facts — support and dissent — and dropping either
    # would lose exactly what the evidence model exists to preserve. So a passage is
    # deduplicated on (id, reason): one entry per way it was reached, and none twice.
    # Two claims citing it with the same stance are the same fact, and the item
    # shape carries one path, so picking one of those arbitrarily is not a loss.
    seen: set[tuple[str, str, str]] = set()
    deduped: list[dict[str, Any]] = []
    for item in items:
        key = (item["kind"], item["item_id"],
               str(item["match_reason"]) if item["kind"] == "passage" else "")
        if key not in seen:
            seen.add(key)
            deduped.append(item)
    items = deduped
    kept, budget = _apply_budget(items, budget_chars=context_budget_chars,
                                 max_item_chars=max_item_chars)

    traversal = {
        "visited": 0, "edges_followed": 0, "depth_reached": 0, "refused": 0,
        "capped": False, "max_depth": max_depth, "max_nodes": max_nodes,
    }
    if walk is not None:
        traversal = {key: walk[key] for key in traversal}

    notes: list[str] = []
    if budget["truncated"]:
        notes.append(
            f"the context budget of {budget['chars']} characters cut this answer: "
            f"{budget['dropped']} item(s) were dropped and some text was "
            f"shortened (per item, at most {max_item_chars}). This is not the "
            "whole match set.")
    if traversal["capped"]:
        notes.append(
            f"graph traversal stopped at its bound (depth {max_depth}, "
            f"{max_nodes} nodes, {traversal['refused']} node(s) refused past the "
            "cap); the neighbourhood shown is partial.")
    if any(item["warning"] for item in kept):
        notes.append(
            "a result's source is currently unavailable: the capture is shown and "
            "marked, not treated as absent.")
    if unsupported:
        notes.append(unsupported)

    return {
        "schema_version": SCHEMA_VERSION,
        "status": status,
        "answerable": status == "ok",
        "unsupported_reason": unsupported,
        "query": {
            "text": text,
            "seed_node_id": str(seed_node_id) if seed_node_id else None,
            "terms": terms_in_query,
        },
        "scope": {
            "notebook_id": str(notebook_id),
            "branch_id": str(branch_id) if branch_id else None,
            "as_of": _iso(as_of),
            "as_of_seq": int(as_of_seq) if as_of_seq is not None else None,
            "cut_seq": None if cut_seq == NO_CUT else cut_seq,
            "principal_id": str(principal_id),
            "filters": ["workspace_permission", "branch", "as_of", "lifecycle",
                        "rights"],
        },
        "items": kept,
        "counts": {
            "lexical_matches": matched_total,
            "scope_passages": scope_passages,
            "returned": len(kept),
            "dropped": budget["dropped"],
            "unavailable": sum(1 for item in kept if item["warning"]),
            "graph_passages": sum(1 for item in kept
                                  if item["kind"] == "passage"
                                  and item["via"] == "graph"),
            "graph_nodes": sum(1 for item in kept if item["kind"] == "node"),
            "graph_edges": sum(1 for item in kept if item["kind"] == "edge"),
        },
        "budget": budget,
        "traversal": traversal,
        "notes": notes,
    }
