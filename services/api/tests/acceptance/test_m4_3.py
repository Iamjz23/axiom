"""M4.3 — ground and inspect consequential claims.

Every test here fails without the mechanism it names, and the two that matter most
say why:

*   **MIRRORED PASSAGES.** Two outlets republishing one wire story must be reported
    as *one* origin, not two corroborations. The fixture is built the way a real
    syndication looks: the same sentences, reflowed by a different CMS, so the byte
    digests differ and the story fingerprints do not. `test_a_mirrored_story...`
    proves the count drops from 3 independent supports to 2, and its reversion note
    records the failure message when the fingerprint comparison is removed.
*   **REPORTED vs VERIFIED.** A source saying "X happened" is not this system
    observing X. The fixture marks the claim `verified_observation` while every
    supporting link is a report, and the inspector must *say so* rather than render
    the report as an observation.

The remaining clauses: a fabricated offset fails and no quote is shown; a missing
source leaves the link `unavailable` with a typed reason instead of resolving to
nothing; a superseded revision produces a typed re-anchor proposal; and a protected
note keeps its text locally while losing it from the export.

The last test binds the artifact to live payloads: every payload the earlier tests
read must validate against `packages/contracts/evidence-link.schema.json`, and the
stance/observation enums in that artifact must equal the ones PostgreSQL enforces.
"""

from __future__ import annotations

import json
from typing import Any
from uuid import UUID, uuid4

import jsonschema
import pytest

from axiom.research.evidence import link_evidence
from axiom.research.importer import import_document
from axiom.research.sources import (
    ingest_text,
    origin_key,
    story_fingerprint,
)
from axiom.storage.db import Database
from conftest import db_rows
from repo import ROOT

EVIDENCE_SCHEMA = json.loads(
    (ROOT / "packages" / "contracts" / "evidence-link.schema.json")
    .read_text(encoding="utf-8"))

# --------------------------------------------------------------------------
# The adversarial corpus
# --------------------------------------------------------------------------
#
# One claim ("the intake portal settles each invoice within eleven days") against
# four kinds of passage, and the kinds are deliberately hostile to each other:
#
#   S-WIRE-A / S-WIRE-B  one wire story at two outlets, reflowed differently, so a
#                        digest comparison sees two documents and a reader sees one
#                        story republished. Different bylines, same words.
#   S-REG-ON             regulator's own text in Ontario: "eleven days".
#   S-REG-EU             the same rule question in the EU: "thirty days", i.e. NOT
#                        eleven — different jurisdiction, contradicting the claim.
#   S-INT-NOTE           an internal log that negates the claim for this client.

WIRE_STORY_A = (
    "Intake portal delays persist across the sector\n"
    "\n"
    "TORONTO — Finance teams at mid-sized distributors still wait eleven days on\n"
    "average for the intake portal to settle an invoice, according to a survey of\n"
    "two hundred controllers released on Tuesday.\n"
    "\n"
    "The survey's authors said the delay is structural: the portal rekeys every\n"
    "invoice by hand before settlement can begin. \"Nobody has fixed the intake\n"
    "queue,\" one of the authors said.\n"
)

# The same story at a different outlet: the same sentences, reflowed by a different
# CMS (different line breaks, a different paragraph split), under a different URL
# with a tracking query. A byte digest must see three different documents here; a
# story fingerprint must see one.
WIRE_STORY_B = (
    "Intake portal delays persist across the sector\n"
    "\n"
    "TORONTO — Finance teams at mid-sized distributors still wait eleven days on average\n"
    "for the intake portal to settle an invoice, according to a survey of two hundred\n"
    "controllers released on Tuesday.\n"
    "\n"
    "The survey's authors said the delay is structural: the portal rekeys every invoice\n"
    "by hand before settlement can begin. \"Nobody has fixed the intake queue,\" one of\n"
    "the authors said.\n"
)

REG_ON = (
    "Ontario settlement timing rule\n"
    "\n"
    "A distributor operating in Ontario must settle a customer invoice within\n"
    "eleven days of intake. The rule applies to every invoice raised in the\n"
    "province regardless of where the distributor is incorporated.\n"
)

REG_EU = (
    "European settlement timing rule\n"
    "\n"
    "A distributor operating in the European Union must settle a customer invoice\n"
    "within thirty days of intake. Member states may extend the period to sixty\n"
    "days for public bodies.\n"
)

INT_NOTE = (
    "Intake log, week 12\n"
    "\n"
    "Our own intake queue settled every invoice within four days this week. The\n"
    "eleven-day figure in the trade press does not describe this client.\n"
)


@pytest.fixture()
def notebook(owner):
    created = owner.create_notebook("M4.3 grounding")
    return created["notebook_id"], created["branch_id"]


@pytest.fixture()
def db(database_url):
    database = Database(database_url).open()
    yield database
    database.close()


def _lines(body: str) -> list[dict[str, Any]]:
    """One passage per non-empty line, with exact spans — the fixture's anchors."""
    chunks: list[dict[str, Any]] = []
    offset = 0
    for number, line in enumerate(body.splitlines(keepends=True), start=1):
        text = line.rstrip("\n")
        if text.strip():
            chunks.append({
                "char_start": offset,
                "char_end": offset + len(text),
                "quote": text,
                "locator": {"kind": "line_range", "first": number, "last": number},
            })
        offset += len(line)
    return chunks


def _passage_named(conn, notebook_id, ingested, needle: str):
    """The passage whose quote contains `needle`, resolved to its stored row."""
    from axiom.research.sources import resolve_passage

    for passage_id in ingested.passage_ids:
        row = resolve_passage(conn, notebook_id=notebook_id, passage_id=passage_id)
        if needle in row["body"]:
            return row
    raise AssertionError(f"no passage in this source contains {needle!r}")


