#!/usr/bin/env bash
# 単体・結合テスト(標準ライブラリの unittest のみ使用)。
#   ./scripts/run_tests.sh        Python のテスト
#   ./scripts/run_tests.sh --e2e  画面の E2E テストも実行(Node.js + Playwright が必要)
set -euo pipefail
cd "$(dirname "$0")/.."
PY="${PYTHON:-python3}"
"$PY" -m unittest discover -s tests -t . -v
if [ "${1:-}" = "--e2e" ]; then
  ./scripts/run_e2e.sh
fi
