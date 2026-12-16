"""教材Markdown原稿のパーサー。書式は docs/manuscript_spec.md を正本とする。

対応記法(要約):
  先頭 --- ... ---      : メタ情報(title, subtitle, author, date, course)
  # 見出し              : 章(PPTXは章扉、DOCXは改ページ付き章見出し)
  ## 見出し             : スライド(DOCXは節)
  > 文                  : キーメッセージ(スライドに1つ)
  - / * / 1.            : 箇条書き(2スペース字下げで第2階層)
  | 表 |                : 表(2行目は区切り行、:で揃え指定)
  ```diagram flow|stack : 図の指示
  ```言語               : コード
  ::: notes / exercise タイトル / answer タイトル / source  ... :::
"""
from __future__ import annotations
import re
from typing import List

from .model import (Answer, Bullets, Chapter, Code, Deck, Diagram, Exercise,
                    Issue, Paragraph, Slide, Table)

DIAGRAM_TYPES = {"flow", "stack"}
LIMITS = {
    "key_message_chars": 60,
    "title_chars": 32,
    "bullets_per_slide": 6,
    "table_rows": 7,
    "table_cols": 5,
    "flow_nodes_per_row": 5,
    "flow_rows": 2,
    "stack_layers": 6,
    "code_lines": 14,
}

_BULLET = re.compile(r"^(\s*)([-*]|\d+[.)])\s+(.*)$")
_EDGE = re.compile(r"\s*-(?:\[(.*?)\])?->\s*")
_TABLE_SEP = re.compile(r"^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$")


def _split_row(line: str) -> List[str]:
    s = line.strip()
    if s.startswith("|"):
        s = s[1:]
    if s.endswith("|"):
        s = s[:-1]
    return [c.strip() for c in s.split("|")]


def parse_diagram(kind: str, body: List[str], line_no: int, issues: List[Issue]):
    lines = [l for l in body if l.strip()]
    if kind == "flow":
        rows = []
        for l in lines:
            parts = _EDGE.split(l.strip())
            # split with 1 group -> [node, label, node, label, node]
            nodes = parts[0::2]
            labels = parts[1::2]
            row = []
            for i, n in enumerate(nodes):
                lab = labels[i] if i < len(labels) else None
                row.append((n.strip(), lab.strip() if lab else None))
            if len(row) > LIMITS["flow_nodes_per_row"]:
                issues.append(Issue("error", line_no, f"flow図の1行のノードは{LIMITS['flow_nodes_per_row']}個までです({len(row)}個)"))
            rows.append(row)
        if len(rows) > LIMITS["flow_rows"]:
            issues.append(Issue("error", line_no, f"flow図は{LIMITS['flow_rows']}行までです"))
        if not rows:
            issues.append(Issue("error", line_no, "flow図にノードがありません"))
        return Diagram("flow", rows)
    if kind == "stack":
        rows = []
        for l in lines:
            name, _, desc = l.partition("|")
            rows.append((name.strip(), desc.strip()))
        if len(rows) > LIMITS["stack_layers"]:
            issues.append(Issue("error", line_no, f"stack図は{LIMITS['stack_layers']}層までです"))
        if not rows:
            issues.append(Issue("error", line_no, "stack図に層がありません"))
        return Diagram("stack", rows)
    issues.append(Issue("error", line_no, f"未対応の図の種類です: {kind}(対応: {', '.join(sorted(DIAGRAM_TYPES))})"))
    return None


