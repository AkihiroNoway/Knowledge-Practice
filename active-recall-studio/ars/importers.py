"""Markdown / CSV / JSON からの一括登録と、同形式への書き出し."""

from __future__ import annotations

import csv
import io
import json
import re
from typing import Any

from .qtypes import QTYPE_BY_CODE
from .validation import ALIAS_TO_FIELD, FIELD_ALIASES, normalize_question

MAX_IMPORT_BYTES = 5 * 1024 * 1024
MAX_IMPORT_ITEMS = 5000

LIST_FIELDS = {"key_points", "misconceptions", "prerequisites", "tags"}
CSV_COLUMNS = [
    "domain", "qtype", "title", "prompt", "figure_text", "model_answer", "key_points", "misconceptions",
    "related", "concept", "prerequisites", "tags", "difficulty", "answer_value", "tolerance", "unit", "source",
]

# Markdown の見出し(### ...)とフィールドの対応
MD_SECTIONS = {
    "問題": "prompt", "問題文": "prompt", "prompt": "prompt",
    "図": "figure_text", "figure": "figure_text",
    "模範解答": "model_answer", "model_answer": "model_answer", "解答": "model_answer",
    "重要な要素": "key_points", "key_points": "key_points",
    "誤解しやすい点": "misconceptions", "misconceptions": "misconceptions",
    "関連知識": "related", "related": "related",
}
MD_LABEL = {
    "prompt": "問題", "figure_text": "図", "model_answer": "模範解答", "key_points": "重要な要素",
    "misconceptions": "誤解しやすい点", "related": "関連知識",
}


class ImportFormatError(Exception):
    pass


# ---------------------------------------------------------------- 解析

def decode_bytes(data: bytes) -> str:
    """UTF-8(BOM付き含む)を優先し、失敗時は Shift_JIS(cp932) を試す."""
    for enc in ("utf-8-sig", "cp932"):
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            continue
    raise ImportFormatError("文字コードを判別できません。UTF-8 で保存してください。")


def parse_json(text: str) -> list[dict]:
    try:
        data = json.loads(text)
    except json.JSONDecodeError as e:
        raise ImportFormatError(f"JSONの構文エラー: {e.lineno}行目 {e.colno}列目 ({e.msg})") from e
    if isinstance(data, dict):
        if "questions" in data:
            data = data["questions"]
        else:
            data = [data]
    if not isinstance(data, list):
        raise ImportFormatError("JSONは問題オブジェクトの配列、または {\"questions\": [...]} 形式にしてください。")
    items = []
    for i, d in enumerate(data):
        if not isinstance(d, dict):
            raise ImportFormatError(f"{i + 1}件目が問題オブジェクトではありません。")
        items.append({"_line": None, **d})
    return items


def parse_csv(text: str) -> list[dict]:
    text = text.lstrip("\ufeff")
    sample = text[:4096]
    delimiter = "\t" if sample.count("\t") > sample.count(",") else ","
    reader = csv.DictReader(io.StringIO(text), delimiter=delimiter)
    if not reader.fieldnames:
        raise ImportFormatError("CSVにヘッダー行がありません。")
    known = {a.lower() for aliases in FIELD_ALIASES.values() for a in aliases}
    if not any((f or "").strip().lower() in known for f in reader.fieldnames):
        raise ImportFormatError("CSVのヘッダー行に既知の列名がありません。列名は USER_GUIDE.md を参照してください。")
    items = []
    try:
        for row in reader:
            if not any((v or "").strip() for k, v in row.items() if k is not None and isinstance(v, str)):
                continue
            row.pop(None, None)
            items.append({"_line": reader.line_num, **{k.strip(): v for k, v in row.items() if k}})
    except csv.Error as e:
        raise ImportFormatError(f"CSVの解析エラー({reader.line_num}行目付近): {e}") from e
    return items


META_RE = re.compile(r"^\s*[-*]?\s*([^:：\s][^:：]{0,20}?)\s*[:：]\s*(.*)$")


