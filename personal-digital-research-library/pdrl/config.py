"""データディレクトリと定数の管理。

原本PDFはデータディレクトリの外 (ユーザー指定フォルダ) に置かれ、アプリは参照のみ行う。
アプリが書き込むのはデータディレクトリ配下だけである。
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8765

# 1ページあたりこの文字数未満なら「テキストなしページ」とみなす
TEXT_PAGE_MIN_CHARS = 20
# 文書全体でテキストありページの割合がこれ以上なら「テキストあり」
TEXT_DOC_RATIO = 0.9

READING_STATUSES = {
    "unread": "未読",
    "reading": "読書中",
    "done": "読了",
    "paused": "中断",
    "reference": "参照用",
}

OCR_STATUSES = {
    "unknown": "未判定",
    "text": "テキストあり",
    "partial": "一部テキストなし",
    "none": "テキストなし (OCR未実施)",
    "ocr_done": "OCR済み",
    "ocr_failed": "OCR失敗",
    "error": "読取エラー",
}


@dataclass(frozen=True)
class Paths:
    data_dir: Path

    @property
    def db(self) -> Path:
        return self.data_dir / "library.db"

    @property
    def derived(self) -> Path:
        return self.data_dir / "derived"

    @property
    def ocr_dir(self) -> Path:
        return self.derived / "ocr"

    @property
    def backups(self) -> Path:
        return self.data_dir / "backups"

    @property
    def exports(self) -> Path:
        return self.data_dir / "exports"

    @property
    def logs(self) -> Path:
        return self.data_dir / "logs"

    def ensure(self) -> "Paths":
        for p in (self.data_dir, self.derived, self.ocr_dir, self.backups, self.exports, self.logs):
            p.mkdir(parents=True, exist_ok=True)
        return self


def default_data_dir() -> Path:
    env = os.environ.get("PDRL_DATA_DIR")
    if env:
        return Path(env).expanduser().resolve()
    return (Path(__file__).resolve().parent.parent / "data").resolve()
