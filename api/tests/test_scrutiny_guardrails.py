"""Issued evidence is not, on its own, evidence of payment or intent."""
import pytest

from axiom.retrieval import rank_nodes, rank_spans
from axiom.scrutiny import audit_review, stress_review


def _buyer(quote: str) -> str:
    args = {"scenarios": [{"id": "b", "kind": "skeptical_buyer"}], "willingness_to_buy": {"excerpt_id": "x"}}
    return stress_review(args, [{"excerpt_id": "x", "quote": quote}])["results"][0]["outcome"]


@pytest.mark.parametrize("quote", [
    "Purchase orders require supervisor approval.", "Demand for staff training rose.",
    "The buyer declined.", "Customers will pay $0.", "Customers will pay $40?",
    "Buyers confirmed they will pay 40 dollars per packet if delivery is free.",
    "Customers will not pay $40.", "Buyers will pay $40 in penalties.",
    "Customers will pay $40. This has since been retracted.",
])
def test_willingness_is_open_without_an_explicit_priced_intention(quote: str) -> None:
    assert _buyer(quote) == "open_question"


def test_priced_buyer_intent_is_recognised() -> None:
    assert _buyer("Buyers confirmed they will pay 40 dollars per packet.") == "pass"
    assert _buyer("Customers will pay CAD 40 per month.") == "pass"


def _cash(text: str, quote: str) -> list:
    statement = {"id": "s", "claim_topic": "cash", "text": text, "excerpt_id": "x"}
    return audit_review({"statements": [statement]}, [{"excerpt_id": "x", "quote": quote}], 3)["unsupported"]


@pytest.mark.parametrize("text, quote", [
    ("CAD 1,000 was collected yesterday.", "An invoice for CAD 200 was issued."),
    ("CAD 200 was collected.", "CAD 200 was not collected."),
    ("The invoice was paid.", "The invoice was issued for $20."),
    ("Cash received.", "No cash received."),
    ("USD 200", "CAD 200 was paid."),
    ("", "The client paid in cash."),
])
def test_cash_topic_does_not_confirm_payment_amount_or_currency(text: str, quote: str) -> None:
    assert [row["statement_id"] for row in _cash(text, quote)] == ["s"]


def test_literal_cash_statement_allowing_wrapping() -> None:
    assert _cash("The buyer paid CAD 200.", "The buyer paid\nCAD 200.") == []


@pytest.mark.parametrize("query", ["AP", "PO", "发票审批", "ＡＰ", "AP / 发票审批"])
def test_precise_bilingual_retrieval_and_stable_ties(query: str) -> None:
    spans = [{"excerpt_id": key, "quote": "AP / PO / 发票审批"} for key in ("c", "b")]
    spans.append({"excerpt_id": "a", "quote": "Apple reports postcards about 发票核对 and apéritifs"})
    ranked = rank_spans(spans, query)
    assert ranked == rank_spans(spans[::-1], query)
    assert [row["excerpt_id"] for row in ranked] == ["b", "c", "a"]
    assert [row["score"] for row in ranked] == ([2, 2, 0] if "/" in query else [1, 1, 0])
    assert rank_nodes([{"id": "n", "data": {"title": "AP / PO / 发票审批"}}], query)[0]["node_id"] == "n"
    assert rank_spans([{"quote": "to 发"}], "to 发")[0]["score"] == 0


@pytest.mark.parametrize("full, issued, outcome", [
    ("Customers will pay $40.", "Customers will pay $40.", "pass"),
    ("Customers will pay $40. This has since been retracted.", "Customers will pay $40.", "open_question"),
    ("Not true: Customers will pay $40.", "Customers will pay $40.", "open_question"),
])
def test_only_an_uncut_buyer_statement_can_close_the_priced_intent_check(tmp_path, full, issued, outcome):
    from tests.corpus_harness import CapturingFixture
    from tests.test_skills import STRESS_ARGS, _post, _results, _source, branch_with_source, client_with_skills

    provider = CapturingFixture()
    client = client_with_skills(tmp_path, provider=provider)
    context = branch_with_source(client)
    source = _source(client, context, "Buyer note", full)
    start = full.index(issued)
    spans = [{"source_id": source["id"], "start": start, "end": start + len(issued)}]
    args = dict(STRESS_ARGS, willingness_to_buy={"excerpt_id": "ex_1"})
    response = _post(client, context, "stress", "req-intent-clip", args, spans)
    assert response.status_code == 200, response.text
    # The caller's permitted excerpt is never silently widened.
    assert [s["quote"] for s in provider.packets[0]["spans"]] == [issued]
    assert _results(response.json())["skeptic"] == outcome


@pytest.mark.parametrize("full, issued, topic, claim, flagged", [
    ("False: The buyer paid CAD 200.", "The buyer paid CAD 200.",
     "cash", "The buyer paid CAD 200.", True),
    ("The buyer paid CAD 200. Correction: this was not received.", "The buyer paid CAD 200.",
     "cash", "The buyer paid CAD 200.", True),
    ("Packets wait nine days.", "Packets wait nine days.", "wait_time", "The buyer paid CAD 200.", True),
    ("Packets wait nine days.", "Packets wait nine days.", "wait_time", "The buyer made a payment.", True),
    ("PO 11: Packets wait 9 days.", "Packets wait 9 days.", "wait_time", "Packets wait 9 days.", False),
    ("PO 11: CAD drawings wait 9 days.", "CAD drawings wait 9 days.",
     "wait_time", "CAD drawings wait 9 days.", False),
    ("The buyer paid CAD 200.", "The buyer paid CAD 200.", "cash", "The buyer paid CAD 200.", False),
])
def test_topic_input_cannot_bypass_payment_attribution(tmp_path, full, issued, topic, claim, flagged):
    from tests.corpus_harness import CapturingFixture
    from tests.test_skills import _post, _source, branch_with_source, client_with_skills

    provider = CapturingFixture()
    client = client_with_skills(tmp_path, provider=provider)
    context = branch_with_source(client)
    source = _source(client, context, "Ledger note", full)
    start = full.index(issued)
    spans = [{"source_id": source["id"], "start": start, "end": start + len(issued)}]
    args = {"scope": "evidence", "statements": [
        {"id": "s", "claim_topic": topic, "text": claim, "excerpt_id": "ex_1"},
    ]}
    response = _post(client, context, "audit", "req-payment-clip", args, spans)
    assert response.status_code == 200, response.text
    assert [s["quote"] for s in provider.packets[0]["spans"]] == [issued]
    unsupported = response.json()["payload"]["unsupported_statements"]
    assert [row["statement_id"] for row in unsupported] == (["s"] if flagged else [])


def test_incomplete_source_identity_is_not_interpreted_as_a_direct_statement():
    from hashlib import sha256

    text = "Customers will pay $40."
    digest = sha256(text.encode()).hexdigest()
    span = {"excerpt_id": "x", "source_id": "s", "quote": text, "start": 0,
            "end": len(text), "source_version_id": digest, "sha256": digest}
    args = {"scenarios": [{"id": "b", "kind": "skeptical_buyer"}], "willingness_to_buy": {"excerpt_id": "x"}}
    for key in ("source_version_id", "start", "end", "sha256"):
        partial = {k: v for k, v in span.items() if k != key}
        assert stress_review(args, [partial])["results"][0]["outcome"] == "open_question"
