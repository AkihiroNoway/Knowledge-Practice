#!/usr/bin/env sh
# AP Learning Studio 起動スクリプト (macOS / Linux)
# 使い方: ./scripts/start.sh [--port 8765] [--no-open]
cd "$(dirname "$0")/.." || exit 1
PY=""
for c in python3 python; do
  if command -v "$c" >/dev/null 2>&1 && "$c" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)' 2>/dev/null; then PY="$c"; break; fi
done
if [ -z "$PY" ]; then
  echo "Python 3.9 以上が見つかりません。https://www.python.org/ からインストールしてください。" >&2
  exit 1
fi
OPEN="--open"
ARGS=""
for a in "$@"; do
  if [ "$a" = "--no-open" ]; then OPEN=""; else ARGS="$ARGS $a"; fi
done
# shellcheck disable=SC2086
exec "$PY" -m apls $OPEN $ARGS