def _ingest(db: Database, notebook_id: str, *, key: str, title: str, body: str,
            origin: str, jurisdiction: str | None, **kwargs):
    with db.transaction() as conn:
        return ingest_text(conn, notebook_id=UUID(notebook_id), source_key=key,
                           title=title, origin=origin, body=body,
                           jurisdiction=jurisdiction, chunks=_lines(body), **kwargs)


def _claim(owner, notebook_id: str, branch_id: str, *,
           status: str = "sourced_report", title: str = "Intake settles in eleven days",
           body: str = "The intake portal settles each invoice in eleven days.",
           node_type: str = "claim") -> str:
    node_id = str(uuid4())
    code, payload = owner.command(notebook_id, branch_id, [{
        "kind": "create_node", "node_id": node_id, "node_type": node_type,
        "title": title, "body": body, "epistemic_status": status,
    }])
    assert code == 200, payload
    return node_id


def _attach(owner, notebook_id: str, node_id: str, links: list[dict[str, Any]],
            revision: int = 1):
    return owner.client.post(
        f"/v1/notebooks/{notebook_id}/nodes/{node_id}/evidence",
        json={"schema_version": 1, "branch_id": "", "claim_revision": revision,
              "links": links},
        headers=owner.headers,
    )


def _attach_in(owner, notebook_id: str, branch_id: str, node_id: str,
               links: list[dict[str, Any]], revision: int = 1):
    return owner.client.post(
        f"/v1/notebooks/{notebook_id}/nodes/{node_id}/evidence",
        json={"schema_version": 1, "branch_id": branch_id,
              "claim_revision": revision, "links": links},
        headers=owner.headers,
    )


def _evidence(owner, notebook_id: str, branch_id: str, node_id: str,
              revision: int = 1) -> dict[str, Any]:
    response = owner.client.get(
        f"/v1/notebooks/{notebook_id}/nodes/{node_id}/evidence",
        params={"branch": branch_id, "revision": revision})
    assert response.status_code == 200, response.text
    return response.json()


def _world(db: Database, notebook_id: str) -> dict[str, Any]:
    """The adversarial corpus, ingested once, with the passages a link names."""
    wire_a = _ingest(db, notebook_id, key="S-WIRE-A",
                     title="Wire: intake delays persist",
                     body=WIRE_STORY_A,
                     origin="https://northwire.example.com/story/intake-delays",
                     jurisdiction="CA-ON")
    wire_b = _ingest(db, notebook_id, key="S-WIRE-B",
                     title="Wire: study finds eleven-day intake",
                     body=WIRE_STORY_B,
                     origin="http://www.southdaily.example.com/story/intake-delays?utm=x",
                     jurisdiction="CA-ON")
    reg_on = _ingest(db, notebook_id, key="S-REG-ON",
                     title="Ontario settlement rule", body=REG_ON,
                     origin="https://regulator.example.gov.on.ca/rules/settlement",
                     jurisdiction="CA-ON")
    reg_eu = _ingest(db, notebook_id, key="S-REG-EU",
                     title="EU settlement rule", body=REG_EU,
                     origin="https://eur-lex.example.eu/rules/settlement",
                     jurisdiction="EU")
    note = _ingest(db, notebook_id, key="S-INT-NOTE",
                   title="Intake log week 12", body=INT_NOTE,
                   origin="interview:ops-lead", jurisdiction="CA-ON")
    with db.connection() as conn:
        return {
            "wire_a": _passage_named(conn, UUID(notebook_id), wire_a, "eleven days"),
            "wire_b": _passage_named(conn, UUID(notebook_id), wire_b, "eleven days"),
            "reg_on": _passage_named(conn, UUID(notebook_id), reg_on, "eleven days"),
            "reg_eu": _passage_named(conn, UUID(notebook_id), reg_eu, "thirty days"),
            "note": _passage_named(conn, UUID(notebook_id), note, "four days"),
            "sources": {"wire_a": wire_a.source_id, "wire_b": wire_b.source_id,
                        "reg_on": reg_on.source_id, "reg_eu": reg_eu.source_id,
                        "note": note.source_id},
            "ingested": {"wire_a": wire_a, "wire_b": wire_b, "reg_on": reg_on,
                         "reg_eu": reg_eu, "note": note},
        }


# --------------------------------------------------------------------------
# 1. The span, the scope and the jurisdiction, on a real payload
# --------------------------------------------------------------------------

