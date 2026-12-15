"""Independent synthetic V4 controls. These are not participant evaluations."""
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from itertools import permutations

import pytest
from fastapi.testclient import TestClient

from axiom import claim_checks as checks
from axiom import envelope, grounding
from axiom import retrieval_discovery as discovery
from axiom.config import Settings
from axiom.friction import ActionQuestion, RivalAnswer, decision_order_v2
from axiom.main import create_app

CUTOFF = datetime(2026, 6, 1, 16, tzinfo=timezone.utc)
HEADER = ("H8", "June", "invoice", "AP", "omitted")
QUERY = "ＡＰ ＰＯ 采购订单"


def row(key, text, **changes):
    evidence = discovery.Candidate(
        key, 1, sha256(text.encode()).hexdigest(), 0, len(text), text, key,
        HEADER, "June", "supported", known_at=CUTOFF,
    )
    return replace(evidence, **changes)


def allow(*rows):
    return discovery.ResolvedScope("selected", HEADER, frozenset(r.identity for r in rows), "as_known", CUTOFF)


def test_c17_spy_at_ranking_boundary_and_inverse_order(monkeypatch, caplog):
    base = row("selected", "AP PO supplier omission reported", origin="desk")
    copies = [replace(base, source_id=str(i), claim_id=str(i)) for i in range(1, 4)]
    observed = row("original", "Footer: 1907", origin="scan", review="contradicted")
    hidden = row("hidden", "DENIED_MATERIAL AP PO 采购订单")
    late = row("late", "DENIED_LATE AP PO", known_at=CUTOFF + timedelta(microseconds=1))
    ended = row("expired", "DENIED_RULE AP PO", effective_until=CUTOFF)
    lost = row("undated", "DENIED_UNKNOWN AP PO", known_at=None)
    unrelated = [row(k, "UNRELATED AP PO", scope=(k, *HEADER[1:]), review="contradicted")
                 for k in ("H80", "H08", "Ｈ８", "h8")]
    granted = (base, *copies, observed, late, ended, lost, *unrelated)
    scope = allow(*granted)
    score = discovery._score
    seen = []

    def spy(candidate, query):
        seen.append(candidate.source_id)
        assert "DENIED_" not in candidate.quote + query
        assert "UNRELATED" not in candidate.quote
        return score(candidate, query)

    monkeypatch.setattr(discovery, "_score", spy)
    result = discovery.select_candidates(scope, (hidden, *granted), QUERY)
    assert observed in result.items and result.adverse and result.complete
    assert len(result.items) <= 3
    assert {base.source_id, observed.source_id} <= set(seen)
    # A denied, late or undated row cannot even perturb the result digest.
    assert result == discovery.select_candidates(scope, tuple(reversed(granted)), QUERY)
    assert result == discovery.select_candidates(scope, (base, *copies, observed, *unrelated), QUERY)
    assert "DENIED_" not in caplog.text


def test_c17_narrow_rather_than_drop_a_material_clause():
    terms = [row("selected", "Job H8"), row("source", "Original invoice"),
             row("rule", "Local authority"), row("exception", "Exception by operation")]
    result = discovery.select_candidates(allow(*terms), tuple(terms), QUERY)
    assert not result.complete and len(result.items) <= 3
    check = checks.inspect_scope(question_code="identity", target_id="desk", candidates=result)
    assert check.stop_reason == "incomplete"
    clipped = row("selected", "A" * 12_000 + " unless delegated")
    result = discovery.select_candidates(allow(clipped), (clipped,), QUERY)
    assert not result.complete and not result.items


def test_c11_a_free_quote_is_not_an_occurrence():
    quote = "编号 H8 🧾, purchase order 1907"
    text = "🧾\r\n" + quote + "\r\n" + quote
    assert grounding.locate_quote(text, 0, len(text), quote) == ("ambiguous", None)
    start = len("🧾\r\n" + quote + "\r\n")
    assert grounding.locate_quote(text, start, len(text), quote) == ("matched", (start, len(text)))


def test_c16_report_and_observation_do_not_establish_each_other_or_release():
    label = row("selected", "Reported no order", origin="desk")
    footer = row("image", "Complete original contained 1907", origin="scan")
    later = row("lookup", "Later lookup worked", known_at=CUTOFF + timedelta(seconds=1))
    scope = allow(label, footer, later)
    reported = checks.Proposition("H8", "omitted", True, "invoice", modality="reported")
    claim = replace(reported, modality="observed")
    clerk = checks.Observation(label, reported)
    original = checks.Observation(footer, replace(claim, value=False))
    lookup = checks.Observation(later, replace(claim, predicate="lookup_succeeded"))
    basis = (clerk, original, lookup)
    assert checks.check_claim(scope, reported, basis).support == "supports"
    assert checks.check_claim(scope, claim, basis).support == "contradicts"
    assert checks.check_claim(scope, claim, (clerk, lookup)).support == "insufficient"
    assert checks.check_claim(scope, lookup.fact, basis).support == "insufficient"
    for mode in ("causal", "authority"):
        hypothesis = replace(claim, modality=mode)
        result = checks.check_claim(scope, hypothesis, (checks.Observation(label, hypothesis),))
        assert result.support == "insufficient"
        assert (result.authority, result.causality) == ("unresolved", "unresolved")


