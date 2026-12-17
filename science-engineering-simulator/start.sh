#!/bin/sh
# Science & Engineering Simulator 起動スクリプト(macOS / Linux)
cd "$(dirname "$0")" || exit 1
if command -v node >/dev/null 2>&1; then
  node scripts/serve.js "${1:-8765}" &
  PID=$!
  sleep 1
  URL="http://127.0.0.1:${1:-8765}/"
  (command -v open >/dev/null && open "$URL") || (command -v xdg-open >/dev/null && xdg-open "$URL") || echo "ブラウザで $URL を開いてください"
  wait $PID
else
  echo "Node.js が見つかりません。index.html をブラウザで直接開いても利用できます。"
  (command -v open >/dev/null && open index.html) || (command -v xdg-open >/dev/null && xdg-open index.html)
fi
