"""Shared provenance helpers for the pinned source recipes (handbook W7a/D-71).

Each recipe reads a local copy of a public source, never the network. The output
record names the publisher, the dataset id, the exact file/version, its licence,
the retrieval date, the SHA-256 of the bytes actually read, the transform version
and the row counts, so a later reader can recreate the derivation or prove that
the fixture is synthetic.
"""

from __future__ import annotations

import csv
import hashlib
import json
from datetime import date
from pathlib import Path


MAX_CSV_BYTES = 128 * 1024 * 1024
MAX_CSV_RECORD = 64 * 1024
MAX_CSV_ROWS = 1_000_000
MAX_PROFILE_BYTES = 2 * 1024 * 1024


class Source:
    """Bound and hash the same bytes that the recipe consumes, in one pass."""

    def __init__(self, path: Path, args):
        self.path = path
        self.digest = hashlib.sha256()
        self.expected = args.sha256
        if path.resolve() == Path(args.out).resolve():
            raise SystemExit("source and output must be different files")
        if not args.fixture:
            if not self.expected:
                raise SystemExit("a public extract needs its original --sha256")
            try:
                date.fromisoformat(args.retrieval_date)
            except ValueError:
                raise SystemExit("a public extract needs --retrieval-date YYYY-MM-DD") from None

    def checksum(self) -> str:
        actual = self.digest.hexdigest()
        if self.expected is not None and self.expected.lower() != actual:
            raise SystemExit("source checksum mismatch")
        return actual

    def profile(self) -> dict:
        with self.path.open("rb") as handle:
            data = handle.read(MAX_PROFILE_BYTES + 1)
        if len(data) > MAX_PROFILE_BYTES:
            raise SystemExit("profile file exceeds 2 MiB")
        self.digest.update(data)
        return json.loads(data.decode("utf-8-sig"))

    def rows(self, required: list[str]):
        # Bound a complete CSV record, including all its quoted physical lines,
        # before the parser can allocate an unbounded field or column list.
        record_bytes = 0

        def lines(handle):
            nonlocal record_bytes
            size = 0
            while raw := handle.readline(MAX_CSV_RECORD + 1):
                record_bytes += len(raw)
                if record_bytes > MAX_CSV_RECORD:
                    raise SystemExit("CSV record exceeds 64 KiB")
                first = size == 0
                size += len(raw)
                if size > MAX_CSV_BYTES:
                    raise SystemExit("CSV file exceeds 128 MiB")
                self.digest.update(raw)
                yield raw.decode("utf-8-sig" if first else "utf-8")

        with self.path.open("rb") as handle:
            reader = csv.reader(lines(handle), strict=True)
            names = next(reader, [])
            missing = [name for name in required if name not in names]
            if missing:
                raise SystemExit("missing columns: " + ", ".join(missing))
            if len(names) != len(set(names)):
                raise SystemExit("duplicate CSV header")
            record_bytes = 0
            for number, values in enumerate(reader, 1):
                record_bytes = 0
                if number > MAX_CSV_ROWS:
                    raise SystemExit("CSV row limit exceeded")
                if not values:
                    continue
                if len(values) != len(names):
                    raise SystemExit(f"wrong column count on record {number}")
                yield dict(zip(names, values, strict=True))


def write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def provenance(**fields: object) -> dict:
    base = {
        "generated_by": "scripts/recipes",
        "input_policy": "bounded-local-extract/1",
        "network": "not used: this run reads a local copy only",
    }
    base.update(fields)
    return base
