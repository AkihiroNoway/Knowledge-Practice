#!/usr/bin/env sh
# 単体・API テスト (標準ライブラリのみ) と、可能なら画面 E2E テストを実行する。
cd "$(dirname "$0")/.." || exit 1
PY=python3; command -v python3 >/dev/null 2>&1 || PY=python
echo "== 単体・APIテスト =="
"$PY" -m unittest discover -s tests -t . -v || exit 1
if command -v node >/dev/null 2>&1; then
  echo "== 画面E2Eテスト (Playwright が必要) =="
  node tests/e2e/e2e.mjs
  code=$?
  if [ $code -eq 2 ]; then echo "Playwright 未導入のため E2E はスキップしました (未実施)"; exit 0; fi
  exit $code
else
  echo "Node.js がないため E2E はスキップしました (未実施)"
fi
