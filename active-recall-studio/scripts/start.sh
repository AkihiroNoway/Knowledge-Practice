#!/usr/bin/env bash
# Active Recall Studio 起動スクリプト(macOS / Linux)
# 使い方: ./scripts/start.sh [--port 8765] [--data-dir パス] [--no-browser]
set -euo pipefail
cd "$(dirname "$0")/.."
PY="${PYTHON:-}"
if [ -z "$PY" ]; then
  if [ -x ".venv/bin/python" ]; then PY=".venv/bin/python"
  elif command -v python3 >/dev/null 2>&1; then PY=python3
  else PY=python; fi
fi
"$PY" -c 'import sys; sys.exit(0 if sys.version_info >= (3,10) else 1)' || { echo "Python 3.10 以上が必要です。"; exit 1; }
exec "$PY" run.py "$@"
