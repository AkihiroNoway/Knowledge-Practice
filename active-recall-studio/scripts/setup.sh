#!/usr/bin/env bash
# Active Recall Studio セットアップ(macOS / Linux)
# アプリ本体は Python 標準ライブラリのみで動作します。
# --with-ai を付けると .venv を作成し、AI評価用の Anthropic SDK を導入します(任意)。
set -euo pipefail
cd "$(dirname "$0")/.."
command -v python3 >/dev/null 2>&1 || { echo "python3 が見つかりません。Python 3.10 以上をインストールしてください。"; exit 1; }
python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3,10) else 1)' || { echo "Python 3.10 以上が必要です(現在: $(python3 --version))。"; exit 1; }
python3 -c 'import sqlite3, json; c=sqlite3.connect(":memory:"); c.execute("select json_each.value from json_each(\"[1]\")")' || { echo "この Python の SQLite は JSON1 拡張に対応していません。"; exit 1; }
mkdir -p data
echo "Python: $(python3 --version)  ... OK"
if [ "${1:-}" = "--with-ai" ]; then
  python3 -m venv .venv
  .venv/bin/python -m pip install --upgrade pip >/dev/null
  .venv/bin/python -m pip install -r requirements-ai.txt
  echo "AI評価用の SDK を .venv に導入しました。"
fi
echo "セットアップ完了。起動: ./scripts/start.sh"
