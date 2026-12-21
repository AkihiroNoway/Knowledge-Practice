#!/usr/bin/env bash
# 手動バックアップを作成して終了(タスクスケジューラ / cron からの定期実行にも使用可)
cd "$(dirname "$0")/.."
exec "${PYTHON:-python3}" -m app --backup-now "$@"
