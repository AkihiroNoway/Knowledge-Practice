#!/usr/bin/env bash
# デモ起動: 実データとは別の ./demo-data にサンプルを読み込んで起動する
set -euo pipefail
cd "$(dirname "$0")/.."
[ -x .venv/bin/python ] || { echo "先に scripts/setup.sh を実行してください"; exit 1; }
.venv/bin/python -m pdrl --data-dir demo-data load-samples
exec .venv/bin/python -m pdrl --data-dir demo-data serve --port 8766 "$@"
