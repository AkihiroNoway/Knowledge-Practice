#!/usr/bin/env sh
# 単体テスト(必須)と E2E テスト(Playwright がある場合のみ)を実行する
cd "$(dirname "$0")/.." || exit 1
node --test tests/unit/*.test.mjs || exit 1
if node -e "require.resolve('playwright')" >/dev/null 2>&1 || node -e "import('playwright').then(()=>process.exit(0),()=>process.exit(1))" >/dev/null 2>&1; then
  node --test tests/e2e/*.test.mjs
else
  echo "[skip] Playwright が見つからないため E2E テストを省略しました(npm i -D playwright で導入可能)"
fi
