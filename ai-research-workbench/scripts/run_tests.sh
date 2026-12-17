#!/usr/bin/env bash
# テスト実行(macOS / Linux)
#   単体・結合テスト: Python 標準ライブラリ unittest(追加インストール不要)
#   画面E2Eテスト   : Node.js と Playwright がある場合のみ実行(--e2e 指定時)
set -uo pipefail
cd "$(dirname "$0")/.."
PY="${PYTHON:-python3}"
echo "== 単体・結合テスト =="
"$PY" -m unittest discover -s tests -t tests -v
rc=$?
if [ "${1:-}" = "--e2e" ]; then
  echo "== 画面E2Eテスト =="
  PYTHON="$PY" node tests/e2e/e2e_test.js || rc=1
fi
exit $rc
