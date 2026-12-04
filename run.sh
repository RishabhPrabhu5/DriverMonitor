#!/usr/bin/env bash
# Serve the dashboard on http://localhost:8765 (needed for webcam eye tracking).
# Usage: ./run.sh [port]
set -euo pipefail
cd "$(dirname "$0")"
PORT="${1:-8765}"
PY="$(command -v python3 || command -v python || true)"
if [ -z "$PY" ]; then
  echo "Python 3 is required (https://www.python.org/downloads/). Alternatively: npx serve dashboard -l $PORT" >&2
  exit 1
fi
echo "DriverMonitor dashboard → http://localhost:$PORT   (Ctrl+C to stop)"
exec "$PY" -m http.server "$PORT" --directory dashboard
