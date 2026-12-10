"""Import capacity, enforced while receiving AND while parsing (DATA-2).

An upload cap that is only checked after the whole body is buffered is not a
limit, and a row/object cap that is only checked after a full parse is not a
bound on the parse. The receiving bound lives in the staging route (the body is
streamed against STAGING_LIMIT_BYTES), and this tracker is fed one parsed row at
a time so a file that crosses a structural bound is refused mid-parse with a
named cause rather than after it is fully materialized.
"""

from __future__ import annotations

from .csv_reader import MAX_BYTES, MAX_ROWS

#: One file may not carry more data records than the reader will parse.
MAX_RECORDS = MAX_ROWS
#: Distinct case keys one import may introduce.
MAX_DISTINCT_CASES = 20_000
#: Distinct business objects one import may name.
MAX_DISTINCT_OBJECTS = 50_000
#: Object links (event x object) one import may write.
MAX_OBJECT_LINKS = 200_000
#: Columns one file may declare.
MAX_COLUMNS = 200


class CapacityProblem(ValueError):
    """A structurally oversized import, with the dimension that was crossed."""

    def __init__(self, message: str, *, dimension: str, limit: int, actual: int):
        super().__init__(message)
        self.dimension = dimension
        self.limit = limit
        self.actual = actual
        self.details = {"dimension": dimension, "limit": limit, "actual": actual}


class CapacityTracker:
    """Incremental capacity state: one call per parsed row, no look-ahead."""

    def __init__(self, columns: int, *, file_digest: str | None = None, byte_length: int | None = None):
        if columns > MAX_COLUMNS:
            raise CapacityProblem(
                f"This file declares {columns} columns; one import may declare at most "
                f"{MAX_COLUMNS}. Split the extract before importing it.",
                dimension="columns",
                limit=MAX_COLUMNS,
                actual=columns,
            )
        self.file_digest = file_digest
        self.byte_length = byte_length
        self.records = 0
        self.cases: set[str] = set()
        self.objects: set[tuple[str, str]] = set()
        self.links = 0
        self.blank_objects = 0

    def add(self, item: dict) -> None:
        """Account one parsed row; raise as soon as a bound is crossed."""
        self.records += 1
        if self.records > MAX_RECORDS:
            raise CapacityProblem(
                f"This file carries more than {MAX_RECORDS:,} data records; one import previews "
                "at most that many. Split the extract before importing it.",
                dimension="records",
                limit=MAX_RECORDS,
                actual=self.records,
            )
        key = item.get("key")
        if key:
            self.cases.add(key)
            if len(self.cases) > MAX_DISTINCT_CASES:
                raise CapacityProblem(
                    f"This file names more than {MAX_DISTINCT_CASES:,} distinct cases; one import "
                    "may carry at most that many. Split the extract by period before importing it.",
                    dimension="distinct_cases",
                    limit=MAX_DISTINCT_CASES,
                    actual=len(self.cases),
                )
        links = item.get("event_objects") or ()
        if not links:
            self.blank_objects += 1
        for object_type, object_key in links:
            self.links += 1
            if self.links > MAX_OBJECT_LINKS:
                raise CapacityProblem(
                    f"This file would write more than {MAX_OBJECT_LINKS:,} object links; one "
                    "import may write at most that many.",
                    dimension="object_links",
                    limit=MAX_OBJECT_LINKS,
                    actual=self.links,
                )
            self.objects.add((object_type, object_key))
            if len(self.objects) > MAX_DISTINCT_OBJECTS:
                raise CapacityProblem(
                    f"This file names more than {MAX_DISTINCT_OBJECTS:,} distinct objects; one "
                    "import may name at most that many.",
                    dimension="distinct_objects",
                    limit=MAX_DISTINCT_OBJECTS,
                    actual=len(self.objects),
                )

    def report(self) -> dict:
        return {
            "bytes": self.byte_length,
            "byte_limit": MAX_BYTES,
            "records": self.records,
            "record_limit": MAX_RECORDS,
            "distinct_cases": len(self.cases),
            "case_limit": MAX_DISTINCT_CASES,
            "object_links": self.links,
            "link_limit": MAX_OBJECT_LINKS,
            "distinct_objects": len(self.objects),
            "object_limit": MAX_DISTINCT_OBJECTS,
            "blank_object_rows": self.blank_objects,
            "within": True,
            "basis": (
                "Checked incrementally while parsing; the receiving cap is enforced while the "
                "body streams to staging."
            ),
        }


__all__ = [
    "CapacityProblem",
    "CapacityTracker",
    "MAX_COLUMNS",
    "MAX_DISTINCT_CASES",
    "MAX_DISTINCT_OBJECTS",
    "MAX_OBJECT_LINKS",
    "MAX_RECORDS",
]