def parse_markdown(text: str) -> list[dict]:
    """形式:

    # 分野: IT              (以降の問題の既定の分野)
    ## 問題タイトル
    形式: 用語の定義
    概念: ... / タグ: a, b / 難易度: 2 / 前提知識: x, y
    ### 問題
    本文
    ### 模範解答
    ...
    """
    items: list[dict] = []
    current: dict | None = None
    section: str | None = None
    buf: list[str] = []
    default_domain = ""
    in_fence = False

    def flush_section() -> None:
        nonlocal buf
        if current is not None and section:
            body = "\n".join(buf).strip("\n")
            if section in LIST_FIELDS:
                vals = []
                for line in body.split("\n"):
                    m = re.match(r"^\s*(?:[-*+]|\d+[.)])\s+(.*)$", line)
                    if m:
                        vals.append(m.group(1).strip())
                    elif line.strip() and vals:
                        vals[-1] += " " + line.strip()
                    elif line.strip():
                        vals.append(line.strip())
                current[section] = vals
            elif section == "figure_text":
                m = re.match(r"^\s*```[^\n]*\n(.*)\n\s*```\s*$", body, re.S)
                current[section] = m.group(1) if m else body
            else:
                current[section] = body.strip()
        buf = []

    for lineno, line in enumerate(text.replace("\r\n", "\n").replace("\r", "\n").split("\n"), start=1):
        stripped = line.strip()
        if stripped.startswith("```"):
            in_fence = not in_fence
        if not in_fence and not stripped.startswith("```"):
            m1 = re.match(r"^#\s+(.+)$", line)
            if m1 and not line.startswith("##"):
                flush_section()
                section = None
                h = m1.group(1).strip()
                mm = re.match(r"^(?:分野|domain)\s*[:：]\s*(.+)$", h, re.I)
                default_domain = mm.group(1).strip() if mm else default_domain
                continue
            m2 = re.match(r"^##\s+(.+)$", line)
            if m2 and not line.startswith("###"):
                flush_section()
                section = None
                title = re.sub(r"^(?:Q|問)\s*[:：.．]?\s*", "", m2.group(1).strip())
                current = {"_line": lineno, "title": title}
                if default_domain:
                    current["domain"] = default_domain
                items.append(current)
                continue
            m3 = re.match(r"^###\s+(.+)$", line)
            if m3 and current is not None:
                flush_section()
                name = m3.group(1).strip()
                section = MD_SECTIONS.get(name) or MD_SECTIONS.get(name.lower())
                if section is None:
                    current.setdefault("_unknown", []).append(name)
                continue
            if current is not None and section is None:
                mm = META_RE.match(line)
                if mm:
                    key = mm.group(1).strip()
                    if ALIAS_TO_FIELD.get(key.lower()) == "domain":
                        key = "domain"  # 問題ごとの分野指定は既定の分野より優先
                    current[key] = mm.group(2).strip()
                    continue
        if current is not None and section is not None:
            buf.append(line)
    flush_section()
    if not items:
        raise ImportFormatError("Markdownに問題が見つかりません。各問題は「## タイトル」で始めてください。")
    return items


def parse(fmt: str, text: str) -> list[dict]:
    if len(text.encode("utf-8")) > MAX_IMPORT_BYTES:
        raise ImportFormatError("ファイルサイズが上限(5MB)を超えています。分割して登録してください。")
    fmt = (fmt or "").lower()
    if fmt == "json":
        items = parse_json(text)
    elif fmt in ("csv", "tsv"):
        items = parse_csv(text)
    elif fmt in ("md", "markdown"):
        items = parse_markdown(text)
    else:
        raise ImportFormatError("形式は json / csv / md のいずれかを指定してください。")
    if len(items) > MAX_IMPORT_ITEMS:
        raise ImportFormatError(f"一度に登録できるのは{MAX_IMPORT_ITEMS}件までです。")
    return items


