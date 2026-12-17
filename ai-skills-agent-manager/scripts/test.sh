#!/usr/bin/env bash
# 単体・結合テスト(標準ライブラリのみ)。E2E は Node.js と Playwright がある場合に --e2e で実行。
set -euo pipefail
cd "$(dirname "$0")/.."
python3 -m unittest discover -s tests -t . -v
if [[ "${1:-}" == "--e2e" ]]; then
  DATA=$(mktemp -d); PORT=8811
  python3 -c "import sys; sys.path.insert(0,'tests'); from helpers import make_zip; open('$DATA/evil.zip','wb').write(make_zip([('SKILL.md','x'),('../evil.md','y')]))"
  python3 run.py --data-dir "$DATA/data" --with-samples --port $PORT > "$DATA/server.log" 2>&1 &
  PID=$!; trap 'kill $PID' EXIT; sleep 2
  node tests/e2e/ui_smoke.mjs "http://localhost:$PORT" docs/screenshots "$DATA/evil.zip"
fi
