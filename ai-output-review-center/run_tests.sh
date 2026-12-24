#!/usr/bin/env sh
# 自動テストを実行する (単体・API)。E2E は Playwright がある場合のみ実行する。
set -eu
cd "$(dirname "$0")"
PY="${PYTHON:-python3}"
echo "== 単体・APIテスト =="
"$PY" -m unittest discover -s tests -t . -v
if command -v node >/dev/null 2>&1 && node -e "require('playwright')" >/dev/null 2>&1; then
  echo "== 画面E2Eテスト =="
  node tests/e2e/e2e.js
else
  echo "== 画面E2Eテスト: Playwright が見つからないため省略しました(npm i playwright で導入可) =="
fi
