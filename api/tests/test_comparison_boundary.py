"""Use the same named, bounded perturbations as the client, not exported aliases."""
import json
from copy import deepcopy
from pathlib import Path

import pytest

from axiom.graph import GraphIn


STUDIO = Path(__file__).parents[2] / "fixtures/studio"
DICTIONARY = json.loads((STUDIO / "comparison-boundaries-v1.json").read_text("utf-8"))
DEMAND = {
    "title": "title", "owner": "decisionOwner", "unit": "unitLabel", "work": "unitOfWork",
    "cohort": "cohort", "period": "period", "quality": "qualityFloor", "load": "committedLoad",
    "outcome": "outcomeDefinition", "buyer_deadline": "buyerMaxDays", "price": "unitPriceCents",
    "promised": "promisedDays",
}
GATE = {
    "reviewer": "reviewer", "measurement": "measured", "policy_source": "sourceId",
    "condition": "condition", "gate_state": "state",
}


def build(base, changes):
    assert base in ("serial", "ap", "ap-plan", "ap-joint", "bike-joint")
    if base in ("serial", "ap"):
        g = json.loads((STUDIO / "ap.axiom.json").read_text("utf-8"))["graph"]
    else:
        g = json.loads((STUDIO / f"{base}.graph.json").read_text("utf-8"))
    if base == "serial":
        keep = {"ap-demand", "ap-intake", "ap-clerk", "ap-outcome"}
        g["nodes"] = [n for n in g["nodes"] if n["id"] in keep]
        g["edges"] = [e for e in g["edges"] if e["id"] in {
            "ap-demand-intake", "ap-intake-split", "ap-clerk-intake"}]
        next(e for e in g["edges"] if e["id"] == "ap-intake-split")["target"] = "ap-outcome"
    cards = {n["id"]: n["data"] for n in g["nodes"]}

    def card(family):
        return next(c for c in cards.values() if c["family"] == family)

    if base == "serial":
        cards["ap-intake"].update(batchSize=1, setupSeconds=0, reworkBps=0,
                                  unitCents=0, repeatCents=0, setupCents=0)
    d, end = card("demand"), card("economics")
    rules = end["gates"] = [
        dict(id="release_test", state="pass", reviewer="Desk reviewer"),
        dict(id="filing_test", state="pass", reviewer="Filing reviewer"),
    ]
    for change in changes:
        key, value = change["field"], change["value"]
        if key in DEMAND:
            d[DEMAND[key]] = value
        elif key in GATE:
            rules[0][GATE[key]] = value
        elif key == "unavailable":
            return None
        elif key == "omit_owner":
            d.pop("decisionOwner", None)
        elif key == "payer":
            end["perspective"] = value
        elif key == "currency":
            d["currency"] = end["currency"] = value
        elif key == "gate_sequence":
            rules.reverse()
        elif key == "gate_carrier":
            d["gates"] = end.pop("gates")
        elif key == "gate_duplicate":
            d["gates"] = deepcopy(rules)
        elif key == "capacity":
            card("constraint")["availableSeconds"] = value
        elif key == "order":
            cards["ap-split"]["order"] = value
        elif key == "placement":
            cards["ap-approval"]["holdPlacement"] = value
        elif key == "resource":
            cards["ap-sign"]["extraResources"][0]["resourceId"] = value
        elif key == "retry":
            cards["ap-sign"]["retryEvents"] = [dict(ordinal=value, caseId="se-1",
                                                    trigger="verification_failed", secondOutcome="pass")]
        elif key == "geometry":
            g["nodes"][0]["position"]["x"] += value
        elif key == "edge_identity":
            g["edges"][0]["id"] = value
        elif key == "card_order":
            g["nodes"].reverse()
        elif key in ("identity", "observed_source", "swap_observed"):
            for c in cards.values():
                if c["family"] == "decision":
                    rows = c["observedCases"]
                    if key == "swap_observed":
                        rows[2], rows[4] = rows[4], rows[2]
                    else:
                        rows[2]["id" if key == "identity" else "source"] = value
        else:
            raise AssertionError(key)
    return GraphIn.model_validate(g)


@pytest.mark.parametrize("case", DICTIONARY["cases"], ids=lambda row: row["id"])
def test_shared_raw_scope(case):
    from axiom.comparison_boundary import classify_pair
    assert DICTIONARY["version"] == "comparison-boundaries/1"
    a = build(case["base"], case["left"])
    b = build(case["base"], case["right"])
    for left, right in ((a, b), (b, a)):
        result = classify_pair(left, right, case["purpose"])
        assert result.level == case["level"]
        assert result.reasons == (() if case["reason"] is None else (case["reason"],))


def test_raw_policy_is_not_a_label_and_arithmetic_is_not_approval():
    from axiom.comparison_boundary import classify_pair
    a = build("ap-joint", [{"field": "reviewer", "value": None}])
    assert classify_pair(a, a, "portable").level == "matched"
    assert classify_pair(a, a, "recommendation").reasons == ("unknown_reviewer",)
    b = build("ap-joint", [{"field": "owner", "value": "PRIVATE"},
                           {"field": "reviewer", "value": "PRIVATE"},
                           {"field": "measurement", "value": "PRIVATE"}])
    boundary = classify_pair(a, b, "portable")
    assert boundary.reasons == ("owner", "reviewer", "measurement")
    assert "PRIVATE" not in str(boundary)
    assert classify_pair(GraphIn(), a, "portable").level == "unavailable"
    with pytest.raises(ValueError):
        classify_pair(a, a, "invalid")
