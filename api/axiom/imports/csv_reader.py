"""A bounded, streaming CSV reader that keeps a locator for every row.

The preview must be able to name the exact row behind a claim, so the reader
never drops the source line number. It also never loads an unbounded file: the
transport limit is enforced here, before any parsing.
"""

from __future__ import annotations

import csv
import io

MAX_BYTES = 5_000_000
MAX_ROWS = 50_000


class CsvProblem(ValueError):
    """A file that cannot be read as a CSV table at all."""


def read_csv(text: str, delimiter: str = ",") -> tuple[list[str], list[tuple[int, dict[str, str]]]]:
    """Return the header and (line number, row) pairs.

    Line numbers are 1-based positions in the *file* (the header is line 1), so a
    problem can be reopened in the source the operator pasted.
    """
    if len(text.encode("utf-8")) > MAX_BYTES:
        raise CsvProblem("Keep an import under 5 MB; stream a larger extract elsewhere first.")
    if not text.strip():
        raise CsvProblem("The file is empty.")
    reader = csv.reader(io.StringIO(text), delimiter=delimiter)
    try:
        header = next(reader)
    except StopIteration as error:  # pragma: no cover - guarded by the strip above
        raise CsvProblem("The file has no header row.") from error
    header = [name.strip().lstrip("\ufeff") for name in header]
    if not header or all(name == "" for name in header):
        raise CsvProblem("The first row must name the columns.")
    if len(set(header)) != len(header):
        raise CsvProblem("Two columns share a name; rename one before importing.")
    rows: list[tuple[int, dict[str, str]]] = []
    for index, values in enumerate(reader, start=2):
        if len(rows) >= MAX_ROWS:
            raise CsvProblem(f"This release previews at most {MAX_ROWS} rows.")
        if not values or all(value.strip() == "" for value in values):
            continue
        padded = values + [""] * (len(header) - len(values))
        rows.append((index, dict(zip(header, [value.strip() for value in padded]))))
    if not rows:
        raise CsvProblem("The file has a header but no data rows.")
    return header, rows
