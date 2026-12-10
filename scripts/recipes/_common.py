"""Shared provenance helpers for the pinned source recipes (handbook W7a/D-71).

Each recipe reads a local copy of a public source, never the network. The output
record names the publisher, the dataset id, the exact file/version, its licence,
the retrieval date, the SHA-256 of the bytes actually read, the transform version
and the row counts, so a later reader can recreate the derivation or prove that
the fixture is synthetic.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def provenance(**fields: object) -> dict:
    base = {
        "generated_by": "scripts/recipes",
        "network": "not used: this run reads a local copy only",
    }
    base.update(fields)
    return base
