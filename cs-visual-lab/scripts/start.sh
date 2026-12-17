#!/bin/sh
# macOS / Linux 用起動スクリプト: 既定のブラウザで index.html を開きます(サーバー不要)。
DIR="$(cd "$(dirname "$0")/.." && pwd)"
if command -v open >/dev/null 2>&1; then open "$DIR/index.html"
elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$DIR/index.html"
else echo "ブラウザで次のファイルを開いてください: $DIR/index.html"; fi
