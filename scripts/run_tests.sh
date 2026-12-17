#!/usr/bin/env bash
# テスト実行。--e2e を付けるとブラウザ E2E テスト(Node.js + Playwright が必要)も実行する。
set -euo pipefail
cd "$(dirname "$0")/.."
"${PYTHON:-python3}" -m unittest discover -s tests -t . -v
if [ "${1:-}" = "--e2e" ]; then node tests/e2e/e2e.mjs; fi
