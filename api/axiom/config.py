"""Settings resolved once, at the process boundary.

The app serves one operator on loopback. Data lives outside the source tree by
default only in the sense that it is gitignored; the default directory is
`data/` at the repository root so a backup is easy to find.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Mapping


def _flag(value: str | None) -> bool:
    return (value or "").strip().lower() in {"1", "true", "yes", "on"}


@dataclass(frozen=True)
class Settings:
    root: Path
    data_dir: Path
    db_path: Path
    web_dist: Path
    live_model: bool = False
    gemini_api_key: str | None = None
    gemini_model: str = "gemini-2.5-flash"
    max_output_tokens: int = 2048
    request_budget_microusd: int = 250_000
    daily_budget_microusd: int = 1_000_000

    @property
    def mode(self) -> str:
        """What the UI must label every generation with."""
        return "live" if (self.live_model and self.gemini_api_key) else "fixture"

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
        return cls(
            root=root,
            data_dir=data_dir,
            db_path=db_path,
            web_dist=Path(env.get("AXIOM_WEB_DIST") or (root / "web" / "dist")).resolve(),
            live_model=_flag(env.get("AXIOM_LIVE_MODEL")),
            gemini_api_key=env.get("GEMINI_API_KEY") or None,
            gemini_model=env.get("AXIOM_GEMINI_MODEL") or "gemini-2.5-flash",
            max_output_tokens=int(env.get("AXIOM_MAX_OUTPUT_TOKENS") or 2048),
            request_budget_microusd=int(
                env.get("AXIOM_REQUEST_BUDGET_MICROUSD") or 250_000
            ),
            daily_budget_microusd=int(
                env.get("AXIOM_DAILY_BUDGET_MICROUSD") or 1_000_000
            ),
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
