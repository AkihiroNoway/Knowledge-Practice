#!/bin/sh
# 全テストを実行します。E2E は Playwright(Chromium)がある環境でのみ実行します。
set -e
cd "$(dirname "$0")/.."
echo "== 単体テスト(Node.js 18 以上)"; node --test tests/unit/*.test.js
if command -v python3 >/dev/null 2>&1; then echo "== SQLite 照合テスト"; python3 tests/oracle/sqlite_oracle.py 600; else echo "python3 がないため SQLite 照合テストを省略しました(未実行)"; fi
if node -e "require('playwright')" 2>/dev/null; then echo "== 画面の自動検査(E2E)"; node --test tests/e2e/*.test.js; else echo "Playwright がないため E2E を省略しました(未実行)。npm i -D playwright && npx playwright install chromium で導入できます"; fi
