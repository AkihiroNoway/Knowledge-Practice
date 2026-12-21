#!/usr/bin/env bash
# 利用者データ(data/)を日時つきの ZIP に保存する(サーバー停止中でも実行可)。
set -euo pipefail
cd "$(dirname "$0")/.."
[ -d data ] || { echo "data/ がありません(まだ保存データがありません)。"; exit 0; }
mkdir -p backups
OUT="backups/pev-data-$(date +%Y%m%d-%H%M%S).zip"
python3 -c "import shutil,sys; shutil.make_archive(sys.argv[1][:-4], 'zip', '.', 'data')" "$OUT"
echo "保存しました: $OUT"
