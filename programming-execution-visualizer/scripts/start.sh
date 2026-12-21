#!/usr/bin/env bash
# 起動スクリプト(macOS / Linux)。
#   ./scripts/start.sh            サンプル限定モード(既定・推奨)
#   ./scripts/start.sh custom     自由入力モード(任意コードを制限付きで実行)
#   追加の引数はそのまま渡されます(例: ./scripts/start.sh samples --port 9000)
set -euo pipefail
cd "$(dirname "$0")/.."
PY="${PYTHON:-python3}"
if ! command -v "$PY" >/dev/null 2>&1; then
  echo "Python 3 が見つかりません。https://www.python.org/ からインストールしてください。" >&2
  exit 1
fi
"$PY" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)' || {
  echo "Python 3.11 以上が必要です。現在: $("$PY" --version)" >&2
  exit 1
}
MODE="${1:-samples}"
shift || true
exec "$PY" -m pev --mode "$MODE" --open "$@"
