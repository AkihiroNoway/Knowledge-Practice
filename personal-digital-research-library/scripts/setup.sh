#!/usr/bin/env bash
# セットアップ (macOS / Linux): 仮想環境を作成し依存パッケージを導入する
set -euo pipefail
cd "$(dirname "$0")/.."
PY="${PYTHON:-python3}"
"$PY" -c 'import sys; assert sys.version_info >= (3, 10), "Python 3.10 以上が必要です"' || exit 1
if [ ! -d .venv ]; then
  "$PY" -m venv .venv
fi
.venv/bin/python -m pip install --upgrade pip >/dev/null
.venv/bin/python -m pip install -r requirements.txt
if [ "${1:-}" = "--with-ocr" ]; then
  .venv/bin/python -m pip install -r requirements-ocr.txt
  echo "OCR: Tesseract 本体と日本語データも必要です (macOS: brew install tesseract tesseract-lang / Ubuntu: sudo apt install tesseract-ocr-jpn)"
fi
if [ "${1:-}" = "--dev" ]; then
  .venv/bin/python -m pip install -r requirements-dev.txt -r requirements-ocr.txt
fi
.venv/bin/python -m pdrl check
echo
echo "セットアップ完了。起動: scripts/start.sh  (サンプルで試す: scripts/start-demo.sh)"