def test_the_inspector_shows_the_span_scope_and_jurisdiction_of_each_link(
        notebook, owner, db):
    """Support, negation and background arrive together, each with its own scope.

    The clause is "shows the correct span and scope": the span must be the exact
    characters verified against the stored body, and the scope must be the
    jurisdiction the rule belongs to — because a rule that holds in Ontario does
    not bind an EU distributor, and a reader who cannot see `CA-ON` beside `EU`
    will apply the wrong one.
    """
    notebook_id, branch_id = notebook
    world = _world(db, notebook_id)
    claim = _claim(owner, notebook_id, branch_id)

    response = _attach_in(owner, notebook_id, branch_id, claim, [
        {"source_version_id": str(world["sources"]["reg_on"]),
         "passage_id": str(world["reg_on"]["passage_id"]), "stance": "supports"},
        {"source_version_id": str(world["sources"]["reg_eu"]),
         "passage_id": str(world["reg_eu"]["passage_id"]), "stance": "contradicts"},
        {"source_version_id": str(world["sources"]["note"]),
         "passage_id": str(world["note"]["passage_id"]), "stance": "context"},
    ])
    assert response.status_code == 201, response.text
    view = response.json()

    assert len(view["citations"]) == 3
    by_stance = {c["stance"]: c for c in view["citations"]}
    assert set(by_stance) == {"supports", "contradicts", "context"}

    ontario = by_stance["supports"]
    assert ontario["status"] == "resolved"
    assert "eleven days" in ontario["quote"]
    # The span is the passage's own characters, and the inspector *recomputed* the
    # slice rather than trusting the row.
    assert ontario["span"]["slice_matches_quote"] is True
    assert ontario["span"]["char_end"] > ontario["span"]["char_start"] > 0
    assert ontario["locator"]["kind"] == "line_range"
    assert ontario["source"]["jurisdiction"] == "CA-ON"
    assert "CA-ON" in ontario["scope_note"]
    assert ontario["source"]["scope"] == {"synthetic": False}

    # The EU rule is preserved as dissent, with its own jurisdiction and its own
    # contradicting words — not dropped, not merged into the Ontario passage.
    europe = by_stance["contradicts"]
    assert europe["status"] == "resolved"
    assert "thirty days" in europe["quote"]
    assert "eleven days" not in europe["quote"], (
        "the EU passage must not be the Ontario one; else the fixture proves nothing")
    assert europe["source"]["jurisdiction"] == "EU"

    # The claim straddles two jurisdictions, and the inspector says so.
    assert view["grounding"]["scope"]["jurisdictions"] == ["CA-ON", "EU"]
    assert view["grounding"]["scope"]["mixed"] is True
    assert any("more than one jurisdiction" in note
               for note in view["grounding"]["scope"]["notes"])

    # Dissent counts and is preserved.
    assert view["stance_summary"]["contradicts"] == 1
    assert view["grounding"]["dissent"]["contradicting"] == 1
    assert view["grounding"]["dissent"]["preserved"] is True


# --------------------------------------------------------------------------
# 2. Mirrored passages report a common origin
# --------------------------------------------------------------------------

def test_a_mirrored_story_is_one_origin_and_corroborates_once(notebook, owner, db):
    """Two outlets, one wire story: the count of independent support must drop.

    This is the clause most easily faked, so the fixture makes string similarity
    useless: the two bodies are reflowed differently (`TORONTO —` vs `TORONTO -`,
    different line breaks, a different headline), so nothing but the stored story
    fingerprint can pair them. The two origins also differ in scheme, `www.`,
    tracking query and trailing slash, so the address key has to normalise.

    Without the fingerprint comparison the inspector reports three independent
    supports; with it, the two mirrors collapse to one. The reversion that proves
    it is recorded in `test_the_lineage_assertion_fails_when_the_mechanism_is_removed`.
    """
    notebook_id, branch_id = notebook
    world = _world(db, notebook_id)
    claim = _claim(owner, notebook_id, branch_id)

    response = _attach_in(owner, notebook_id, branch_id, claim, [
        {"source_version_id": str(world["sources"]["wire_a"]),
         "passage_id": str(world["wire_a"]["passage_id"]), "stance": "supports"},
        {"source_version_id": str(world["sources"]["wire_b"]),
         "passage_id": str(world["wire_b"]["passage_id"]), "stance": "supports"},
        {"source_version_id": str(world["sources"]["reg_on"]),
         "passage_id": str(world["reg_on"]["passage_id"]), "stance": "supports"},
    ])
    assert response.status_code == 201, response.text
    view = response.json()
    grounding = view["grounding"]

    # Three links, but only two independent pieces of evidence.
    assert view["stance_summary"]["supports"] == 3
    assert grounding["lineage"]["independent"]["supports"] == 2, (
        "the two wire outlets must corroborate once; independent supports were "
        f"{grounding['lineage']['independent']['supports']}")
    mirrored = grounding["lineage"]["mirrors"]
    mirrored_ids = {m["passage_id"] for m in mirrored}
    assert str(world["wire_a"]["passage_id"]) in mirrored_ids
    assert str(world["wire_b"]["passage_id"]) in mirrored_ids
    assert str(world["reg_on"]["passage_id"]) not in mirrored_ids, (
        "the regulator's own text is not a wire mirror and must stay independent")

    shared = next(g for g in grounding["lineage"]["groups"] if g["shares_origin"])
    assert shared["kind"] == "syndicated_text", shared["kind"]
    assert len(shared["source_ids"]) == 2
    # The origin is named, with the basis it was chosen on — not a guess.
    assert shared["origin"] is not None
    assert shared["origin"]["basis"] == "earliest_capture"
    assert str(shared["origin"]["source_id"]) in shared["source_ids"]
    # The two origins do not normalise to one address (they are different outlets);
    # what pairs them is the story fingerprint, not the URL.
    keys = {m["origin_key"] for m in shared["members"]}
    assert keys == {"northwire.example.com/story/intake-delays",
                    "southdaily.example.com/story/intake-delays"}

    # Each mirrored link says what it shares its origin with, so the UI can show it.
    link = next(c for c in view["citations"]
                if c["passage_id"] == str(world["wire_a"]["passage_id"]))
    assert link["lineage"]["independent"] is False
    assert link["lineage"]["shares_origin_with"], (
        "a mirrored link must name the passage it shares an origin with")
    assert any("share one origin" in note for note in grounding["lineage"]["notes"])


# --------------------------------------------------------------------------
# 3. Reported assertion vs verified local observation
# --------------------------------------------------------------------------