def parse_blocks(lines: List[str], start_line: int, issues: List[Issue], line_nos: List[int] = None) -> list:
    """スライド本文やexercise内部のブロック列を解析する(::: notes等は呼び出し側で除去済み)。
    line_nos: 各行の元の行番号(区画を除いた後でも正しい行番号で指摘するため)。"""
    def L(k):
        if line_nos:
            return line_nos[k] if k < len(line_nos) else line_nos[-1]
        return start_line + k

    blocks = []
    i = 0
    para: List[str] = []

    def flush_para():
        if para:
            blocks.append(Paragraph(" ".join(p.strip() for p in para)))
            para.clear()

    while i < len(lines):
        raw = lines[i]
        ln = L(i)
        s = raw.strip()
        if not s:
            flush_para(); i += 1; continue
        if s.startswith("```"):
            flush_para()
            info = s[3:].strip()
            body = []
            i += 1
            while i < len(lines) and not lines[i].strip().startswith("```"):
                body.append(lines[i]); i += 1
            if i >= len(lines):
                issues.append(Issue("error", ln, "コードフェンス ``` が閉じていません"))
            i += 1
            if info.startswith("diagram"):
                kind = info[len("diagram"):].strip() or "flow"
                d = parse_diagram(kind, body, ln, issues)
                if d:
                    blocks.append(d)
            else:
                if len(body) > LIMITS["code_lines"]:
                    issues.append(Issue("warning", ln, f"コードが{len(body)}行あります。スライドでは{LIMITS['code_lines']}行以内を推奨"))
                blocks.append(Code(info or "text", "\n".join(body).rstrip("\n")))
            continue
        if s.startswith("|"):
            flush_para()
            tlines = []
            while i < len(lines) and lines[i].strip().startswith("|"):
                tlines.append(lines[i]); i += 1
            if len(tlines) < 2 or not _TABLE_SEP.match(tlines[1]):
                issues.append(Issue("error", ln, "表の2行目に区切り行(|---|)がありません"))
                continue
            header = _split_row(tlines[0])
            align = []
            for c in _split_row(tlines[1]):
                c = c.strip()
                if c.startswith(":") and c.endswith(":"):
                    align.append("center")
                elif c.endswith(":"):
                    align.append("right")
                elif c.startswith(":"):
                    align.append("left")
                else:
                    align.append("auto")
            rows = [_split_row(t) for t in tlines[2:]]
            for r in rows:
                if len(r) != len(header):
                    issues.append(Issue("error", ln, f"表の列数が見出し({len(header)})と一致しません: {r}"))
            rows = [(r + [""] * len(header))[: len(header)] for r in rows]
            if len(rows) > LIMITS["table_rows"]:
                issues.append(Issue("warning", ln, f"表が{len(rows)}行あります。{LIMITS['table_rows']}行以内を推奨(分割を検討)"))
            if len(header) > LIMITS["table_cols"]:
                issues.append(Issue("warning", ln, f"表が{len(header)}列あります。{LIMITS['table_cols']}列以内を推奨"))
            caption = ""
            blocks.append(Table(header, rows, (align + ["auto"] * len(header))[: len(header)], caption))
            continue
        m = _BULLET.match(raw)
        if m:
            flush_para()
            items = []
            ordered = m.group(2)[0].isdigit()
            while i < len(lines):
                m2 = _BULLET.match(lines[i])
                if not m2:
                    # 継続行(字下げされた続き)
                    if lines[i].startswith("  ") and lines[i].strip() and items and not lines[i].strip().startswith(("|", "```")):
                        lvl, t = items[-1]
                        items[-1] = (lvl, t + " " + lines[i].strip())
                        i += 1
                        continue
                    break
                indent = len(m2.group(1).replace("\t", "  "))
                lvl = 0 if indent < 2 else 1
                if indent >= 4:
                    issues.append(Issue("warning", L(i), "箇条書きは2階層までです。第3階層以降は第2階層として扱います"))
                items.append((lvl, m2.group(3).strip()))
                i += 1
            blocks.append(Bullets(items, ordered))
            continue
        para.append(raw)
        i += 1
    flush_para()
    return blocks


def _extract_fenced_divs(lines: List[str], start: int, slide: Slide, issues: List[Issue]):
    """::: notes / exercise / answer / source を取り出し、残りの行を返す。"""
    rest = []          # (line_no, text)
    i = 0
    extracted = []     # (index_in_rest, block)
    while i < len(lines):
        s = lines[i].strip()
        if s.startswith(":::") and s != ":::":
            head = s[3:].strip()
            kind, _, title = head.partition(" ")
            body = []
            ln = start + i
            i += 1
            depth_ok = False
            while i < len(lines):
                if lines[i].strip() == ":::":
                    depth_ok = True
                    break
                body.append(lines[i]); i += 1
            if not depth_ok:
                issues.append(Issue("error", ln, f"::: {kind} が ::: で閉じていません"))
            i += 1
            if kind == "notes":
                slide.notes = (slide.notes + "\n" if slide.notes else "") + "\n".join(b.rstrip() for b in body).strip()
            elif kind == "source":
                slide.source = " ".join(b.strip() for b in body if b.strip())
            elif kind in ("exercise", "answer"):
                inner = parse_blocks(body, ln + 1, issues)
                cls = Exercise if kind == "exercise" else Answer
                extracted.append((len(rest), cls(title.strip() or ("練習問題" if kind == "exercise" else "解答"), inner)))
            else:
                issues.append(Issue("error", ln, f"未対応の区画です: ::: {kind}(対応: notes, exercise, answer, source)"))
            continue
        rest.append((start + i, lines[i]))
        i += 1
    return rest, extracted


