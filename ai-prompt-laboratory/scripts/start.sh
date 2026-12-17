#!/usr/bin/env sh
# AI Prompt Laboratory 起動スクリプト(macOS / Linux)
cd "$(dirname "$0")/.." || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js が見つかりません。https://nodejs.org/ から Node.js 22 以上をインストールしてください。"; exit 1
fi
MAJOR=$(node -p "process.versions.node.split('.')[0]")
if [ "$MAJOR" -lt 22 ]; then echo "Node.js 22 以上が必要です(現在: $(node -v))"; exit 1; fi
if [ ! -f .env ] && [ -f .env.example ]; then echo "(任意) API連携を使う場合は .env.example を .env にコピーしてキーを設定してください。"; fi
PORT="${PORT:-8787}"
( sleep 1; URL="http://127.0.0.1:${PORT}/"; if command -v open >/dev/null 2>&1; then open "$URL"; elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$URL" >/dev/null 2>&1; fi ) &
exec node server/index.js