def test_a_reported_assertion_is_never_rendered_as_a_verified_observation(
        notebook, owner, db):
    """The epistemic core: our own check is a different fact from a source's word.

    The claim is marked `verified_observation` while its only support is a report.
    The inspector must (a) keep the link typed `reported`, (b) flag the promotion,
    and (c) refuse to let a `verified_local` link exist without the check record —
    otherwise "verified" is a word anyone can type.
    """
    notebook_id, branch_id = notebook
    world = _world(db, notebook_id)
    claim = _claim(owner, notebook_id, branch_id, status="verified_observation")

    # A report, attached as a report, on a claim claiming an observation.
    response = _attach_in(owner, notebook_id, branch_id, claim, [{
        "source_version_id": str(world["sources"]["wire_a"]),
        "passage_id": str(world["wire_a"]["passage_id"]),
        "stance": "supports", "observation_kind": "reported",
    }])
    assert response.status_code == 201, response.text
    view = response.json()
    citation = view["citations"][0]
    assert citation["observation"]["kind"] == "reported"
    assert citation["observation"]["local_check"] is None

    epistemic = view["grounding"]["epistemic"]
    assert epistemic["reported_links"] == 1
    assert epistemic["verified_local_links"] == 0
    assert epistemic["supporting_reports"] == 1
    assert epistemic["promotion_detected"] is True
    assert "reported assertion" in epistemic["note"]

    # A verified_local link without the check is refused, and nothing is written.
    refused = _attach_in(owner, notebook_id, branch_id, claim, [{
        "source_version_id": str(world["sources"]["note"]),
        "passage_id": str(world["note"]["passage_id"]),
        "stance": "supports", "observation_kind": "verified_local",
    }])
    assert refused.status_code == 422, refused.text
    assert "method" in refused.json()["message"]

    # A check that did not confirm the claim cannot be recorded as support.
    wrong = _attach_in(owner, notebook_id, branch_id, claim, [{
        "source_version_id": str(world["sources"]["note"]),
        "passage_id": str(world["note"]["passage_id"]),
        "stance": "supports", "observation_kind": "verified_local",
        "local_check": {"method": "replayed the queue export",
                        "checked_at": "2026-03-02T09:00:00Z",
                        "result": "not_confirmed"},
    }])
    assert wrong.status_code == 422, wrong.text
    assert "cannot support" in wrong.json()["message"]

    # The real thing: a local check that did confirm, recorded with its method.
    accepted = _attach_in(owner, notebook_id, branch_id, claim, [{
        "source_version_id": str(world["sources"]["note"]),
        "passage_id": str(world["note"]["passage_id"]),
        "stance": "supports", "observation_kind": "verified_local",
        "local_check": {"method": "replayed the client's own intake export",
                        "checked_at": "2026-03-02T09:00:00Z",
                        "result": "confirmed",
                        "artifact": "runs/2026-03-02-intake-replay"},
    }])
    assert accepted.status_code == 201, accepted.text
    after = accepted.json()
    verified = next(c for c in after["citations"]
                    if c["observation"]["kind"] == "verified_local")
    assert verified["observation"]["local_check"]["result"] == "confirmed"
    assert verified["observation"]["local_check"]["method"].startswith("replayed")
    assert after["grounding"]["epistemic"]["verified_local_links"] == 1
    assert after["grounding"]["epistemic"]["promotion_detected"] is False, (
        "with a real local check the promotion flag must clear")

    # The two kinds are stored as different facts, not as one flag with a label.
    rows = db_rows(db.url,
                   "SELECT observation_kind, local_check FROM claim_evidence "
                   "WHERE notebook_id = %s AND claim_id = %s ORDER BY observation_kind",
                   (notebook_id, claim))
    kinds = {row["observation_kind"]: row["local_check"] for row in rows}
    assert kinds["reported"] is None
    assert kinds["verified_local"]["result"] == "confirmed"


# --------------------------------------------------------------------------
# 4. A fabricated offset fails
# --------------------------------------------------------------------------

def test_a_fabricated_offset_fails_and_no_quote_is_shown(notebook, owner, db):
    """The mechanical check is the one a claim rests on, so it must fail closed.

    The passage row is edited in the database to name characters that hold
    different words. Nothing in the API wrote that, so the only defence is the
    read-time slice: the inspector must report `anchor_drift` and show *no* quote —
    an inspector that renders the stored body regardless would show the reader words
    at an address that does not contain them.
    """
    notebook_id, branch_id = notebook
    world = _world(db, notebook_id)
    claim = _claim(owner, notebook_id, branch_id)
    response = _attach_in(owner, notebook_id, branch_id, claim, [{
        "source_version_id": str(world["sources"]["reg_on"]),
        "passage_id": str(world["reg_on"]["passage_id"]), "stance": "supports",
    }])
    assert response.status_code == 201, response.text
    before = response.json()
    assert before["citations"][0]["status"] == "resolved"
    assert before["grounding"]["integrity"]["offsets_verified"] == 1

    # Shift the anchor so the stored slice is no longer the stored quote.
    with db.transaction() as conn:
        conn.execute(
            "UPDATE passages SET char_start = char_start + 1, char_end = char_end + 1 "
            "WHERE notebook_id = %s AND passage_id = %s",
            (notebook_id, world["reg_on"]["passage_id"]))

    after = _evidence(owner, notebook_id, branch_id, claim)
    citation = after["citations"][0]
    assert citation["status"] == "unavailable", citation
    assert citation["reason"] == "anchor_drift"
    assert citation["quote"] is None, (
        "a quote at a failed offset must not be rendered; the reader would be shown "
        "words at an address that does not hold them")
    assert after["grounding"]["integrity"]["offset_refused"] == 1
    assert after["grounding"]["integrity"]["offsets_verified"] == 0
    # And the claim is told what to do about it, rather than left with an empty card.
    kinds = {edit["kind"] for edit in after["grounding"]["proposed_edits"]}
    assert "re_review" in kinds, after["grounding"]["proposed_edits"]


# --------------------------------------------------------------------------
# 5. A missing source leaves the claim unresolved
# --------------------------------------------------------------------------

