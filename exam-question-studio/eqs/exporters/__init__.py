"""出力(HTML / CSV / Word / Excel)。外部ライブラリ不使用。"""
from __future__ import annotations

import re

_FENCE = re.compile(r"```[^\n]*\n(.*?)```", re.S)
_ILLEGAL_XML = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]")


def split_code_blocks(text: str) -> list[tuple[str, str]]:
    """本文を ('text'|'code', 内容) の列に分割する。``` で囲んだ部分がコード。"""
    out, pos = [], 0
    for m in _FENCE.finditer(text or ""):
        if m.start() > pos:
            out.append(("text", text[pos:m.start()].strip("\n")))
        out.append(("code", m.group(1).rstrip("\n")))
        pos = m.end()
    if pos < len(text or ""):
        out.append(("text", text[pos:].strip("\n")))
    return [(k, v) for k, v in out if v != "" or k == "code"]


def clean_xml(s) -> str:
    return _ILLEGAL_XML.sub("", "" if s is None else str(s))


def correct_label(q: dict) -> str:
    return "、".join(c["label"] for c in q.get("choices", []) if c.get("is_correct"))


def difficulty_text(v) -> str:
    return "" if v in (None, "") else str(v)
