#!/usr/bin/env bash
# 単体・API・結合テスト(Python 標準 unittest)を実行します。
# E2E(ブラウザ)テストは Node.js と Playwright が必要です: node tests/e2e/e2e.mjs
set -euo pipefail
cd "$(dirname "$0")/.."
python3 -m unittest discover -s tests -v "$@"
