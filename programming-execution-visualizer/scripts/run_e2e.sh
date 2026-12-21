#!/usr/bin/env bash
# 画面の E2E テスト。Node.js と Playwright(Chromium)が必要。
set -euo pipefail
cd "$(dirname "$0")/.."
PY="${PYTHON:-python3}"
TMP="$(mktemp -d)"
"$PY" -m pev --mode custom --port 8791 --data-dir "$TMP/custom" > "$TMP/custom.log" 2>&1 &
P1=$!
"$PY" -m pev --mode samples --port 8792 --data-dir "$TMP/samples" > "$TMP/samples.log" 2>&1 &
P2=$!
trap 'kill $P1 $P2 2>/dev/null || true; rm -rf "$TMP"' EXIT
sleep 1.5
node tests/e2e/ui_test.js
