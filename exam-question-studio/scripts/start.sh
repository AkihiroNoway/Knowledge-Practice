#!/usr/bin/env sh
# Original Exam Question Studio 起動スクリプト(macOS / Linux)
# 使い方: ./scripts/start.sh [--with-sample] [--port 8765] [--data-dir ./data]
set -e
cd "$(dirname "$0")/.."
PY=""
for c in python3 python; do
  if command -v "$c" >/dev/null 2>&1 && "$c" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)' 2>/dev/null; then
    PY="$c"; break
  fi
done
if [ -z "$PY" ]; then
  echo "Python 3.9 以上が見つかりません。https://www.python.org/ からインストールしてください。" >&2
  exit 1
fi
exec "$PY" -m eqs.server "$@"
