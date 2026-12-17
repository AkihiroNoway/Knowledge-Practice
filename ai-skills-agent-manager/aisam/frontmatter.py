"""YAMLフロントマターの最小パーサー。

PyYAMLに依存しないため、SKILL.md等で一般的に使われる部分集合のみを扱う。
- `key: value` (文字列・数値・真偽値・引用符付き文字列)
- `key:` の後に続く字下げされた `subkey: value` (1階層の辞書)
- `key:` の後に続く `- item` (文字列のリスト)
- `key: [a, b]` (フロー形式のリスト)
- `key: |` / `key: >` (ブロックスカラー)
解析できない行は errors に記録し、推測で補完しない。
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

_KEY_RE = re.compile(r"^([A-Za-z0-9_][A-Za-z0-9_.\-]*)\s*:(.*)$")


@dataclass
class FrontMatter:
    present: bool = False
    data: dict = field(default_factory=dict)
    body: str = ""
    body_start_line: int = 1  # 本文の開始行番号(1始まり)
    errors: list = field(default_factory=list)
    raw: str = ""


def _scalar(value: str):
    v = value.strip()
    if v == "":
        return ""
    if (v.startswith('"') and v.endswith('"') and len(v) >= 2) or (
        v.startswith("'") and v.endswith("'") and len(v) >= 2
    ):
        inner = v[1:-1]
        if v.startswith('"'):
            inner = inner.replace('\\"', '"').replace("\\n", "\n")
        else:
            inner = inner.replace("''", "'")
        return inner
    # 行末コメントの除去(引用符なしの場合のみ)
    if " #" in v:
        v = v.split(" #", 1)[0].rstrip()
    low = v.lower()
    if low in ("true", "yes"):
        return True
    if low in ("false", "no"):
        return False
    if low in ("null", "~"):
        return None
    if re.fullmatch(r"-?\d+", v):
        try:
            return int(v)
        except ValueError:
            return v
    if v.startswith("[") and v.endswith("]"):
        inner = v[1:-1].strip()
        if not inner:
            return []
        return [_scalar(x) for x in inner.split(",")]
    return v


def parse(text: str) -> FrontMatter:
    """テキストからフロントマターを抽出する。"""
    fm = FrontMatter()
    if text.startswith("\ufeff"):
        text = text[1:]
    lines = text.split("\n")
    if not lines or lines[0].rstrip("\r").strip() != "---":
        fm.body = text
        return fm
    end = None
    for i in range(1, len(lines)):
        if lines[i].rstrip("\r").strip() in ("---", "..."):
            end = i
            break
    if end is None:
        fm.errors.append("フロントマターの終了行(---)が見つかりません。")
        fm.body = text
        return fm
    fm.present = True
    block = [ln.rstrip("\r") for ln in lines[1:end]]
    fm.raw = "\n".join(block)
    fm.body = "\n".join(lines[end + 1 :])
    fm.body_start_line = end + 2

    i = 0
    while i < len(block):
        line = block[i]
        if not line.strip() or line.lstrip().startswith("#"):
            i += 1
            continue
        if line[0] in (" ", "\t"):
            fm.errors.append(f"フロントマター{i + 2}行目: 想定外の字下げです: {line.strip()[:40]}")
            i += 1
            continue
        m = _KEY_RE.match(line)
        if not m:
            fm.errors.append(f"フロントマター{i + 2}行目: 'キー: 値' の形式ではありません: {line[:40]}")
            i += 1
            continue
        key, rest = m.group(1), m.group(2).strip()
        if key in fm.data:
            fm.errors.append(f"キー '{key}' が重複しています。")
        if rest in ("|", ">", "|-", ">-", "|+", ">+"):
            j = i + 1
            chunk = []
            while j < len(block) and (block[j].startswith((" ", "\t")) or not block[j].strip()):
                chunk.append(block[j].strip())
                j += 1
            while chunk and chunk[-1] == "":
                chunk.pop()
            fm.data[key] = ("\n" if rest.startswith("|") else " ").join(chunk)
            i = j
            continue
        if rest == "":
            j = i + 1
            children = []
            while j < len(block) and (block[j].startswith((" ", "\t")) or not block[j].strip()):
                if block[j].strip():
                    children.append((j, block[j].strip()))
                j += 1
            if not children:
                fm.data[key] = ""
            elif all(c.startswith("- ") or c == "-" for _, c in children):
                fm.data[key] = [_scalar(c[1:].strip()) for _, c in children]
            else:
                sub = {}
                for idx, c in children:
                    sm = _KEY_RE.match(c)
                    if sm:
                        sub[sm.group(1)] = _scalar(sm.group(2))
                    else:
                        fm.errors.append(f"フロントマター{idx + 2}行目: 入れ子の値を解析できません: {c[:40]}")
                fm.data[key] = sub
            i = j
            continue
        fm.data[key] = _scalar(rest)
        i += 1
    return fm


def _dump_scalar(v) -> str:
    if v is True:
        return "true"
    if v is False:
        return "false"
    if v is None:
        return "null"
    if isinstance(v, int):
        return str(v)
    s = str(v)
    if s == "" or re.search(r"[:#\[\]{}&*!|>'\"%@`]", s) or s.strip() != s or "\n" in s:
        return '"' + s.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n") + '"'
    return s


def dump(data: dict) -> str:
    """辞書をフロントマター文字列(--- で囲む)に変換する。"""
    out = ["---"]
    for k, v in data.items():
        if isinstance(v, dict):
            out.append(f"{k}:")
            for sk, sv in v.items():
                out.append(f"  {sk}: {_dump_scalar(sv)}")
        elif isinstance(v, list):
            out.append(f"{k}:")
            for item in v:
                out.append(f"  - {_dump_scalar(item)}")
        else:
            out.append(f"{k}: {_dump_scalar(v)}")
    out.append("---")
    return "\n".join(out) + "\n"
