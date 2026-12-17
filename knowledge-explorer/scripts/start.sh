#!/usr/bin/env sh
# Knowledge Explorer 起動スクリプト(macOS / Linux)
# Node.js があれば server.mjs、なければ Python 3 の http.server で app/ を配信する。
cd "$(dirname "$0")/.." || exit 1
PORT="${1:-8765}"
if command -v node >/dev/null 2>&1; then
  exec node server.mjs --port "$PORT"
elif command -v python3 >/dev/null 2>&1; then
  echo "Node.js が見つからないため Python 3 で起動します: http://127.0.0.1:$PORT/"
  exec python3 -m http.server "$PORT" --bind 127.0.0.1 --directory app
else
  echo "Node.js(18 以上)または Python 3 をインストールしてください。" >&2
  exit 1
fi
