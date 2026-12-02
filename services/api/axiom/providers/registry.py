"""Provider routes: deterministic replay for CI, hosted for opt-in live calls.

A fresh implementation per route. Replay is never substituted for a failed
hosted call: the run fails visibly and the reason names the route.
"""

from __future__ import annotations

from ..config import Settings
from ..domain.errors import unavailable
from .base import Provider


def provider_for(settings: Settings, requested: str) -> Provider:
    if requested == "replay":
        from .replay import ReplayProvider

        return ReplayProvider()
    if requested == "hosted":
        from .hosted import HostedProvider

        if not settings.hosted_api_key:
            raise unavailable(
                "the hosted provider was requested for this run but this deployment has no "
                "credential; no replay output was substituted")
        return HostedProvider(settings)
    raise unavailable(f"unknown provider route {requested!r}")
