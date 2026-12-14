"""Deterministic retrieval over the approved facts of one branch.

The assistant is given a bounded packet, not a corpus. This module orders what
is already permitted: an exact case key or artifact match first, then a matching
task or role, then a dated scope. It never adds a fact from another industry, and
it never ranks a private source because private spans are refused before this
runs (see actions._resolve_spans).
"""

from __future__ import annotations

import re
import unicodedata
from typing import Any

# Whole Han runs only, not arbitrary overlapping characters. Admit short
# operational acronyms explicitly, never substrings of longer Latin words.
_TOKEN = re.compile(r"[a-z0-9]{3,}|(?<!\w)(?:ap|po)(?!\w)|[\u3400-\u4dbf\u4e00-\u9fff]{2,}")


def _tokens(text: str) -> set[str]:
    return set(_TOKEN.findall(unicodedata.normalize("NFKC", text).lower()))


def _text_of(node: dict[str, Any]) -> str:
    data = node.get("data") or {}
    parts = [
        str(data.get("title") or ""),
        str(data.get("actor") or ""),
        str(data.get("owner") or ""),
        str(data.get("artifactIn") or ""),
        str(data.get("artifactOut") or ""),
        str(data.get("cohort") or ""),
        str(data.get("unitLabel") or ""),
        str(data.get("subject") or ""),
        str(data.get("period") or ""),
        str(data.get("decisionOwner") or ""),
    ]
    return " ".join(parts)


def rank_nodes(
    nodes: list[dict[str, Any]],
    query: str,
    case_key: str | None = None,
) -> list[dict[str, Any]]:
    """Order the packet's cards by how directly they answer the question.

    The score is explainable and stable: an exact case key or artifact match
    outweighs a shared task word, which outweighs a shared role word. Nothing is
    dropped; the order is what the caller uses to pick a neighbourhood.
    """
    wanted = _tokens(query)
    key = (case_key or "").strip().lower()
    ranked: list[dict[str, Any]] = []
    for node in nodes:
        data = node.get("data") or {}
        score = 0
        reasons: list[str] = []
        if key:
            for field in ("artifactIn", "artifactOut", "title"):
                if key and key in str(data.get(field) or "").lower():
                    score += 8
                    reasons.append(f"exact {field} match")
                    break
        family = data.get("family")
        if family == "evidence":
            # Evidence is ranked by its declared scope, never by quoted text,
            # because the text belongs to a source version the reviewer must open.
            scope = _tokens(
                " ".join(str(data.get(field) or "") for field in ("subject", "period", "eligibility", "units"))
            )
            overlap = len(wanted & scope)
            if overlap:
                score += 3 * overlap
                reasons.append("declared scope matches the question")
        else:
            overlap = len(wanted & _tokens(_text_of(node)))
            if overlap:
                score += overlap
                reasons.append("task or role words match")
        if score == 0:
            continue
        ranked.append(
            {
                "node_id": node.get("id"),
                "family": family,
                "score": score,
                "reason": "; ".join(reasons) or "no match",
            }
        )
    return sorted(ranked, key=lambda item: (-int(item["score"]), str(item["node_id"])))


def rank_spans(spans: list[dict[str, Any]], query: str) -> list[dict[str, Any]]:
    """Order the already-approved spans; the quote itself is the only text used."""
    wanted = _tokens(query)
    ranked = []
    for span in spans:
        overlap = len(wanted & _tokens(str(span.get("quote") or "")))
        ranked.append(
            {
                "excerpt_id": span.get("excerpt_id"),
                "source_id": span.get("source_id"),
                "score": overlap,
            }
        )
    return sorted(ranked, key=lambda item: (-int(item["score"]), str(item["excerpt_id"])))
