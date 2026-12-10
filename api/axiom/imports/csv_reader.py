"""A bounded, streaming CSV reader that keeps a locator for every row.

The preview must be able to name the exact row behind a claim, so the reader
never drops the source line number. It also never loads an unbounded file: the
transport limit is enforced here, before any parsing.
"""

from __future__ import annotations

import csv
import io
from typing import NamedTuple

MAX_BYTES = 5_000_000
MAX_ROWS = 50_000


class CsvProblem(ValueError):
    """A file that cannot be read as a CSV table at all."""


class CsvRow(NamedTuple):
    """One data record and where it sits in the file.

    R5-1: a record is not a line. A quoted field may contain line breaks, so one
    record can span several physical lines, and every line number after it is
    larger than the record count says. `line` is the physical line the record
    STARTS on (the header is line 1 when it is one line), `end_line` the line it
    ends on, and `record` its 1-based ordinal among the data records (blank
    records included, so it is the position the file itself gives it).
    """

    line: int
    row: dict[str, str]
    end_line: int
    record: int
    #: How many cells the record had before padding or truncation to the header.
    width: int


def read_csv(text: str, delimiter: str = ",") -> tuple[list[str], list[CsvRow]]:
    """Return the header and one `CsvRow` per non-blank data record.

    Line numbers are 1-based positions in the *file* as `csv.reader` consumed it
    (`line_num`), so a problem can be reopened in the source the operator pasted
    even when a quoted field spans lines.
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
    rows: list[CsvRow] = []
    # `line_num` is the number of lines consumed so far, so the next record starts
    # on the line after the last one ended (a header with a quoted line break
    # moves this too).
    previous_end = reader.line_num
    for record, values in enumerate(reader, start=1):
        start = previous_end + 1
        previous_end = reader.line_num
        if len(rows) >= MAX_ROWS:
            raise CsvProblem(f"This release previews at most {MAX_ROWS} rows.")
        if not values or all(value.strip() == "" for value in values):
            continue
        padded = values + [""] * (len(header) - len(values))
        rows.append(
            CsvRow(
                start,
                dict(zip(header, [value.strip() for value in padded])),
                previous_end,
                record,
                len(values),
            )
        )
    if not rows:
        raise CsvProblem("The file has a header but no data rows.")
    return header, rows
