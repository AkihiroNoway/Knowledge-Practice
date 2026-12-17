#!/usr/bin/env bash
# AI Research Workbench 起動スクリプト(macOS / Linux)
# 使い方: ./scripts/start.sh [--port 9000] [--no-samples]
set -euo pipefail
cd "$(dirname "$0")/.."
PY="${PYTHON:-}"
if [ -z "$PY" ]; then
  for c in python3 python; do
    if command -v "$c" >/dev/null 2>&1; then PY="$c"; break; fi
  done
fi
if [ -z "$PY" ]; then
  echo "Python 3.9 以上が見つかりません。https://www.python.org/ からインストールしてください。" >&2
  exit 1
fi
"$PY" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)' || {
  echo "Python 3.9 以上が必要です(現在: $("$PY" --version 2>&1))" >&2; exit 1; }
exec "$PY" run.py --open "$@"
