#!/usr/bin/env bash
# 起動スクリプト (macOS / Linux)。引数は run.py にそのまま渡します(例: ./start.sh --port 9000)。
cd "$(dirname "$0")"
exec "${PYTHON:-python3}" run.py "$@"
