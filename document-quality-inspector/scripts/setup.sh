#!/usr/bin/env bash
# Document Quality Inspector セットアップ(macOS / Linux)
set -euo pipefail
cd "$(dirname "$0")/.."
PY=${PYTHON:-python3}
"$PY" -c 'import sys; assert sys.version_info >= (3, 10), "Python 3.10 以上が必要です"'
[ -d .venv ] || "$PY" -m venv .venv
. .venv/bin/activate
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
python -m pip install -e . --no-deps
if [ "${1:-}" = "--dev" ]; then python -m pip install -r requirements-dev.txt; fi
echo "セットアップが完了しました。scripts/start.sh で起動します。"
command -v soffice >/dev/null 2>&1 || echo "注意: LibreOffice(soffice)が見つかりません。描画検査は「未実施」になります(任意)。"
