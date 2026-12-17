#!/usr/bin/env bash
# Document Quality Inspector 起動(macOS / Linux)
set -euo pipefail
cd "$(dirname "$0")/.."
[ -d .venv ] && . .venv/bin/activate
exec python -m dqi serve --open "$@"
