"""Literal quote matching for an AXIOM source snapshot. Python 3.11+, standard library."""

from collections.abc import Mapping
from dataclasses import dataclass
from hashlib import sha256


def locate_quote(text: str, start: int, end: int, quote: str):
    if not (0 <= start < end <= len(text)):
        return "missing", None
    if len(quote.strip()) < 8 or len(quote) > 240:
        return "missing", None
    section = text[start:end]
    first = section.find(quote)
    if first < 0:
        return "missing", None
    if section.find(quote, first + 1) >= 0:
        return "ambiguous", None
    left = start + first
    return "matched", (left, left + len(quote))


@dataclass(frozen=True)
class Excerpt:
    """Local, immutable full source text and the only range sent for this excerpt."""

    text: str
    start: int
    end: int


@dataclass(frozen=True)
class QuoteAnchor:
    """Absolute Python code-point offsets. The end offset is exclusive."""

    source_version_id: str
    source_hash: str
    start: int
    end: int
    literal_quote: str


@dataclass(frozen=True)
class BoundQuote:
    """A quote bound to the server-issued excerpt range and source hash."""

    excerpt_id: str
    start: int
    end: int
    source_hash: str
    literal_quote: str


def locate_issued(
    span: Mapping[str, object],
    quote: str,
) -> tuple[str, BoundQuote | None]:
    """Resolve a quote against ONE server-issued excerpt.

    EVAL-1: a citation is resolved by the issued (source version, excerpt) pair,
    not by searching every span for the same words. The span carries the
    excerpt id and the source snapshot hash the server issued; the quote must
    occur exactly once inside that excerpt. "ambiguous" is a rejection, never a
    first-match binding.
    """
    text = str(span.get("quote", ""))
    base = int(span.get("start", 0))
    status, relative = locate_quote(text, 0, len(text), quote)
    if status != "matched" or relative is None:
        return status, None
    return (
        "matched",
        BoundQuote(
            excerpt_id=str(span.get("excerpt_id", "")),
            start=base + relative[0],
            end=base + relative[1],
            source_hash=str(span.get("sha256", "")),
            literal_quote=quote,
        ),
    )


def bind_quote(
    span: Mapping[str, object],
    quote: str,
) -> BoundQuote | None:
    """Bind a provider quote to a resolved packet span.

    The text search and the absolute-offset arithmetic belong to this module,
    not to the action layer. Callers treat ``None`` as a rejected citation.
    """
    status, bound = locate_issued(span, quote)
    return bound if status == "matched" else None


def verify_candidate(
    permitted: Mapping[tuple[str, str], Excerpt],
    source_version_id: str,
    excerpt_id: str,
    quote: str,
) -> tuple[str, QuoteAnchor | None]:
    """Build permitted from this request's authorized (source version, excerpt) pairs."""
    excerpt = permitted.get((source_version_id, excerpt_id))
    if excerpt is None:
        return "invalid_reference", None
    status, span = locate_quote(excerpt.text, excerpt.start, excerpt.end, quote)
    if span is None:
        return status, None
    start, end = span
    source_hash = sha256(excerpt.text.encode("utf-8")).hexdigest()
    return "matched", QuoteAnchor(source_version_id, source_hash, start, end, quote)
