#!/usr/bin/env bash
# 起動スクリプト(macOS / Linux)。引数はそのまま run.py に渡す。例: ./scripts/start.sh --with-samples --open
set -euo pipefail
cd "$(dirname "$0")/.."
PY="${PYTHON:-python3}"
if ! command -v "$PY" >/dev/null 2>&1; then echo "Python 3.10 以上をインストールしてください。" >&2; exit 1; fi
exec "$PY" run.py "$@"