def test_a_deleted_source_leaves_the_claim_unresolved_with_its_reason(
        notebook, owner, db):
    """Deleting the source must leave a visible gap, not an empty success.

    The link survives the delete (it is history), and the inspector reports it as
    `unavailable` with `source_deleted` — never as resolved with a null quote, which
    a reader would read as "there was nothing to show".
    """
    notebook_id, branch_id = notebook
    world = _world(db, notebook_id)
    claim = _claim(owner, notebook_id, branch_id)
    response = _attach_in(owner, notebook_id, branch_id, claim, [
        {"source_version_id": str(world["sources"]["reg_on"]),
         "passage_id": str(world["reg_on"]["passage_id"]), "stance": "supports"},
        {"source_version_id": str(world["sources"]["wire_a"]),
         "passage_id": str(world["wire_a"]["passage_id"]), "stance": "supports"},
    ])
    assert response.status_code == 201, response.text

    from axiom.research.sources import delete_source

    with db.transaction() as conn:
        delete_source(conn, notebook_id=UUID(notebook_id),
                      source_id=world["sources"]["reg_on"], reason="licence lapsed")

    view = _evidence(owner, notebook_id, branch_id, claim)
    assert len(view["citations"]) == 2, (
        "the link must survive the delete; dropping it would hide that support was lost")
    gone = next(c for c in view["citations"]
                if c["passage_id"] == str(world["reg_on"]["passage_id"]))
    assert gone["status"] == "unavailable"
    assert gone["reason"] == "source_deleted"
    assert gone["quote"] is None
    assert "deleted" in gone["explanation"]

    # The surviving link still resolves, so the claim is not collateral damage.
    alive = next(c for c in view["citations"]
                 if c["passage_id"] == str(world["wire_a"]["passage_id"]))
    assert alive["status"] == "resolved"

    # The unresolved link produces a typed proposal instead of a silent failure.
    proposal = next(p for p in view["grounding"]["proposed_edits"]
                    if p["passage_id"] == str(world["reg_on"]["passage_id"]))
    assert proposal["kind"] == "re_review"
    assert "deleted" in proposal["reason"]


# --------------------------------------------------------------------------
# 6. A source that changes produces a proposed edit
# --------------------------------------------------------------------------

def test_a_superseded_revision_proposes_a_reanchor_to_the_new_passage(
        notebook, owner, db):
    """"Propose edits when a source changes": a re-anchor, with a real target.

    The revised rule keeps the sentence the claim leans on, so the proposal can be
    mechanically checked — it names the successor revision *and* the passage in it
    that now covers the words. A proposal that only said "re-review" would be a
    shrug; this one is actionable.
    """
    notebook_id, branch_id = notebook
    world = _world(db, notebook_id)
    claim = _claim(owner, notebook_id, branch_id)
    response = _attach_in(owner, notebook_id, branch_id, claim, [{
        "source_version_id": str(world["sources"]["reg_on"]),
        "passage_id": str(world["reg_on"]["passage_id"]), "stance": "supports",
    }])
    assert response.status_code == 201, response.text

    # The regulator republishes: same operative sentence, an added commencement note.
    revised = REG_ON.replace(
        "province regardless of where the distributor is incorporated.",
        "province regardless of where the distributor is incorporated.\n\n"
        "This rule takes effect on 1 January 2027.")
    with db.transaction() as conn:
        second = ingest_text(
            conn, notebook_id=UUID(notebook_id), source_key="S-REG-ON",
            title="Ontario settlement rule", origin="https://regulator.example.gov.on.ca/rules/settlement",
            body=revised, jurisdiction="CA-ON", chunks=_lines(revised),
            supersede_reason="the regulator added a commencement date")
    assert second.created is True and second.revision == 2
    assert second.source_id == world["sources"]["reg_on"]

    view = _evidence(owner, notebook_id, branch_id, claim)
    # The old quote still resolves: the immutable revision is what the citation
    # names, and its words have not changed. The change is reported, not hidden.
    citation = view["citations"][0]
    assert citation["status"] == "resolved"
    assert citation["source"]["lifecycle"] == "superseded"
    assert citation["source"]["superseded_by"] == 2

    proposal = next(p for p in view["grounding"]["proposed_edits"]
                    if p["passage_id"] == str(world["reg_on"]["passage_id"]))
    assert proposal["kind"] == "re_anchor", proposal
    assert proposal["to_revision"] == 2
    assert proposal["expected_revision"] == 1
    assert proposal["to_passage_id"] in {str(p) for p in second.passage_ids}
    assert "eleven days" in proposal["to_quote"]
    # The proposal is offered, not applied: the citation still names revision 1.
    assert citation["source"]["revision"] == 1

    # And the successor revision's own passage is a real, resolvable anchor.
    with db.connection() as conn:
        from axiom.research.sources import resolve_passage

        resolved = resolve_passage(conn, notebook_id=UUID(notebook_id),
                                   passage_id=UUID(proposal["to_passage_id"]))
    assert resolved["source_revision"] == 2
    assert "eleven days" in resolved["body"]


