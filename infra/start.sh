#!/usr/bin/env bash
# One local start: the built client is mounted by the API (see README).
set -euo pipefail
cd "$(dirname "$0")/.."
exec uv run --project api python -m axiom serve --port "${AXIOM_PORT:-8000}"
