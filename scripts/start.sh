#!/usr/bin/env bash
# 起動(ブラウザを自動で開く)。追加オプション例: scripts/start.sh --port 8800
cd "$(dirname "$0")/.."
exec "${PYTHON:-python3}" -m app --open "$@"