def test_question_order_depends_on_action_not_number_or_insertion_order():
    def q(key, effort, first, second):
        return ActionQuestion(key, "controller", (
            RivalAnswer("a", "one", first, "controller", "H8"),
            RivalAnswer("b", "million", second, "controller", "H8"),
        ), effort)

    questions = [q("verify_authority", 50, "check_scope", "hold"),
                 q("swing", 0, "escalate", "escalate"),
                 q("identity", 1, "compare", "request"),
                 q("unknown_effort", None, "compare", "request"),
                 q("trace", 1, "check_key", "check_sheet")]
    for ordering in permutations(questions):
        assert decision_order_v2(ordering, authority_required=True) == ("verify_authority",)
        assert decision_order_v2(ordering, authority_required=False) == ("identity", "trace", "unknown_effort")
    assert not decision_order_v2(questions[1:], authority_required=True)


@pytest.mark.parametrize("disabled", [False, True])
def test_local_permission_clock_legacy_opt_out_and_no_provider(tmp_path, monkeypatch, disabled):
    # Same application and bound fixture API. No host network or SQLite shortcut.
    now = CUTOFF
    monkeypatch.setenv("AXIOM_DISABLE_DISCOVERY", "1" if disabled else "0")
    monkeypatch.setattr(envelope, "_now", lambda: now)
    with TestClient(create_app(Settings.for_test(tmp_path))) as http:
        graph = {"schema_version": 2, "edges": [], "nodes": [{
            "id": "desk", "type": "card", "position": {"x": 1, "y": 1},
            "data": {"family": "process", "title": "Pricing desk"},
        }]}
        created = http.post("/api/blueprints", json={"title": "Local", "mode": "business", "graph": graph}).json()
        path = "/api/branches/" + created["branch_id"]
        bp = created["blueprint"]["id"]
        source_url = "/api/blueprints/" + bp + "/sources"
        quote = "Synthetic: the customer requested a number."
        source = http.post(source_url, json={"title": "Desk", "text": quote, "share_scope": "shareable"}).json()
        graph["nodes"].append({"id": "report", "type": "card", "position": {"x": 60, "y": 20},
            "data": {"title": "Estimate", "family": "evidence", "quote": quote, "sourceId": source["id"],
                     "sourceStart": 0, "sourceEnd": len(quote), "sourceSha256": sha256(quote.encode()).hexdigest(),
                     "reviewer": "Test role", "review": "supported", "subject": "H8", "period": "June",
                     "eligibility": "AP", "direction": "omitted", "units": "invoice"}})
        graph["edges"].append({"id": "edge", "source": "report", "target": "desk", "relation": "attaches_evidence"})
        assert http.put(path, json={"base_rev": created["rev"], "graph": graph}).status_code == 200
        original = http.get(path).json()
        usage = http.get("/api/usage").json()
        bound = {"target_id": "desk", "claim_id": "report", "base_rev": original["rev"]}
        received = http.post(path + "/evidence-check", json=bound)
        assert received.status_code == 200
        body = dict(bound, version=1, kind="attached_claim", blueprint_id=bp, question_code="authority",
                    prior=None, expected_receipt=received.json()["receipt"], confirm_local=True, reviewed_ranges=[])
        route = path + "/inspect-decision"
        first = http.post(route, json=body)
        assert first.headers["cache-control"] == "no-store" and quote not in first.text
        if disabled:
            assert first.status_code == 409 and first.json()["code"] == "inspection_disabled"
        else:
            assert first.status_code == 200 and first.json()["stop_reason"] == "authority_unresolved"
            token = {k: first.json()[k] for k in ("inspection_receipt", "expires_at")}
            expiry = datetime.fromisoformat(token["expires_at"])
            assert expiry == now + envelope.ENVELOPE_TTL
            now = expiry - timedelta(seconds=1)
            assert http.post(route, json=dict(body, prior=token)).json() == first.json()
            now = expiry
            assert http.post(route, json=dict(body, prior=token)).status_code == 409
            assert http.post(route, json=body).json()["inspection_receipt"] != token["inspection_receipt"]
        assert http.post(path + "/evidence-check", json=bound).json() == received.json()
        assert http.get(path).json() == original
        assert http.get("/api/usage").json() == usage
