#!/usr/bin/env sh
# AI Output Review Center 起動スクリプト (macOS / Linux)
#   ./start.sh            既定: http://127.0.0.1:8765/
#   ./start.sh --port 9000 --open
set -eu
cd "$(dirname "$0")"
PY="${PYTHON:-python3}"
if ! command -v "$PY" >/dev/null 2>&1; then
  echo "Python 3.9 以降が必要です。https://www.python.org/ からインストールしてください。" >&2
  exit 1
fi
"$PY" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)' || { echo "Python 3.9 以降が必要です。" >&2; exit 1; }
exec "$PY" -m aorc serve "$@"
