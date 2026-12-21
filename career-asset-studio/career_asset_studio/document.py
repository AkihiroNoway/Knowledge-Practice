"""出力文書の中間表現と、Markdown / HTML / Word への変換。

生成処理(reports.py)は書式を知らずに Document を組み立て、
変換は render_* が担う。伏せ字処理もここで全文字列に一括適用する。
"""

from __future__ import annotations

import html
import io
from dataclasses import dataclass, field


@dataclass
class Document:
    title: str
    subtitle: str = ""
    blocks: list = field(default_factory=list)
    warnings: list = field(default_factory=list)   # 出力に添える注意(漏えい検査結果など)
    chapter_breaks: bool = False                    # Word で章(h1)ごとに改ページ

    # 組み立て用の小さな API
    def h(self, level: int, text: str):
        self.blocks.append({"t": "h", "level": level, "text": text})

    def p(self, text: str):
        if text:
            self.blocks.append({"t": "p", "text": text})

    def note(self, text: str):
        self.blocks.append({"t": "note", "text": text})

    def ul(self, items):
        items = [x for x in items if x]
        if items:
            self.blocks.append({"t": "ul", "items": items})

    def table(self, headers, rows, widths=None):
        if rows:
            self.blocks.append({"t": "table", "headers": headers, "rows": rows, "widths": widths})

    def kv(self, pairs):
        """項目名と値の2列表(値が空の行は出さない)。"""
        rows = [[k, v] for k, v in pairs if v not in (None, "", [])]
        if rows:
            self.blocks.append({"t": "kv", "rows": rows})

    def map_text(self, fn):
        """全文字列に fn を適用する(伏せ字処理用)。"""
        self.title = fn(self.title)
        self.subtitle = fn(self.subtitle)
        for b in self.blocks:
            if "text" in b:
                b["text"] = fn(b["text"])
            if "items" in b:
                b["items"] = [fn(x) for x in b["items"]]
            if "rows" in b:
                b["rows"] = [[fn(str(c)) for c in r] for r in b["rows"]]
            if "headers" in b:
                b["headers"] = [fn(x) for x in b["headers"]]

    def plain_text(self) -> str:
        parts = [self.title, self.subtitle]
        for b in self.blocks:
            parts.append(b.get("text", ""))
            parts.extend(b.get("items", []))
            parts.extend(b.get("headers", []))
            for r in b.get("rows", []):
                parts.extend(str(c) for c in r)
        return "\n".join(parts)


# ---------------------------------------------------------------------------
# Markdown
# ---------------------------------------------------------------------------

def _md_cell(s: str) -> str:
    return str(s).replace("|", "\\|").replace("\n", "<br>")


def render_markdown(doc: Document) -> str:
    out = [f"# {doc.title}", ""]
    if doc.subtitle:
        out += [doc.subtitle, ""]
    for w in doc.warnings:
        out += [f"> 注意: {w}", ""]
    for b in doc.blocks:
        t = b["t"]
        if t == "h":
            out += ["#" * (b["level"] + 1) + " " + b["text"], ""]
        elif t == "p":
            out += [b["text"], ""]
        elif t == "note":
            out += [f"> {b['text']}", ""]
        elif t == "ul":
            out += [f"- {x}" for x in b["items"]] + [""]
        elif t in ("table", "kv"):
            headers = b.get("headers") or ["項目", "内容"]
            out.append("| " + " | ".join(_md_cell(x) for x in headers) + " |")
            out.append("|" + "|".join("---" for _ in headers) + "|")
            for r in b["rows"]:
                out.append("| " + " | ".join(_md_cell(c) for c in r) + " |")
            out.append("")
    return "\n".join(out).rstrip() + "\n"


# ---------------------------------------------------------------------------
# HTML(印刷して PDF 化できる体裁)
# ---------------------------------------------------------------------------

