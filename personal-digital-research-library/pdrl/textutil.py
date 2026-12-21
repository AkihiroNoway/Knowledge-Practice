"""テキスト正規化、検索クエリ解析、スニペット生成、ISBN処理。"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field

# CJK統合漢字・ひらがな・カタカナ・全角記号の一部
_CJK = r"\u3005\u3006\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u30fc"
_CJK_SPACE_RE = re.compile(rf"(?<=[{_CJK}])[ \t\u3000]+(?=[{_CJK}])")
_WS_RE = re.compile(r"[ \t\u3000]+")
_NL_RE = re.compile(r"\s*\n\s*")


def normalize_text(text: str) -> str:
    """索引・検索用にテキストを正規化する。

    - NFKC正規化 (全角英数→半角、半角カナ→全角 等)
    - スキャンOCRで生じやすい「和文字間の空白」を除去
    - 改行をまたぐ和文の連結 (行末で分断された語も検索可能にする)
    - 連続空白の圧縮
    """
    if not text:
        return ""
    t = unicodedata.normalize("NFKC", text)
    t = t.replace("\r\n", "\n").replace("\r", "\n")
    # 和文同士が改行で分断されている場合は連結、それ以外は空白に置換
    t = re.sub(rf"(?<=[{_CJK}])\s*\n\s*(?=[{_CJK}])", "", t)
    t = _NL_RE.sub(" ", t)
    t = _CJK_SPACE_RE.sub("", t)
    t = _WS_RE.sub(" ", t)
    return t.strip()


def normalize_query_term(term: str) -> str:
    t = unicodedata.normalize("NFKC", term).strip()
    t = _CJK_SPACE_RE.sub("", t)
    return t


@dataclass
class ParsedQuery:
    include: list[str] = field(default_factory=list)
    exclude: list[str] = field(default_factory=list)

    @property
    def empty(self) -> bool:
        return not self.include


_TOKEN_RE = re.compile(r'(-?)"([^"]*)"|(\S+)')


def parse_query(q: str) -> ParsedQuery:
    """検索語を解析する。

    - 空白 (全角含む) 区切りで AND 検索
    - "..." で囲むと空白を含むフレーズ
    - 先頭に - を付けると除外語
    """
    pq = ParsedQuery()
    if not q:
        return pq
    q = unicodedata.normalize("NFKC", q)
    for m in _TOKEN_RE.finditer(q):
        if m.group(2) is not None:
            neg = m.group(1) == "-"
            term = m.group(2)
        else:
            raw = m.group(3)
            neg = raw.startswith("-") and len(raw) > 1
            term = raw[1:] if neg else raw
        term = normalize_query_term(term)
        if not term:
            continue
        (pq.exclude if neg else pq.include).append(term)
    # 重複除去 (順序維持)
    pq.include = list(dict.fromkeys(pq.include))
    pq.exclude = list(dict.fromkeys(pq.exclude))
    return pq


def fts_phrase(term: str) -> str:
    """FTS5 MATCH 用にフレーズとしてエスケープする。"""
    return '"' + term.replace('"', '""') + '"'


def like_escape(term: str) -> str:
    return term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def count_hits(text: str, terms: list[str]) -> int:
    low = text.casefold()
    return sum(low.count(t.casefold()) for t in terms if t)


def make_snippet(text: str, terms: list[str], width: int = 70, max_len: int = 220) -> list[list]:
    """ヒット語を含む抜粋を [[文字列, ヒットか], ...] 形式で返す。

    HTML文字列を返さないことで、画面側で安全に描画できる。
    """
    if not text:
        return []
    low = text.casefold()
    first = None
    for t in terms:
        i = low.find(t.casefold())
        if i >= 0 and (first is None or i < first):
            first = i
    if first is None:
        first = 0
    start = max(0, first - width)
    end = min(len(text), start + max_len)
    segment = text[start:end]
    prefix = "…" if start > 0 else ""
    suffix = "…" if end < len(text) else ""
    return highlight_segments(prefix + segment + suffix, terms)


def highlight_segments(text: str, terms: list[str]) -> list[list]:
    terms = [t for t in terms if t]
    if not terms:
        return [[text, False]]
    pattern = re.compile("|".join(re.escape(t) for t in sorted(terms, key=len, reverse=True)), re.IGNORECASE)
    out: list[list] = []
    pos = 0
    for m in pattern.finditer(text):
        if m.start() > pos:
            out.append([text[pos:m.start()], False])
        out.append([m.group(0), True])
        pos = m.end()
    if pos < len(text):
        out.append([text[pos:], False])
    return out


# ---------------------------------------------------------------- ISBN

def _isbn13_ok(d: str) -> bool:
    if len(d) != 13 or not d.isdigit():
        return False
    s = sum(int(c) * (1 if i % 2 == 0 else 3) for i, c in enumerate(d[:12]))
    return (10 - s % 10) % 10 == int(d[12])


def _isbn10_ok(d: str) -> bool:
    if len(d) != 10 or not d[:9].isdigit() or not (d[9].isdigit() or d[9] in "Xx"):
        return False
    s = sum((10 - i) * int(c) for i, c in enumerate(d[:9]))
    s += 10 if d[9] in "Xx" else int(d[9])
    return s % 11 == 0


def isbn10_to_13(d: str) -> str:
    core = "978" + d[:9]
    s = sum(int(c) * (1 if i % 2 == 0 else 3) for i, c in enumerate(core))
    return core + str((10 - s % 10) % 10)


def normalize_isbn(value: str) -> str | None:
    """ISBNを13桁の数字列に正規化する。不正なら None。"""
    if not value:
        return None
    d = re.sub(r"[^0-9Xx]", "", unicodedata.normalize("NFKC", value))
    if _isbn13_ok(d):
        return d
    if _isbn10_ok(d):
        return isbn10_to_13(d.upper())
    return None


def format_isbn13(d: str) -> str:
    """表示用。日本の出版物 (978-4) は 978-4-xxxx として簡易整形しない (区切り位置が出版社ごとに異なるため)。"""
    return d


_ISBN_CAND_RE = re.compile(r"(?:ISBN(?:-1[03])?[:：\s]*)?((?:97[89][-\s]?)?(?:\d[-\s]?){8,9}[\dXx])", re.IGNORECASE)


def find_isbns(text: str) -> list[str]:
    """本文からチェックディジットが正しいISBNを抽出する (13桁に正規化、出現順)。"""
    if not text:
        return []
    t = unicodedata.normalize("NFKC", text)
    found: list[str] = []
    for m in _ISBN_CAND_RE.finditer(t):
        n = normalize_isbn(m.group(1))
        if n and n not in found:
            # ISBN接頭辞がない10桁数字は電話番号等の誤検出が多いので13桁のみ採用
            has_prefix = m.group(0).upper().startswith("ISBN")
            digits = re.sub(r"[^0-9Xx]", "", m.group(1))
            if has_prefix or len(digits) == 13:
                found.append(n)
    return found


def guess_title_from_filename(name: str) -> str:
    stem = re.sub(r"\.pdf$", "", name, flags=re.IGNORECASE)
    stem = unicodedata.normalize("NFKC", stem)
    stem = re.sub(r"[_]+", " ", stem)
    return stem.strip() or name