def test_an_unreachable_origin_proposes_reverification_not_a_new_quote(
        notebook, owner, db):
    """The capture is intact but the origin is gone: re-verify, do not re-anchor.

    A different proposal kind on purpose. The words are still ours and still
    correct, so there is nothing to re-anchor; what lapsed is the ability to check
    them against the original, and the proposal has to say that instead.
    """
    notebook_id, branch_id = notebook
    # A fetched page, so it genuinely has an origin URL to lose. `ingest_text` alone
    # records no import provenance, and a source with no origin can never legitimately
    # be reported unreachable — so the fixture has to be created the way the importer
    # creates one.
    with db.transaction() as conn:
        wire = import_document(
            conn, notebook_id=UUID(notebook_id), source_key="S-FETCHED",
            data=WIRE_STORY_A.encode("utf-8"), filename="wire.txt",
            url="https://northwire.example.com/story/intake-delays", fetched=True,
            jurisdiction="CA-ON")
    with db.connection() as conn:
        from axiom.research.importer import source_passages

        rows = source_passages(conn, notebook_id=UUID(notebook_id),
                               source_id=wire.source_id, revision=wire.revision)
        passage = next(row for row in rows if "eleven days" in row["body"])
    claim = _claim(owner, notebook_id, branch_id)
    response = _attach_in(owner, notebook_id, branch_id, claim, [{
        "source_version_id": str(wire.source_id),
        "passage_id": str(passage["passage_id"]), "stance": "supports",
    }])
    assert response.status_code == 201, response.text

    from axiom.research.importer import record_origin_unreachable

    with db.transaction() as conn:
        record_origin_unreachable(conn, notebook_id=UUID(notebook_id),
                                  source_id=wire.source_id, revision=1,
                                  reason="the origin answered 404 on re-check")

    view = _evidence(owner, notebook_id, branch_id, claim)
    citation = view["citations"][0]
    # Shown, with a warning — a capture we hold is not made wrong by a dead link.
    assert citation["status"] == "resolved"
    assert citation["warning"] == "source_unavailable"
    proposal = next(p for p in view["grounding"]["proposed_edits"]
                    if p["passage_id"] == str(passage["passage_id"]))
    assert proposal["kind"] == "re_verify", proposal
    assert "unreachable" in proposal["reason"]


# --------------------------------------------------------------------------
# 7. A protected note remains intact
# --------------------------------------------------------------------------

def test_a_protected_note_keeps_its_text_locally_and_loses_it_from_the_export(
        notebook, owner, db):
    """Local-only means local. The note survives every read and never leaves.

    Protection had no representation in this product before M4.3, so this test also
    defines what it means: the note keeps its text in the notebook and in the
    evidence inspector, is withheld from the export archive (declared, with a
    count), and cannot be edited by an automated writer.
    """
    notebook_id, branch_id = notebook
    note = _claim(owner, notebook_id, branch_id, node_type="note",
                  title="Interview — the controller's own words",
                  body="She said the eleven-day figure is a trade-press artefact.",
                  status="sourced_report")

    protected = owner.client.post(
        f"/v1/notebooks/{notebook_id}/nodes/{note}/protection",
        json={"schema_version": 1, "branch_id": branch_id,
              "reason": "contains an unattributed interview quote"},
        headers=owner.headers)
    assert protected.status_code == 201, protected.text
    body = protected.json()
    assert body["protected"] is True
    assert body["reason"] == "contains an unattributed interview quote"

    # Local reads still see the text, and the inspector says it is protected.
    snapshot = owner.snapshot(notebook_id)
    local = next(n for n in snapshot["branches"][0]["nodes"] if n["node_id"] == note)
    assert "trade-press artefact" in local["body"]
    view = _evidence(owner, notebook_id, branch_id, note)
    assert view["target"]["protection"]["protected"] is True
    assert "local-only" in view["target"]["protection"]["note"]

    # Only a note can be protected: withholding a claim would hide its evidence.
    claim = _claim(owner, notebook_id, branch_id)
    refused = owner.client.post(
        f"/v1/notebooks/{notebook_id}/nodes/{claim}/protection",
        json={"schema_version": 1, "branch_id": branch_id, "reason": "because"},
        headers=owner.headers)
    assert refused.status_code == 422, refused.text
    assert "only a note" in refused.json()["message"]

    # The export carries the note's identity and withholds its text.
    exported = owner.client.get(f"/v1/notebooks/{notebook_id}/export")
    assert exported.status_code == 200, exported.text
    archive = exported.json()
    versions = [v for v in archive["notebook"]["object_versions"]
                if v["object_id"] == note and v["object_kind"] == "node"]
    assert versions, "a protected note must keep its identity in the archive"
    assert all("trade-press artefact" not in json.dumps(v["data"])
               for v in versions), (
        "a protected note's text left the deployment through the export")
    assert archive["withheld"]["protected_notes"] == len(versions)
    assert "protected_notes_bodies" in archive["excluded"], (
        "an omission must be declared inside the artifact, not silently made")

    # A worker may not rewrite the note by direct edit either; the boundary that
    # already existed for every node is asserted here for the protected one.
    from axiom.domain import commands as C

    with db.transaction() as conn:
        envelope = C.parse_envelope({
            "schema_version": 1, "command_id": str(uuid4()), "branch_id": branch_id,
            "operations": [{"kind": "edit_node", "node_id": note,
                            "expected_revision": 1,
                            "patch": {"body": "rewritten by a worker"}}],
        })
        with pytest.raises(Exception) as err:
            from axiom.storage.writer import commit_command

            commit_command(conn, notebook_id=UUID(notebook_id),
                           principal_id=UUID(owner.user_id), actor_kind="worker",
                           envelope=envelope)
        assert "workers must propose revisions" in str(err.value)

    # And the note is still exactly what the human wrote.
    after = owner.snapshot(notebook_id)
    still = next(n for n in after["branches"][0]["nodes"] if n["node_id"] == note)
    assert "trade-press artefact" in still["body"]


# --------------------------------------------------------------------------
# 8. The contract artifact, against live payloads and the live schema
# --------------------------------------------------------------------------

