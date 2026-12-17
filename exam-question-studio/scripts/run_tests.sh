#!/usr/bin/env sh
# 自動テスト(標準ライブラリ unittest)。python-docx / openpyxl があれば Word・Excel の追加検証も行う。
set -e
cd "$(dirname "$0")/.."
python3 -W error::ResourceWarning -m unittest discover -s tests -v
