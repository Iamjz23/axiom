"""Stable person identity for independence checks (W3a).

An independent review is only independent if the reviewer is a different person
from the recorder. A casefold-only comparison misses `Dana  Ortiz`, `dana ortiz.`
and `DANA@Example.com` versus `dana@example.com`. Names are compared after
Unicode compatibility folding, case folding, whitespace collapse and the removal
of surrounding punctuation; when both sides carry a stable reference (a user id
or an email), the references alone decide.
"""

from __future__ import annotations

import re
import unicodedata

_PUNCTUATION = re.compile(r"[\s\.,;:_\-]+")


def normalize_identity(value: str | None) -> str:
    text = unicodedata.normalize("NFKC", str(value or "")).casefold().strip()
    if "@" in text:
        local, _, domain = text.partition("@")
        return f"{local.strip()}@{domain.strip()}"
    return _PUNCTUATION.sub(" ", text).strip()


def same_person(
    name_a: str | None,
    name_b: str | None,
    ref_a: str | None = None,
    ref_b: str | None = None,
) -> bool:
    """True when two records name one person.

    Both references present: they decide (two people can share a display name).
    Otherwise the normalized display names decide, and a missing name is never
    "the same" as anything.
    """
    ref_a_n, ref_b_n = normalize_identity(ref_a), normalize_identity(ref_b)
    if ref_a_n and ref_b_n:
        return ref_a_n == ref_b_n
    a, b = normalize_identity(name_a), normalize_identity(name_b)
    if a and b and a == b:
        return True
    # A reference on one side may equal the other side's display name or email.
    return bool((ref_a_n and ref_a_n == b) or (ref_b_n and ref_b_n == a))


__all__ = ["normalize_identity", "same_person"]