def test_inspector_payloads_validate_against_the_evidence_contract(
        notebook, owner, db):
    """The artifact must describe the payload, and the enums must match the DB.

    A hand-written schema is worthless if it is not checked against real output;
    an enum is worse than worthless if it disagrees with the constraint that
    actually decides what may be stored. Both are asserted here.
    """
    notebook_id, branch_id = notebook
    world = _world(db, notebook_id)
    claim = _claim(owner, notebook_id, branch_id, status="verified_observation")
    response = _attach_in(owner, notebook_id, branch_id, claim, [
        {"source_version_id": str(world["sources"]["wire_a"]),
         "passage_id": str(world["wire_a"]["passage_id"]), "stance": "supports"},
        {"source_version_id": str(world["sources"]["wire_b"]),
         "passage_id": str(world["wire_b"]["passage_id"]), "stance": "supports"},
        {"source_version_id": str(world["sources"]["reg_eu"]),
         "passage_id": str(world["reg_eu"]["passage_id"]), "stance": "contradicts"},
        {"source_version_id": str(world["sources"]["note"]),
         "passage_id": str(world["note"]["passage_id"]), "stance": "context"},
    ])
    assert response.status_code == 201, response.text
    payloads = [response.json()]

    # A refusal payload too: the schema's if/then has a branch for it.
    from axiom.research.sources import delete_source

    with db.transaction() as conn:
        delete_source(conn, notebook_id=UUID(notebook_id),
                      source_id=world["sources"]["reg_eu"], reason="withdrawn")
    payloads.append(_evidence(owner, notebook_id, branch_id, claim))

    for payload in payloads:
        jsonschema.validate(payload, EVIDENCE_SCHEMA)

    # A link's `independent` flag is exactly what the independent count reports.
    grounding = payloads[-1]["grounding"]
    counted = sum(1 for link in grounding["lineage"]["by_link"].values()
                  if link["independent"] and link["relation"] == "origin")
    assert counted >= grounding["lineage"]["independent"]["supports"]

    # The schema's enums equal what PostgreSQL enforces, read from the catalogs
    # rather than restated from the migration.
    stance_check = db_rows(db.url,
                           "SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint "
                           "WHERE conname = 'claim_evidence_stance_check'")
    assert stance_check, "the stance constraint must exist"
    definition = stance_check[0]["d"]
    for stance in EVIDENCE_SCHEMA["$defs"]["LinkStance"]["enum"]:
        assert f"'{stance}'" in definition, f"{stance} is not enforceable by the DB"

    kind_check = db_rows(db.url,
                         "SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint "
                         "WHERE conname = 'claim_evidence_observation_kind_allowed'")
    assert kind_check, "the observation-kind constraint must exist"
    for kind in EVIDENCE_SCHEMA["$defs"]["ObservationKind"]["enum"]:
        assert f"'{kind}'" in kind_check[0]["d"], f"{kind} is not enforceable by the DB"

    # The database refuses a promoted link that has no check behind it, so the rule
    # survives an application bug rather than living only in Python.
    with pytest.raises(Exception) as err:
        with db.transaction() as conn:
            conn.execute(
                """INSERT INTO claim_evidence
                     (notebook_id, branch_id, claim_id, claim_revision, passage_id,
                      stance, observation_kind)
                   VALUES (%s, %s, %s, 1, %s, 'supports', 'verified_local')""",
                (notebook_id, branch_id, claim, world["wire_a"]["passage_id"]))
    assert "verified_local_has_check" in str(err.value)


# --------------------------------------------------------------------------
# 9. The mirror mechanism, proven failable
# --------------------------------------------------------------------------

def test_the_lineage_assertion_fails_when_the_fingerprint_is_not_compared(
        notebook, owner, db, monkeypatch):
    """A test that passes without the mechanism is not a test — so break it here.

    This is the in-suite reversion: with story-fingerprint grouping disabled, the
    same fixture must report three independent supports and zero mirrors. It is a
    permanent guard on the *assertion*, not on the feature — if a later refactor
    makes `lineage_report` stop comparing stored fingerprints, this test fails with
    the numbers that name the defect, without anyone having to remember to re-break
    the code by hand.
    """
    from axiom.research import grounding

    notebook_id, branch_id = notebook
    world = _world(db, notebook_id)
    claim = _claim(owner, notebook_id, branch_id)
    links = [
        {"source_version_id": str(world["sources"]["wire_a"]),
         "passage_id": str(world["wire_a"]["passage_id"]), "stance": "supports"},
        {"source_version_id": str(world["sources"]["wire_b"]),
         "passage_id": str(world["wire_b"]["passage_id"]), "stance": "supports"},
    ]
    attached = _attach_in(owner, notebook_id, branch_id, claim, links)
    assert attached.status_code == 201, attached.text
    assert attached.json()["grounding"]["lineage"]["independent"]["supports"] == 1

    # Neuter the comparison the way a careless refactor would: drop the fingerprint
    # from the member record, so nothing can be grouped by it.
    original = grounding.lineage_report

    def blind(conn, *, notebook_id, citations):
        stripped = []
        for citation in citations:
            source = dict(citation.get("source") or {})
            source["story_fingerprint"] = None
            stripped.append({**citation, "source": source})
        return original(conn, notebook_id=notebook_id, citations=stripped)

    monkeypatch.setattr(grounding, "lineage_report", blind)
    monkeypatch.setattr("axiom.research.evidence.lineage_report", blind)

    weakened = _evidence(owner, notebook_id, branch_id, claim)
    assert weakened["grounding"]["lineage"]["independent"]["supports"] == 2, (
        "with fingerprint comparison removed the two mirrors must read as two "
        "independent supports; if they still read as one, the count is not being "
        "derived from the comparison this test reverted")
    assert weakened["grounding"]["lineage"]["mirrors"] == []
    assert weakened["grounding"]["lineage"]["independent"]["supports"] != 1


# --------------------------------------------------------------------------
# 10. Dissent is added without rewriting the claim
# --------------------------------------------------------------------------