def parse(text: str) -> Deck:
    lines = text.lstrip("\ufeff").replace("\r\n", "\n").split("\n")
    issues: List[Issue] = []
    meta = {}
    i = 0
    if lines and lines[0].strip() == "---":
        j = 1
        while j < len(lines) and lines[j].strip() != "---":
            k, sep, v = lines[j].partition(":")
            if sep:
                meta[k.strip()] = v.strip().strip('"')
            j += 1
        if j >= len(lines):
            issues.append(Issue("error", 1, "メタ情報の --- が閉じていません"))
        i = j + 1
    if "title" not in meta:
        issues.append(Issue("error", 1, "メタ情報に title がありません"))

    chapters: List[Chapter] = []
    cur_ch = None
    cur_slide = None
    buf: List[str] = []
    buf_start = 0

    def close_slide():
        nonlocal buf
        if cur_slide is None:
            if any(b.strip() for b in buf):
                issues.append(Issue("warning", buf_start, "スライド(## 見出し)の外にある本文は無視しました"))
            buf = []
            return
        rest, extracted = _extract_fenced_divs(buf, buf_start, cur_slide, issues)
        # キーメッセージ
        body_lines = []
        for ln, t in rest:
            is_quote = t.strip().startswith(">")
            body_started = any(x.strip() for _, x in body_lines)
            if is_quote and not body_started:
                cur_slide.key_message += t.strip().lstrip(">").strip()
            elif is_quote:
                body_lines.append((ln, t.strip().lstrip(">").strip()))  # 2つ目以降の引用は段落扱い
            else:
                body_lines.append((ln, t))
        start = body_lines[0][0] if body_lines else buf_start
        blocks = parse_blocks([t for _, t in body_lines], start, issues, [n for n, _ in body_lines])
        # exercise/answer は本文の後ろに順序を保って追加
        for _, b in extracted:
            blocks.append(b)
        cur_slide.blocks = blocks
        if len(cur_slide.key_message) > LIMITS["key_message_chars"]:
            issues.append(Issue("warning", cur_slide.line, f"キーメッセージが{len(cur_slide.key_message)}字です。{LIMITS['key_message_chars']}字以内を推奨"))
        nb = sum(len(b.items) for b in blocks if isinstance(b, Bullets))
        if nb > LIMITS["bullets_per_slide"]:
            issues.append(Issue("warning", cur_slide.line, f"箇条書きが{nb}項目あります。{LIMITS['bullets_per_slide']}項目以内を推奨(分割を検討)"))
        if not blocks and not cur_slide.key_message:
            issues.append(Issue("warning", cur_slide.line, f"スライド「{cur_slide.title}」に本文がありません"))
        buf = []

    for idx in range(i, len(lines)):
        line = lines[idx]
        no = idx + 1
        in_fence = sum(1 for b in buf if b.strip().startswith("```")) % 2 == 1
        in_div = False   # ::: 区画の中では見出し・区切りを解釈しない
        for b in buf:
            st = b.strip()
            if st.startswith(":::") and st != ":::":
                in_div = True
            elif st == ":::":
                in_div = False
        in_fence = in_fence or in_div
        if not in_fence and re.match(r"^#\s+\S", line):
            close_slide(); cur_slide = None
            cur_ch = Chapter(line[1:].strip(), no)
            chapters.append(cur_ch)
            buf_start = no + 1
            continue
        if not in_fence and re.match(r"^##\s+\S", line):
            close_slide()
            if cur_ch is None:
                issues.append(Issue("warning", no, "章(# 見出し)の前にスライドがあります。無題の章を作成しました"))
                cur_ch = Chapter("", no); chapters.append(cur_ch)
            title = line[2:].strip()
            if len(title) > LIMITS["title_chars"]:
                issues.append(Issue("warning", no, f"スライドタイトルが{len(title)}字です。{LIMITS['title_chars']}字以内を推奨"))
            cur_slide = Slide(title, no)
            cur_ch.slides.append(cur_slide)
            buf_start = no + 1
            continue
        if not in_fence and re.match(r"^#{3,}\s", line):
            issues.append(Issue("warning", no, "### 以下の見出しは本文の段落として扱います"))
            line = line.lstrip("#").strip()
        if not in_fence and line.strip() == "---" and cur_slide is not None:
            # 明示的なスライド区切り(任意)。直後に ## が無い場合は区切りのみ。
            close_slide(); cur_slide = None
            buf_start = no + 1
            continue
        buf.append(line)
    close_slide()
    if not chapters:
        issues.append(Issue("error", 1, "章(# 見出し)が1つもありません"))
    return Deck(meta, chapters, issues)


def parse_file(path) -> Deck:
    with open(path, encoding="utf-8-sig") as f:   # BOM付きにも対応
        return parse(f.read())
