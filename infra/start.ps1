# One local start on Windows: the built client is mounted by the API.
$ErrorActionPreference = "Stop"
Set-Location (Split-Path $PSScriptRoot -Parent)
$port = if ($env:AXIOM_PORT) { $env:AXIOM_PORT } else { "8000" }
uv run --project api python -m axiom serve --port $port