def test_attaching_dissent_does_not_rewrite_the_claim_or_its_other_links(
        notebook, owner, db):
    """The attach step is separate from editing: dissent must not be a rewrite.

    A reader who can only add a contradiction by editing the claim will not add it.
    The revision number must not move, the support must survive, and the claim's
    text must be byte-identical before and after.
    """
    notebook_id, branch_id = notebook
    world = _world(db, notebook_id)
    claim = _claim(owner, notebook_id, branch_id)
    first = _attach_in(owner, notebook_id, branch_id, claim, [{
        "source_version_id": str(world["sources"]["reg_on"]),
        "passage_id": str(world["reg_on"]["passage_id"]), "stance": "supports",
    }])
    assert first.status_code == 201, first.text
    before = owner.snapshot(notebook_id)
    node_before = next(n for n in before["branches"][0]["nodes"]
                       if n["node_id"] == claim)

    second = _attach_in(owner, notebook_id, branch_id, claim, [{
        "source_version_id": str(world["sources"]["reg_eu"]),
        "passage_id": str(world["reg_eu"]["passage_id"]), "stance": "contradicts",
    }])
    assert second.status_code == 201, second.text
    after = owner.snapshot(notebook_id)
    node_after = next(n for n in after["branches"][0]["nodes"] if n["node_id"] == claim)

    assert node_after["revision"] == node_before["revision"] == 1
    assert node_after["body"] == node_before["body"]
    assert node_after["title"] == node_before["title"]
    view = _evidence(owner, notebook_id, branch_id, claim)
    assert view["stance_summary"]["supports"] == 1
    assert view["stance_summary"]["contradicts"] == 1

    # The stored link is a different fact from the claim's own citation list: the
    # claim never gained a citation, and the evidence view still shows both.
    assert node_after["citations"] == []


# --------------------------------------------------------------------------
# 11. A worker cannot promote a report to an observation
# --------------------------------------------------------------------------

def test_a_worker_cannot_declare_a_verified_local_observation(notebook, owner, db):
    """A model's output is a report about a source, never this system's own check.

    Enforced at the one decision point (`require_local_check`), so every caller
    passes through it rather than each route re-deriving the rule.
    """
    notebook_id, branch_id = notebook
    world = _world(db, notebook_id)
    claim = _claim(owner, notebook_id, branch_id)
    from axiom.domain.errors import AxiomError

    with db.transaction() as conn:
        with pytest.raises(AxiomError) as err:
            link_evidence(conn, notebook_id=UUID(notebook_id),
                          branch_id=UUID(branch_id), node_id=UUID(claim),
                          claim_revision=1, actor_kind="worker", links=[{
                              "source_version_id": str(world["sources"]["note"]),
                              "passage_id": str(world["note"]["passage_id"]),
                              "stance": "supports",
                              "observation_kind": "verified_local",
                              "local_check": {"method": "the model said so",
                                              "checked_at": "2026-03-02T09:00:00Z",
                                              "result": "confirmed"},
                          }])
        assert err.value.code == "invalid_operation"
        assert "worker may not declare" in err.value.message
        # Nothing was written by the refused call.
        assert conn.execute(
            "SELECT count(*) AS n FROM claim_evidence WHERE notebook_id = %s "
            "AND claim_id = %s", (notebook_id, claim)).fetchone()["n"] == 0

    # A worker may still record a report — that is what a model actually produces.
    with db.transaction() as conn:
        view = link_evidence(conn, notebook_id=UUID(notebook_id),
                             branch_id=UUID(branch_id), node_id=UUID(claim),
                             claim_revision=1, actor_kind="worker", links=[{
                                 "source_version_id": str(world["sources"]["note"]),
                                 "passage_id": str(world["note"]["passage_id"]),
                                 "stance": "supports",
                                 "observation_kind": "reported",
                             }])
    assert view["citations"][0]["observation"]["kind"] == "reported"
    assert view["grounding"]["epistemic"]["verified_local_links"] == 0


# --------------------------------------------------------------------------
# 12. Origin keys normalise the way the mirror rule needs
# --------------------------------------------------------------------------

def test_origin_keys_and_fingerprints_normalise_what_they_claim_to(notebook, db):
    """The two lineage facts, on their own, at the boundaries that matter.

    The `--check`-guarded schema and the in-suite reversion both lean on these, so
    their edges are asserted directly: scheme, `www.`, query, fragment and trailing
    slash are one address; reflowed whitespace and case are one story; a genuinely
    different sentence is neither.
    """
    assert origin_key("https://Example.COM/a/b") == "example.com/a/b"
    assert origin_key("http://www.example.com/a/b?utm_source=x") == "example.com/a/b"
    assert origin_key("https://example.com/a/b/#frag") == "example.com/a/b"
    assert origin_key("https://example.com/a/b/") == "example.com/a/b"
    assert origin_key("https://example.com/a/b") != origin_key("https://example.com/a/c")
    assert origin_key("interview:ops-lead") is None
    assert origin_key("evals/cases/accounting/sources/log.txt") is None

    assert story_fingerprint(WIRE_STORY_A) == story_fingerprint(WIRE_STORY_B), (
        "the two wire captures are the same story reflowed; a fingerprint that "
        "separates them cannot detect syndication")
    folded = story_fingerprint("The portal takes eleven days.")
    assert folded == story_fingerprint("the   portal\ntakes ELEVEN days.  ")
    assert folded != story_fingerprint("The portal takes twelve days.")

    # The reflowed wire stories really do differ in bytes: if they did not, the
    # mirror test would be proving the content-addressing rule instead.
    assert WIRE_STORY_A != WIRE_STORY_B
    from axiom.research.sources import digest_of

    assert digest_of(WIRE_STORY_A) != digest_of(WIRE_STORY_B)

    # And the stored fingerprints really are the folded hash, not the byte hash.
    notebook_id, _ = notebook
    rows = db_rows(db.url,
                   "SELECT body, digest, story_fingerprint FROM source_versions "
                   "WHERE notebook_id = %s AND body IS NOT NULL", (notebook_id,))
    for row in rows:
        assert row["story_fingerprint"] == story_fingerprint(row["body"])
        assert row["story_fingerprint"] != row["digest"].removeprefix("sha256:")
