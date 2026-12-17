#!/usr/bin/env bash
# セットアップ確認スクリプト (macOS / Linux)。外部パッケージの導入は不要です。
set -euo pipefail
cd "$(dirname "$0")"
PY="${PYTHON:-python3}"
if ! command -v "$PY" >/dev/null 2>&1; then
  echo "Python 3.10 以上をインストールしてください: https://www.python.org/downloads/" >&2
  exit 1
fi
"$PY" - <<'PYCODE'
import sys
if sys.version_info < (3, 10):
    sys.exit(f"Python 3.10 以上が必要です(現在 {sys.version.split()[0]})")
import sqlite3
print(f"Python {sys.version.split()[0]} / SQLite {sqlite3.sqlite_version}: OK")
PYCODE
mkdir -p data
echo "自己診断テストを実行します..."
"$PY" -m unittest discover -s tests -t . -q
echo "セットアップ完了。./start.sh で起動します。"
