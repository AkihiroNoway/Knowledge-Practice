#!/usr/bin/env bash
# テスト一式の実行。E2E は Node.js と playwright がある場合のみ実行します。
set -uo pipefail
cd "$(dirname "$0")"
PY="${PYTHON:-python3}"
"$PY" -m unittest discover -s tests -t . -v
UNIT=$?
E2E=0
if command -v node >/dev/null 2>&1; then
  NODE_PATH="${NODE_PATH:-$(npm root -g 2>/dev/null)}" node tests/e2e/ui_e2e.js
  E2E=$?
else
  echo "SKIP: Node.js がないため画面テスト(E2E)は実行しません。"
fi
[ $UNIT -eq 0 ] && [ $E2E -eq 0 ]
