#!/usr/bin/env bash
# Start the read-only dashboard backend. Configure via environment or a local .env (see ../../.env.example).
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p data logs
HOST="${DASHBOARD_HOST:-127.0.0.1}"
PORT="${DASHBOARD_PORT:-8000}"
exec python3 -m uvicorn app:app --host "$HOST" --port "$PORT"
