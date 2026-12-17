"""PDFからのテキスト・メタデータ抽出 (pypdf使用、原本は読み取り専用で開く)。"""

from __future__ import annotations

import hashlib
import logging
from dataclasses import dataclass, field
from pathlib import Path

from .config import TEXT_DOC_RATIO, TEXT_PAGE_MIN_CHARS
from .textutil import normalize_text

log = logging.getLogger(__name__)


@dataclass
class Extraction:
    page_texts: list[str] = field(default_factory=list)
    meta_title: str = ""
    meta_author: str = ""
    error: str = ""

    @property
    def page_count(self) -> int:
        return len(self.page_texts)

    @property
    def text_pages(self) -> int:
        return sum(1 for t in self.page_texts if len(t) >= TEXT_PAGE_MIN_CHARS)

    @property
    def text_chars(self) -> int:
        return sum(len(t) for t in self.page_texts)

    def ocr_status(self) -> str:
        if self.error:
            return "error"
        if self.page_count == 0:
            return "error"
        ratio = self.text_pages / self.page_count
        if ratio >= TEXT_DOC_RATIO:
            return "text"
        if self.text_pages == 0:
            return "none"
        return "partial"


def sha256_file(path: Path, chunk: int = 1024 * 1024) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while True:
            b = f.read(chunk)
            if not b:
                break
            h.update(b)
    return h.hexdigest()


def extract_pdf(path: Path, progress=None) -> Extraction:
    """PDFの各ページのテキストを抽出し正規化して返す。

    ページ単位で例外を握りつぶし、1ページの破損で文書全体が失敗しないようにする。
    """
    try:
        from pypdf import PdfReader
    except ImportError as e:  # pragma: no cover
        raise RuntimeError("pypdf がインストールされていません。setup スクリプトを実行してください。") from e

    ex = Extraction()
    try:
        with open(path, "rb") as f:
            reader = PdfReader(f, strict=False)
            if reader.is_encrypted:
                try:
                    reader.decrypt("")
                except Exception:
                    ex.error = "暗号化されたPDFのため読み取れません"
                    return ex
            try:
                meta = reader.metadata or {}
                ex.meta_title = str(meta.get("/Title") or "").strip()
                ex.meta_author = str(meta.get("/Author") or "").strip()
            except Exception:
                pass
            n = len(reader.pages)
            for i in range(n):
                try:
                    raw = reader.pages[i].extract_text() or ""
                except Exception as e:  # ページ単位の破損
                    log.warning("page %s of %s: %s", i + 1, path, e)
                    raw = ""
                ex.page_texts.append(normalize_text(raw))
                if progress:
                    progress(i + 1, n)
    except Exception as e:
        ex.error = f"PDFを読み取れません: {type(e).__name__}: {e}"
    return ex