_CSS = """
@page { size: A4; margin: 18mm 16mm; }
* { box-sizing: border-box; }
body { font-family: "Meiryo UI", Meiryo, "Hiragino Sans", "Noto Sans JP", sans-serif;
       color: #404040; background: #FFFFFF; font-size: 10.5pt; line-height: 1.65;
       max-width: 190mm; margin: 0 auto; padding: 8mm 0; }
h1 { color: #17365D; font-size: 18pt; margin: 0 0 2mm; border-bottom: 2px solid #17365D; padding-bottom: 2mm; }
h2 { color: #17365D; font-size: 13pt; margin: 7mm 0 2mm; border-left: 4px solid #17365D; padding-left: 2.5mm; }
h3 { color: #17365D; font-size: 11pt; margin: 5mm 0 1.5mm; }
h4 { color: #404040; font-size: 10.5pt; margin: 4mm 0 1mm; }
.subtitle { color: #404040; margin: 0 0 5mm; }
p { margin: 0 0 2.5mm; white-space: pre-wrap; }
ul { margin: 0 0 3mm; padding-left: 5mm; }
li { margin: 0.5mm 0; }
table { border-collapse: collapse; width: 100%; margin: 1mm 0 4mm; font-size: 9.5pt; }
th, td { border: 1px solid #D9D9D9; padding: 1.2mm 2mm; vertical-align: top; text-align: left; white-space: pre-wrap; }
th { background: #F2F2F2; color: #17365D; font-weight: bold; }
table.kv td:first-child { background: #F2F2F2; color: #17365D; width: 28%; font-weight: bold; }
.note { border-left: 3px solid #0070C0; padding: 1mm 3mm; color: #404040; background: #FFFFFF; margin: 2mm 0 4mm; }
.warn { border: 1px solid #C00000; color: #C00000; padding: 2mm 3mm; margin: 0 0 4mm; }
@media print { h2, h3 { break-after: avoid; } tr { break-inside: avoid; } }
"""


def render_html(doc: Document) -> str:
    e = html.escape
    out = [
        "<!DOCTYPE html>", '<html lang="ja"><head><meta charset="utf-8">',
        f"<title>{e(doc.title)}</title><style>{_CSS}</style></head><body>",
        f"<h1>{e(doc.title)}</h1>",
    ]
    if doc.subtitle:
        out.append(f'<p class="subtitle">{e(doc.subtitle)}</p>')
    for w in doc.warnings:
        out.append(f'<div class="warn">注意: {e(w)}</div>')
    for b in doc.blocks:
        t = b["t"]
        if t == "h":
            lv = min(b["level"] + 1, 4)
            out.append(f"<h{lv}>{e(b['text'])}</h{lv}>")
        elif t == "p":
            out.append(f"<p>{e(b['text'])}</p>")
        elif t == "note":
            out.append(f'<div class="note">{e(b["text"])}</div>')
        elif t == "ul":
            out.append("<ul>" + "".join(f"<li>{e(x)}</li>" for x in b["items"]) + "</ul>")
        elif t == "table":
            cg = ""
            if b.get("widths") and len(b["widths"]) == len(b["headers"]):
                tot = sum(b["widths"])
                cg = "<colgroup>" + "".join(f'<col style="width:{100 * w / tot:.1f}%">'
                                            for w in b["widths"]) + "</colgroup>"
            out.append("<table>" + cg + "<thead><tr>" + "".join(f"<th>{e(h)}</th>" for h in b["headers"])
                       + "</tr></thead><tbody>")
            for r in b["rows"]:
                out.append("<tr>" + "".join(f"<td>{e(str(c))}</td>" for c in r) + "</tr>")
            out.append("</tbody></table>")
        elif t == "kv":
            out.append('<table class="kv"><tbody>')
            for k, v in b["rows"]:
                out.append(f"<tr><td>{e(str(k))}</td><td>{e(str(v))}</td></tr>")
            out.append("</tbody></table>")
    out.append("</body></html>")
    return "\n".join(out)


# ---------------------------------------------------------------------------
# Word (.docx) — python-docx がある場合のみ
# ---------------------------------------------------------------------------

FONT = "Meiryo UI"
NAVY = (0x17, 0x36, 0x5D)
BODY = (0x40, 0x40, 0x40)


def docx_available() -> bool:
    try:
        import docx  # noqa: F401
        return True
    except ImportError:
        return False


def _set_font(run_or_style, size=None, bold=None, color=None):
    from docx.oxml.ns import qn
    from docx.shared import Pt, RGBColor
    font = run_or_style.font
    font.name = FONT
    el = run_or_style.element if hasattr(run_or_style, "element") else run_or_style._element
    rpr = el.get_or_add_rPr()
    rfonts = rpr.find(qn("w:rFonts"))
    if rfonts is None:
        rfonts = rpr.makeelement(qn("w:rFonts"), {})
        rpr.append(rfonts)
    for attr in ("w:ascii", "w:hAnsi", "w:eastAsia", "w:cs"):
        rfonts.set(qn(attr), FONT)
    for attr in ("w:asciiTheme", "w:hAnsiTheme", "w:eastAsiaTheme", "w:cstheme"):
        rfonts.attrib.pop(qn(attr), None)
    if size:
        font.size = Pt(size)
    if bold is not None:
        font.bold = bold
    if color:
        font.color.rgb = RGBColor(*color)


def _shade(cell, hex_fill):
    from docx.oxml.ns import qn
    tcpr = cell._element.get_or_add_tcPr()
    shd = tcpr.makeelement(qn("w:shd"), {qn("w:val"): "clear", qn("w:color"): "auto",
                                          qn("w:fill"): hex_fill})
    tcpr.append(shd)


