#!/usr/bin/env bash
# Thin wrapper around infra/scripts/pg.py.
#
# The real implementation is Python because starting PostgreSQL on Windows must
# use CREATE_NO_WINDOW | DETACHED_PROCESS. `pg_ctl start` (and a bare
# `postgres.exe`) allocate a visible console window that persists for the whole
# life of the server — that is the exact failure this wrapper prevents.
#
# Usage: bash infra/scripts/pg.sh start|stop|status|psql [args]|reset|init
set -euo pipefail
cd "$(dirname "$0")/../.."

if [ -x services/api/.venv/Scripts/python.exe ]; then
  PY="services/api/.venv/Scripts/python.exe"
elif [ -x services/api/.venv/bin/python ]; then
  PY="services/api/.venv/bin/python"
else
  PY="$(command -v python3 || command -v python)"
fi

exec "$PY" infra/scripts/pg.py "$@"
