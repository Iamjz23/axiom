"""Suite-wide fixtures."""

from __future__ import annotations

import dataclasses

import pytest

from axiom.config import Settings


@pytest.fixture(autouse=True)
def _legacy_unchecked_allowed(monkeypatch):
    """R1-5: the server refuses `legacy_unchecked` unless an operator enables it
    (`AXIOM_ALLOW_LEGACY_UNCHECKED=1`). Many route tests exercise the legacy path
    on purpose, so every test settings object enables it; the refusal itself is
    tested with the setting switched off explicitly."""
    original = Settings.for_test.__func__

    def for_test(cls, root):
        return dataclasses.replace(original(cls, root), allow_legacy_unchecked=True)

    monkeypatch.setattr(Settings, "for_test", classmethod(for_test))