def render_docx(doc: Document) -> bytes:
    import docx
    from docx.enum.table import WD_TABLE_ALIGNMENT
    from docx.shared import Mm, Pt

    d = docx.Document()
    sec = d.sections[0]
    sec.page_width, sec.page_height = Mm(210), Mm(297)
    sec.left_margin = sec.right_margin = Mm(18)
    sec.top_margin = sec.bottom_margin = Mm(18)

    st = d.styles
    _set_font(st["Normal"], 10.5, color=BODY)
    st["Normal"].paragraph_format.space_after = Pt(4)
    sizes = {"Title": 18, "Heading 1": 14, "Heading 2": 12, "Heading 3": 11, "Heading 4": 10.5}
    for name, size in sizes.items():
        _set_font(st[name], size, bold=True, color=NAVY)
        st[name].paragraph_format.space_before = Pt(10 if name != "Title" else 0)
        st[name].paragraph_format.space_after = Pt(4)
        st[name].paragraph_format.keep_with_next = True
        st[name].font.italic = False
    # 既定テンプレートの題名罫線(テーマ色)を濃紺の細線に統一する
    from docx.oxml.ns import qn
    for bdr in st["Title"].element.iter(qn("w:bottom")):
        bdr.set(qn("w:color"), "17365D")
        bdr.attrib.pop(qn("w:themeColor"), None)
    st["Heading 1"].paragraph_format.page_break_before = bool(doc.chapter_breaks)
    for name in ("List Bullet", "Table Grid"):
        _set_font(st[name], 10.5 if name == "List Bullet" else 9.5, color=BODY)

    d.add_paragraph(doc.title, style="Title")
    if doc.subtitle:
        d.add_paragraph(doc.subtitle)
    for w in doc.warnings:
        p = d.add_paragraph()
        _set_font(p.add_run("注意: " + w), color=(0xC0, 0x00, 0x00))

    def set_widths(tbl, widths_mm):
        tbl.autofit = False
        for i, w in enumerate(widths_mm):
            tbl.columns[i].width = Mm(w)
            for cell in tbl.columns[i].cells:
                cell.width = Mm(w)

    def add_table(headers, rows, kv=False, widths=None):
        ncol = len(rows[0]) if rows else len(headers)
        tbl = d.add_table(rows=0, cols=ncol)
        tbl.style = st["Table Grid"]
        tbl.alignment = WD_TABLE_ALIGNMENT.LEFT
        if headers and not kv:
            cells = tbl.add_row().cells
            for c, h in zip(cells, headers):
                c.text = ""
                _set_font(c.paragraphs[0].add_run(str(h)), 9.5, True, NAVY)
                _shade(c, "F2F2F2")
        for r in rows:
            cells = tbl.add_row().cells
            for i, (c, v) in enumerate(zip(cells, r)):
                c.text = ""
                lines = str(v).split("\n")
                para = c.paragraphs[0]
                for j, line in enumerate(lines):
                    if j:
                        para = c.add_paragraph()
                    bold = kv and i == 0
                    _set_font(para.add_run(line), 9.5, bold, NAVY if bold else BODY)
                if kv and i == 0:
                    _shade(c, "F2F2F2")
        if kv:
            set_widths(tbl, [45, 129])
        elif widths and len(widths) == ncol:
            total = sum(widths)
            set_widths(tbl, [174 * w / total for w in widths])
        d.add_paragraph()

    for b in doc.blocks:
        t = b["t"]
        if t == "h":
            d.add_paragraph(b["text"], style=f"Heading {min(b['level'], 4)}")
        elif t == "p":
            for para in b["text"].split("\n"):
                d.add_paragraph(para)
        elif t == "note":
            p = d.add_paragraph()
            _set_font(p.add_run(b["text"]), 9.5, color=(0x00, 0x70, 0xC0))
        elif t == "ul":
            for x in b["items"]:
                d.add_paragraph(x, style="List Bullet")
        elif t == "table":
            add_table(b["headers"], b["rows"], widths=b.get("widths"))
        elif t == "kv":
            add_table(None, b["rows"], kv=True)

    buf = io.BytesIO()
    d.save(buf)
    return buf.getvalue()


FORMATS = {
    "md": ("text/markdown; charset=utf-8", ".md"),
    "html": ("text/html; charset=utf-8", ".html"),
    "docx": ("application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".docx"),
}


def render(doc: Document, fmt: str):
    if fmt == "md":
        return render_markdown(doc).encode("utf-8")
    if fmt == "html":
        return render_html(doc).encode("utf-8")
    if fmt == "docx":
        if not docx_available():
            raise RuntimeError("Word 出力には python-docx が必要です(pip install python-docx)")
        return render_docx(doc)
    raise ValueError(f"未知の形式: {fmt}")
