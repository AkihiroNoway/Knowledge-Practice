#!/usr/bin/env bash
# 自動テスト (pytest)。OCR未導入の環境では OCR 実行テストはスキップされる
set -euo pipefail
cd "$(dirname "$0")/.."
exec .venv/bin/python -m pytest -q -rs tests "$@"
