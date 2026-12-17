#!/usr/bin/env bash
# テスト一式を実行(要: requirements-dev.txt)
set -euo pipefail
cd "$(dirname "$0")/.."
[ -d .venv ] && . .venv/bin/activate
python -m pytest -q "$@"
