"""AXIOM local service.

The build carries four version dimensions and they are deliberately separate
(handbook M0.1). Only the first is a product release:

* **release** — `RELEASE_VERSION`, the build a person installs. Mirrored by the
  three package manifests and asserted equal by `api/tests/test_version_identity.py`.
* **schema** — `db.SCHEMA_VERSION`, the SQLite migration number. A migration never
  changes the release identity and a release bump never implies a migration.
* **engine** — `ENGINE_VERSION`, the arithmetic contract a frozen run pins. An
  engine change is a new engine version, not a new product version.
* **graph** — the board serialization version in `web/src/domain/snapshot.ts`.

The stale `SCHEMA_VERSION = 1` that lived here contradicted `db.py` (13) and was
never read; it is deleted rather than left as a second answer.
"""

RELEASE_VERSION = "4.3.0"

#: Historical name kept because FastAPI, the health payload and existing clients
#: read it. It is an alias, not a second source: there is one assignment above.
__version__ = RELEASE_VERSION

ENGINE_VERSION = "serial-week/1"
