#!/usr/bin/env bash
# 起動 (実データ用)。データは ./data に保存される (PDRL_DATA_DIR または --data-dir で変更可)
set -euo pipefail
cd "$(dirname "$0")/.."
[ -x .venv/bin/python ] || { echo "先に scripts/setup.sh を実行してください"; exit 1; }
exec .venv/bin/python -m pdrl serve "$@"