def detect_format(filename: str) -> str | None:
    f = (filename or "").lower()
    if f.endswith(".json"):
        return "json"
    if f.endswith((".csv", ".tsv", ".txt")):
        return "csv"
    if f.endswith((".md", ".markdown")):
        return "md"
    return None


def analyze(fmt: str, text: str, default_domain: str = "") -> list[dict]:
    """各項目を検証し、{index, line, data, errors, warnings} のリストを返す."""
    results = []
    for i, raw in enumerate(parse(fmt, text)):
        line = raw.pop("_line", None)
        unknown = raw.pop("_unknown", None)
        if default_domain and not any(str(k).strip().lower() in ("domain", "分野") and str(v).strip() for k, v in raw.items()):
            raw["domain"] = default_domain
        data, errors, warnings = normalize_question(raw)
        if unknown:
            warnings.append("未知の見出しを無視しました: " + "、".join(unknown))
        results.append({"index": i, "line": line, "data": data, "errors": errors, "warnings": warnings})
    return results


# ---------------------------------------------------------------- 書き出し

def to_portable(q: dict) -> dict:
    out = {"domain": q.get("domain_name") or q.get("domain", "")}
    for f in CSV_COLUMNS[1:]:
        v = q.get(f)
        if v is None or v == "" or v == []:
            continue
        out[f] = v
    if q.get("figure_image"):
        out["figure_image"] = q["figure_image"]
    return out


def export_json(questions: list[dict]) -> str:
    return json.dumps({"format": "active-recall-studio/questions", "version": 1, "questions": [to_portable(q) for q in questions]},
                      ensure_ascii=False, indent=2)


def export_csv(questions: list[dict]) -> str:
    out = io.StringIO()
    w = csv.DictWriter(out, fieldnames=CSV_COLUMNS, lineterminator="\r\n")
    w.writeheader()
    for q in questions:
        p = to_portable(q)
        row = {}
        for c in CSV_COLUMNS:
            v = p.get(c, "")
            row[c] = "|".join(v) if isinstance(v, list) else ("" if v is None else v)
        w.writerow(row)
    return "\ufeff" + out.getvalue()


def _fmt_num(v: Any) -> str:
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return str(v)


def export_markdown(questions: list[dict]) -> str:
    lines: list[str] = ["<!-- Active Recall Studio 問題データ(Markdown形式) -->", ""]
    current_domain = None
    for q in questions:
        p = to_portable(q)
        if p["domain"] != current_domain:
            current_domain = p["domain"]
            lines += [f"# 分野: {current_domain}", ""]
        lines.append(f"## {p.get('title', '')}")
        lines.append(f"形式: {QTYPE_BY_CODE[p['qtype']]['label'] if p.get('qtype') in QTYPE_BY_CODE else p.get('qtype', '')}")
        for f, label in [("concept", "概念"), ("difficulty", "難易度"), ("unit", "単位"), ("source", "出典")]:
            if p.get(f) not in (None, ""):
                lines.append(f"{label}: {p[f]}")
        for f, label in [("answer_value", "数値解答"), ("tolerance", "許容誤差")]:
            if p.get(f) is not None:
                lines.append(f"{label}: {_fmt_num(p[f])}")
        if p.get("tags"):
            lines.append("タグ: " + ", ".join(p["tags"]))
        if p.get("prerequisites"):
            lines.append("前提知識: " + ", ".join(p["prerequisites"]))
        lines.append("")
        for f in ("prompt", "figure_text", "model_answer", "key_points", "misconceptions", "related"):
            v = p.get(f)
            if not v:
                continue
            lines.append(f"### {MD_LABEL[f]}")
            if f in LIST_FIELDS:
                lines += [f"- {x}" for x in v]
            elif f == "figure_text":
                lines += ["```text", v, "```"]
            else:
                lines.append(v)
            lines.append("")
    return "\n".join(lines).rstrip() + "\n"
