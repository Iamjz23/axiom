"""Release identity (handbook M0.1).

One authoritative release version, mirrored by every package manifest and named
separately from the schema and engine versions. The failure this prevents is the
one the review found: package manifests at 3.0.0, the running API at 4.0.0 and a
stale `SCHEMA_VERSION = 1` in `__init__.py` while the database was at 13.

A manifest drift is a release-identity defect, so it fails here rather than being
noticed by a reader comparing four files by hand.
"""

from __future__ import annotations

import json
import re
import tomllib
from pathlib import Path

from fastapi.testclient import TestClient

from axiom import ENGINE_VERSION, RELEASE_VERSION, __version__
from axiom.config import Settings
from axiom.db import SCHEMA_VERSION
from axiom.main import create_app

ROOT = Path(__file__).resolve().parents[2]


def _json_version(relative: str) -> str:
    return json.loads((ROOT / relative).read_text(encoding="utf-8"))["version"]


def _toml_version(relative: str, package: str | None = None) -> str:
    document = tomllib.loads((ROOT / relative).read_text(encoding="utf-8"))
    if package is None:
        return document["project"]["version"]
    entry = next(item for item in document["package"] if item["name"] == package)
    return entry["version"]


def _web_engine_version() -> str:
    source = (ROOT / "web/src/engine/simulate.mjs").read_text(encoding="utf-8")
    match = re.search(r"ENGINE_VERSION = '([^']+)'", source)
    assert match, "the web engine must declare ENGINE_VERSION"
    return match.group(1)


def test_every_package_manifest_states_the_same_release() -> None:
    manifests = {
        "package.json": _json_version("package.json"),
        "web/package.json": _json_version("web/package.json"),
        "api/pyproject.toml": _toml_version("api/pyproject.toml"),
        "api/uv.lock": _toml_version("api/uv.lock", package="axiom-api"),
    }
    assert manifests == {name: RELEASE_VERSION for name in manifests}, manifests
    assert __version__ == RELEASE_VERSION


def test_the_engine_version_is_the_same_string_in_both_runtimes() -> None:
    assert ENGINE_VERSION == _web_engine_version()


def test_the_three_dimensions_are_separate_values() -> None:
    # A release is not a schema number, and the engine contract does not embed
    # the product version: bumping one must not silently rename another.
    assert isinstance(SCHEMA_VERSION, int) and SCHEMA_VERSION >= 1
    assert re.fullmatch(r"\d+\.\d+\.\d+", RELEASE_VERSION)
    assert "/" in ENGINE_VERSION
    assert RELEASE_VERSION not in ENGINE_VERSION


def test_health_names_every_dimension_with_its_own_field(tmp_path: Path) -> None:
    client = TestClient(create_app(Settings.for_test(tmp_path)))
    body = client.get("/api/health").json()
    assert body["release_version"] == RELEASE_VERSION
    assert body["version"] == RELEASE_VERSION  # the compatibility alias
    assert body["schema_version"] == SCHEMA_VERSION
    assert body["engine_version"] == ENGINE_VERSION
