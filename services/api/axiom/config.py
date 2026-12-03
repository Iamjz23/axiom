"""Runtime settings. All configuration enters through the environment.

A deployment can run with no model credential at all (manual + deterministic
replay). That is the M0.1 requirement and the safe default: a missing optional
key must never block manual work or CI.
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

DEFAULT_DATABASE_URL = "postgresql://postgres@127.0.0.1:55432/axiom_dev"


def _bool(value: str | None, default: bool = False) -> bool:
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


@dataclass(frozen=True)
class Settings:
    database_url: str = DEFAULT_DATABASE_URL
    blob_root: Path = field(default_factory=lambda: Path(os.environ.get("AXIOM_BLOB_ROOT", ".local/blobs")))
    provider_mode: str = "replay"
    hosted_api_key: str | None = None
    hosted_base_url: str = "https://api.example.invalid/v1"
    hosted_model: str = "generic-fast-1"
    session_ttl_seconds: int = 60 * 60 * 12
    dev_auth_enabled: bool = True
    environment: str = "development"
    worker_token: str | None = None
    replay_speed: float = 0.0
    max_run_provider_calls: int = 3
    max_run_cost_microusd: int = 50_000
    max_run_elapsed_seconds: int = 90
    # One flag import is a foreground operation, so the cap is small enough that
    # an honest refusal beats a request that outlives its client.
    max_import_bytes: int = 8 * 1024 * 1024

    @classmethod
    def from_env(cls, env: dict[str, str] | None = None) -> "Settings":
        env = dict(os.environ if env is None else env)
        mode = (env.get("AXIOM_PROVIDER_MODE") or "replay").strip().lower()
        if mode not in {"replay", "hosted"}:
            mode = "replay"
        return cls(
            database_url=env.get("AXIOM_DATABASE_URL") or DEFAULT_DATABASE_URL,
            blob_root=Path(env.get("AXIOM_BLOB_ROOT") or ".local/blobs"),
            provider_mode=mode,
            hosted_api_key=env.get("AXIOM_HOSTED_API_KEY") or None,
            hosted_base_url=env.get("AXIOM_HOSTED_BASE_URL") or cls.hosted_base_url,
            hosted_model=env.get("AXIOM_HOSTED_MODEL") or cls.hosted_model,
            session_ttl_seconds=int(env.get("AXIOM_SESSION_TTL_SECONDS") or cls.session_ttl_seconds),
            dev_auth_enabled=_bool(env.get("AXIOM_DEV_AUTH", "1"), True),
            environment=env.get("AXIOM_ENV") or "development",
            worker_token=env.get("AXIOM_WORKER_TOKEN") or None,
            replay_speed=float(env.get("AXIOM_REPLAY_SPEED") or 0.0),
            max_run_provider_calls=int(env.get("AXIOM_MAX_RUN_CALLS") or cls.max_run_provider_calls),
            max_run_cost_microusd=int(env.get("AXIOM_MAX_RUN_COST") or cls.max_run_cost_microusd),
            max_run_elapsed_seconds=int(env.get("AXIOM_MAX_RUN_SECONDS") or cls.max_run_elapsed_seconds),
            max_import_bytes=int(env.get("AXIOM_MAX_IMPORT_BYTES") or cls.max_import_bytes),
        )

    def provider_status(self) -> dict[str, object]:
        """Which provider routes this deployment can actually serve."""
        return {
            "mode": self.provider_mode,
            "replay": True,
            "hosted": bool(self.hosted_api_key),
            "hosted_model": self.hosted_model if self.hosted_api_key else None,
        }
