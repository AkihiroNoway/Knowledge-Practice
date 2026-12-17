#!/usr/bin/env bash
# 初回セットアップ: Python の確認、.env の作成(既存は上書きしない)、データ用フォルダの作成、テスト実行
set -euo pipefail
cd "$(dirname "$0")/.."
PY="${PYTHON:-python3}"
command -v "$PY" >/dev/null 2>&1 || { echo "Python 3.10 以上が必要です。https://www.python.org/ から導入してください。"; exit 1; }
"$PY" - <<'PYEOF'
import sqlite3, sys
if sys.version_info < (3, 10):
    sys.exit(f"Python 3.10 以上が必要です(現在 {sys.version.split()[0]})。")
if sqlite3.sqlite_version_info < (3, 30, 0):
    sys.exit(f"SQLite 3.30 以上が必要です(現在 {sqlite3.sqlite_version})。")
print(f"Python {sys.version.split()[0]} / SQLite {sqlite3.sqlite_version}: OK")
PYEOF
if [ ! -f .env ]; then cp .env.example .env; echo ".env を作成しました。"; else echo ".env は既に存在するため変更しません。"; fi
mkdir -p data
echo "単体・API テストを実行します..."
"$PY" -m unittest discover -s tests -t . -q
echo "セットアップ完了。起動: scripts/start.sh"
