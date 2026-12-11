"""Settings resolved once, at the process boundary.

The app serves one operator on loopback. Data lives outside the source tree by
default only in the sense that it is gitignored; the default directory is
`data/` at the repository root so a backup is easy to find.

Two provider families exist behind one seam: `fixture` (offline, the release
contract) and a hosted `opencode` (OpenCode Go, OpenAI-compatible) or `gemini`
adapter. A hosted adapter is only selected when live mode is on *and* its key is
present; anything else falls back to the fixture provider, which is why the app
works with no credentials at all.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Mapping

# OpenCode Go: OpenAI-compatible text models, key from the OpenCode console.
OPENCODE_BASE_URL = "https://opencode.ai/inference/go/v1"
OPENCODE_DEFAULT_MODEL = "deepseek-v4.1-flash"
GEMINI_DEFAULT_MODEL = "gemini-2.5-flash"

_ALIASES = {
    "opencode": "opencode",
    "opencode-go": "opencode",
    "go": "opencode",
    "gemini": "gemini",
    "fixture": "fixture",
}


def _flag(value: str | None) -> bool:
    return (value or "").strip().lower() in {"1", "true", "yes", "on"}


@dataclass(frozen=True)
class Settings:
    root: Path
    data_dir: Path
    db_path: Path
    web_dist: Path
    live_model: bool = False
    provider_name: str = "fixture"
    provider_api_key: str | None = None
    provider_base_url: str = OPENCODE_BASE_URL
    provider_model: str = OPENCODE_DEFAULT_MODEL
    gemini_api_key: str | None = None
    gemini_model: str = GEMINI_DEFAULT_MODEL
    # Measured: one Deconstruct at max effort spent 615 prompt + 8,738 completion
    # tokens, 8,542 of them reasoning. A smaller budget truncates the JSON.
    max_output_tokens: int = 65536
    # Reasoning models bill reasoning tokens as output; "max" is the deepest
    # effort DeepSeek V4.1 Flash advertises (low | high | max).
    reasoning_effort: str = "max"
    # Max effort is slow and unbounded in practice: measured 12 s to over 300 s
    # for a real workbench packet. The request gets room; the UI stays pending.
    provider_timeout_seconds: int = 900
    request_budget_microusd: int = 250_000
    daily_budget_microusd: int = 1_000_000
    # R1-5: a freeze without the displayed fingerprint skips the stale check.
    # Off by default; a caller may only say `legacy_unchecked` when the operator
    # turned this on (AXIOM_ALLOW_LEGACY_UNCHECKED=1).
    allow_legacy_unchecked: bool = False

    @property
    def provider_ready(self) -> bool:
        """Whether the selected hosted provider has the credential it needs."""
        if self.provider_name == "opencode":
            return bool(self.provider_api_key)
        if self.provider_name == "gemini":
            return bool(self.gemini_api_key)
        return False

    @property
    def mode(self) -> str:
        """What the UI must label every generation with."""
        return "live" if (self.live_model and self.provider_ready) else "fixture"

    @property
    def provider_label(self) -> str:
        """A label safe to show: the provider and model, never the key."""
        if self.mode != "live":
            return "fixture"
        model = self.provider_model if self.provider_name == "opencode" else self.gemini_model
        return f"{self.provider_name}:{model}"

    @classmethod
    def from_env(
        cls,
        env: Mapping[str, str] | None = None,
        root: Path | None = None,
    ) -> "Settings":
        env = os.environ if env is None else env
        root = (root or Path(__file__).resolve().parents[2]).resolve()
        data_dir = Path(env.get("AXIOM_DATA_DIR") or (root / "data")).expanduser().resolve()
        db_path = Path(env.get("AXIOM_DB") or (data_dir / "axiom.db")).expanduser().resolve()

        opencode_key = (env.get("OPENCODE_API_KEY") or env.get("AXIOM_PROVIDER_KEY") or "").strip() or None
        gemini_key = (env.get("GEMINI_API_KEY") or "").strip() or None
        requested = _ALIASES.get((env.get("AXIOM_PROVIDER") or "").strip().lower())
        # An explicit AXIOM_PROVIDER wins; otherwise the key that exists decides,
        # and OpenCode is preferred when both are present.
        if requested is None:
            if opencode_key:
                requested = "opencode"
            elif gemini_key:
                requested = "gemini"
            else:
                requested = "fixture"

        return cls(
            root=root,
            data_dir=data_dir,
            db_path=db_path,
            web_dist=Path(env.get("AXIOM_WEB_DIST") or (root / "web" / "dist")).resolve(),
            live_model=_flag(env.get("AXIOM_LIVE_MODEL")),
            provider_name=requested,
            provider_api_key=opencode_key,
            provider_base_url=(env.get("AXIOM_PROVIDER_BASE_URL") or OPENCODE_BASE_URL).rstrip("/"),
            provider_model=env.get("AXIOM_PROVIDER_MODEL") or OPENCODE_DEFAULT_MODEL,
            gemini_api_key=gemini_key,
            gemini_model=env.get("AXIOM_GEMINI_MODEL") or GEMINI_DEFAULT_MODEL,
            max_output_tokens=int(env.get("AXIOM_MAX_OUTPUT_TOKENS") or 65536),
            reasoning_effort=(env.get("AXIOM_REASONING_EFFORT") or "max").strip() or "max",
            provider_timeout_seconds=int(env.get("AXIOM_PROVIDER_TIMEOUT_SECONDS") or 900),
            request_budget_microusd=int(
                env.get("AXIOM_REQUEST_BUDGET_MICROUSD") or 250_000
            ),
            daily_budget_microusd=int(
                env.get("AXIOM_DAILY_BUDGET_MICROUSD") or 1_000_000
            ),
            allow_legacy_unchecked=_flag(env.get("AXIOM_ALLOW_LEGACY_UNCHECKED")),
        )

    @classmethod
    def for_test(cls, root: Path) -> "Settings":
        root = Path(root)
        return cls(
            root=root,
            data_dir=root / "data",
            db_path=root / "data" / "axiom.db",
            web_dist=root / "dist",
        )
