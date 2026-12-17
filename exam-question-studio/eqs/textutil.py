"""文字列の正規化・類似度計算。"""
from __future__ import annotations

import difflib
import re
import unicodedata

_WS = re.compile(r"\s+")
_PUNCT = re.compile(r"[、。,.，．・:：;；!！?？「」『』()（）\[\]［］{}｛｝\"'`]")

FULLWIDTH_ALNUM = re.compile(r"[Ａ-Ｚａ-ｚ０-９]")
HALFWIDTH_KANA = re.compile(r"[\uff66-\uff9f]")


def normalize(text: str) -> str:
    """比較用の正規化: NFKC、小文字化、空白・句読点除去。"""
    if not text:
        return ""
    t = unicodedata.normalize("NFKC", text).lower()
    t = _PUNCT.sub("", t)
    t = _WS.sub("", t)
    return t


def ngrams(text: str, n: int = 3) -> set[str]:
    t = normalize(text)
    if len(t) < n:
        return {t} if t else set()
    return {t[i:i + n] for i in range(len(t) - n + 1)}


def jaccard(a: set, b: set) -> float:
    if not a and not b:
        return 1.0
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


def ratio(a: str, b: str) -> float:
    na, nb = normalize(a), normalize(b)
    if not na and not nb:
        return 1.0
    return difflib.SequenceMatcher(None, na, nb).ratio()


def parse_style_rules(text: str) -> list[tuple[str, list[str]]]:
    """'推奨=揺れ1|揺れ2' 形式の行を解析する。不正行は無視。"""
    rules = []
    for line in (text or "").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        pref, variants = line.split("=", 1)
        vs = [v.strip() for v in variants.split("|") if v.strip() and v.strip() != pref.strip()]
        if pref.strip() and vs:
            rules.append((pref.strip(), vs))
    return rules


def find_variant(text: str, preferred: str, variant: str) -> bool:
    """揺れ表記の出現を判定する。推奨表記の一部として現れる場合は除外。

    例: 推奨「サーバ」揺れ「サーバー」のとき、「サーバー」を検出する。
    推奨「インタフェース」と揺れ「インターフェース」は包含関係にないので単純検索。
    """
    if not text or variant not in text:
        return False
    if preferred in variant:
        return True  # 揺れ表記が推奨表記を含む(長音付き等)ケースは出現そのものが揺れ
    # 揺れ表記が推奨表記の部分文字列になる場合(例: 推奨「メモリー」揺れ「メモリ」)
    stripped = text.replace(preferred, "")
    return variant in stripped
