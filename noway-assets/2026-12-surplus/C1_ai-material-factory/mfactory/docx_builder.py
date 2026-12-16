"""Deck -> DOCX(受講者テキスト)生成。

規約: 本文 Meiryo UI、コード Cascadia Code、章見出し(見出し1)は段落スタイルの「段落前で改ページ」、
練習問題・解説どうしは段落前の間隔(18pt)で区切り、空行で位置調整しない。
講師ノートは受講者テキストに含めない(--with-notes で講師用版を出せる)。
"""
from __future__ import annotations
import re

from docx import Document
from docx.enum.style import WD_STYLE_TYPE
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_LINE_SPACING
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Mm, Pt, RGBColor

from . import style as S
from .model import Answer, Bullets, Code, Deck, Diagram, Exercise, Paragraph, Table

THEME_ATTRS = ("w:asciiTheme", "w:hAnsiTheme", "w:eastAsiaTheme", "w:cstheme")


def _set_rfonts(rPr, font):
    rf = rPr.find(qn("w:rFonts"))
    if rf is None:
        rf = OxmlElement("w:rFonts")
        rPr.insert(0, rf)
    for a in THEME_ATTRS:
        if rf.get(qn(a)) is not None:
            del rf.attrib[qn(a)]
    for a in ("w:ascii", "w:hAnsi", "w:eastAsia", "w:cs"):
        rf.set(qn(a), font)


def _style_font(st, font, size=None, color=None, bold=None):
    rPr = st.element.get_or_add_rPr()
    _set_rfonts(rPr, font)
    if size:
        st.font.size = Pt(size)
    if color:
        st.font.color.rgb = RGBColor.from_string(color)
    if bold is not None:
        st.font.bold = bold


def _shade(el_pr, fill):
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear"); shd.set(qn("w:color"), "auto"); shd.set(qn("w:fill"), fill)
    el_pr.append(shd)


def setup_styles(doc):
    # 既定(docDefaults)の書体も Meiryo UI に
    styles_el = doc.styles.element
    rpr_default = styles_el.find(qn("w:docDefaults")).find(qn("w:rPrDefault")).find(qn("w:rPr"))
    _set_rfonts(rpr_default, S.FONT_JA)
    # 全スタイルからテーマ書体参照を除去(テーマ書体は明示書体より優先されるため)
    for rf in styles_el.iter(qn("w:rFonts")):
        for a in THEME_ATTRS:
            if rf.get(qn(a)) is not None:
                del rf.attrib[qn(a)]
        for a in ("w:ascii", "w:hAnsi", "w:eastAsia", "w:cs"):
            rf.set(qn(a), S.FONT_JA)

    normal = doc.styles["Normal"]
    _style_font(normal, S.FONT_JA, S.DOCX_BODY_PT, S.BLACK)
    pf = normal.paragraph_format
    pf.space_after = Pt(4); pf.line_spacing = 1.25

    for name, size, before, after in (("Heading 1", S.DOCX_H1_PT, 0, 12), ("Heading 2", S.DOCX_H2_PT, 14, 6),
                                      ("Heading 3", S.DOCX_H3_PT, 10, 4)):
        st = doc.styles[name]
        _style_font(st, S.FONT_JA, size, S.NAVY, True)
        st.font.italic = False
        st.paragraph_format.space_before = Pt(before)
        st.paragraph_format.space_after = Pt(after)
        st.paragraph_format.keep_with_next = True
    doc.styles["Heading 1"].paragraph_format.page_break_before = True   # 章ごとに改ページ(段落前で改ページ)
    for name in ("Title", "Subtitle"):
        st = doc.styles[name]
        _style_font(st, S.FONT_JA, 26 if name == "Title" else 14, S.NAVY if name == "Title" else S.BODY, name == "Title")
        st.font.italic = False
        # Title の下罫線など既定装飾を除去
        pPr = st.element.find(qn("w:pPr"))
        if pPr is not None:
            for b in pPr.findall(qn("w:pBdr")):
                pPr.remove(b)

    def add_para_style(name, base="Normal"):
        st = doc.styles.add_style(name, WD_STYLE_TYPE.PARAGRAPH)
        st.base_style = doc.styles[base]
        st.quick_style = True
        return st

    km = add_para_style("要点")
    _style_font(km, S.FONT_JA, S.DOCX_BODY_PT + 0.5, S.ACCENT, True)
    km.paragraph_format.space_before = Pt(2); km.paragraph_format.space_after = Pt(6)

    code = add_para_style("コード")
    _style_font(code, S.FONT_CODE, S.DOCX_CODE_PT, S.BLACK)
    cpf = code.paragraph_format
    cpf.space_before = Pt(0); cpf.space_after = Pt(0); cpf.line_spacing = 1.0
    cpf.left_indent = Mm(3); cpf.keep_together = True; cpf.keep_with_next = True
    _shade(code.element.get_or_add_pPr(), S.SUBBG)

    ex = add_para_style("練習問題見出し", "Heading 3")
    ex.paragraph_format.space_before = Pt(S.DOCX_EXERCISE_GAP_PT)
    ex.paragraph_format.keep_with_next = True
    ans = add_para_style("解説見出し", "Heading 3")
    ans.paragraph_format.space_before = Pt(S.DOCX_EXERCISE_GAP_PT)
    ans.paragraph_format.keep_with_next = True

    src = add_para_style("出典")
    _style_font(src, S.FONT_JA, 8.5, S.BODY)

    note = add_para_style("講師メモ")
    _style_font(note, S.FONT_JA, 9.5, S.BODY)
    note.paragraph_format.left_indent = Mm(4)

    for name in ("List Bullet", "List Bullet 2", "List Number"):
        _style_font(doc.styles[name], S.FONT_JA)

    cap = add_para_style("図表番号")
    _style_font(cap, S.FONT_JA, 9.5, S.NAVY, True)
    cap.paragraph_format.space_before = Pt(6); cap.paragraph_format.space_after = Pt(2)
    cap.paragraph_format.keep_with_next = True


def _set_cell_border(cell, color=S.RULE):
    tcPr = cell._tc.get_or_add_tcPr()
    borders = OxmlElement("w:tcBorders")
    for side in ("top", "left", "bottom", "right"):
        b = OxmlElement(f"w:{side}")
        b.set(qn("w:val"), "single"); b.set(qn("w:sz"), "4"); b.set(qn("w:color"), color)
        borders.append(b)
    tcPr.append(borders)


def _cell_text(cell, text, bold=False, color=S.BLACK, align="left", fill=None, font=S.FONT_JA, size=S.DOCX_BODY_PT - 1):
    cell.text = ""
    p = cell.paragraphs[0]
    p.paragraph_format.space_after = Pt(0)
    p.alignment = {"left": WD_ALIGN_PARAGRAPH.LEFT, "right": WD_ALIGN_PARAGRAPH.RIGHT,
                   "center": WD_ALIGN_PARAGRAPH.CENTER}[align]
    r = p.add_run(text)
    r.bold = bold
    r.font.size = Pt(size)
    r.font.color.rgb = RGBColor.from_string(color)
    _set_rfonts(r._r.get_or_add_rPr(), font)
    _set_cell_border(cell)
    if fill:
        _shade(cell._tc.get_or_add_tcPr(), fill)


class DocxBuilder:
    def __init__(self, deck: Deck, with_notes=False):
        self.deck = deck
        self.with_notes = with_notes
        self.doc = Document()
        sec = self.doc.sections[0]
        sec.page_width = Mm(210); sec.page_height = Mm(297)
        sec.left_margin = sec.right_margin = Mm(22)
        sec.top_margin = sec.bottom_margin = Mm(20)
        setup_styles(self.doc)
        self.fig_no = 0
        self.tab_no = 0
        self._after_table = False

    # -- 部品
    def para(self, text, style=None):
        p = self.doc.add_paragraph(style=style)
        self._runs(p, text)
        if self._after_table:
            # 表の直後は空行ではなく段落前の間隔で区切る
            p.paragraph_format.space_before = Pt(8)
            self._after_table = False
        return p

    def heading(self, text, style):
        self._after_table = False
        return self.doc.add_paragraph(text, style=style)

    def _runs(self, p, text):
        # `code` 記法をコード書体に
        parts = re.split(r"(`[^`]+`)", text)
        for part in parts:
            if not part:
                continue
            if part.startswith("`") and part.endswith("`"):
                r = p.add_run(part[1:-1]); _set_rfonts(r._r.get_or_add_rPr(), S.FONT_CODE)
            else:
                p.add_run(part)

    def block(self, b):
        if isinstance(b, Paragraph):
            self.para(b.text)
        elif isinstance(b, Bullets):
            for lvl, t in b.items:
                st = "List Number" if (b.ordered and lvl == 0) else ("List Bullet 2" if lvl else "List Bullet")
                self.para(t, st)
        elif isinstance(b, Code):
            for line in b.text.split("\n"):
                p = self.doc.add_paragraph(style="コード")
                p.add_run(line if line else " ")
            last = self.doc.paragraphs[-1]
            last.paragraph_format.keep_with_next = False
            last.paragraph_format.space_after = Pt(6)
        elif isinstance(b, Table):
            self.tab_no += 1
            self.para(f"表{self.tab_no}", "図表番号")
            tbl = self.doc.add_table(rows=len(b.rows) + 1, cols=len(b.header))
            tbl.alignment = WD_TABLE_ALIGNMENT.LEFT
            num = re.compile(r"^[\s+\-−]?[\d,]+(\.\d+)?\s*(%|円|件|人|時間|分|pt)?$")
            for c, h in enumerate(b.header):
                _cell_text(tbl.cell(0, c), h, True, S.WHITE, "left", S.NAVY)
            for r, row in enumerate(b.rows, 1):
                for c, v in enumerate(row):
                    al = b.align[c]
                    if al == "auto":
                        al = "right" if num.match(v or "") else "left"
                    _cell_text(tbl.cell(r, c), v, align=al)
            # 見出し行の繰り返し
            trPr = tbl.rows[0]._tr.get_or_add_trPr()
            th = OxmlElement("w:tblHeader"); th.set(qn("w:val"), "true"); trPr.append(th)
            self._after_table = True
        elif isinstance(b, Diagram):
            self.fig_no += 1
            self.para(f"図{self.fig_no}", "図表番号")
            if b.type == "flow":
                rows = []
                for row in b.rows:
                    cells = []
                    for i, (name, lab) in enumerate(row):
                        cells.append(("node", name))
                        if i < len(row) - 1:
                            cells.append(("arrow", lab or ""))
                    rows.append(cells)
                ncol = max(len(c) for c in rows)
                tbl = self.doc.add_table(rows=len(rows), cols=ncol)
                for ri, cells in enumerate(rows):
                    for i, (k, v) in enumerate(cells):
                        if k == "node":
                            _cell_text(tbl.cell(ri, i), v, align="center", fill=S.SUBBG)
                        else:
                            c = tbl.cell(ri, i)
                            c.text = ""
                            p = c.paragraphs[0]; p.alignment = WD_ALIGN_PARAGRAPH.CENTER
                            p.paragraph_format.space_after = Pt(0)
                            if v:
                                r = p.add_run(v); r.font.size = Pt(8); r.font.color.rgb = RGBColor.from_string(S.ACCENT)
                                _set_rfonts(r._r.get_or_add_rPr(), S.FONT_CODE)
                                r.add_break()
                            r = p.add_run("→"); r.font.size = Pt(12)
                            _set_rfonts(r._r.get_or_add_rPr(), S.FONT_JA)
                self._after_table = True
            else:
                tbl = self.doc.add_table(rows=len(b.rows), cols=2)
                for i, (name, desc) in enumerate(b.rows):
                    _cell_text(tbl.cell(i, 0), name, True, S.WHITE, fill=S.NAVY)
                    _cell_text(tbl.cell(i, 1), desc)
                self._after_table = True

    def build(self, path):
        m = self.deck.meta
        self.heading(m.get("title", ""), "Title")
        if m.get("subtitle"):
            self.heading(m["subtitle"], "Subtitle")
        info = "  ".join(x for x in (m.get("course", ""), m.get("date", ""), m.get("author", "")) if x)
        if info:
            self.para(info)
        # 目次(章・節の一覧を本文として生成。Wordの目次フィールドは更新操作が必要なため使わない)
        self.para("目次", "Heading 2")
        for i, ch in enumerate(self.deck.chapters, 1):
            self.para(f"第{i}章  {ch.title}")
            for sl in ch.slides:
                self.para(sl.title, "List Bullet 2")

        for i, ch in enumerate(self.deck.chapters, 1):
            self.heading(f"第{i}章  {ch.title}", "Heading 1")
            exercises, answers = [], []
            for sl in ch.slides:
                self.heading(sl.title, "Heading 2")
                if sl.key_message:
                    self.para(sl.key_message, "要点")
                for b in sl.blocks:
                    if isinstance(b, Exercise):
                        exercises.append(b)
                    elif isinstance(b, Answer):
                        answers.append(b)
                    else:
                        self.block(b)
                if sl.source:
                    self.para(sl.source, "出典")
                if self.with_notes and sl.notes:
                    self.para("講師メモ: " + sl.notes.replace("\n", " "), "講師メモ")
            if exercises:
                self.heading("練習問題", "Heading 2")
                for ex in exercises:
                    self.heading(ex.title, "練習問題見出し")
                    for b in ex.blocks:
                        self.block(b)
            if answers:
                h = self.heading("解答・解説", "Heading 2")
                h.paragraph_format.page_break_before = True   # 解答は問題と別ページ(先に答えが目に入らないように)
                for an in answers:
                    self.heading(an.title, "解説見出し")
                    for b in an.blocks:
                        self.block(b)
        # フッターに頁番号(PAGEフィールド)
        footer = self.doc.sections[0].footer.paragraphs[0]
        footer.alignment = WD_ALIGN_PARAGRAPH.RIGHT
        r = footer.add_run()
        for kind, text in (("begin", None), (None, "PAGE"), ("end", None)):
            if kind:
                fc = OxmlElement("w:fldChar"); fc.set(qn("w:fldCharType"), kind); r._r.append(fc)
            else:
                it = OxmlElement("w:instrText"); it.set(qn("xml:space"), "preserve"); it.text = text; r._r.append(it)
        self.doc.core_properties.title = m.get("title", "")
        self.doc.core_properties.author = m.get("author", "")
        self.doc.save(path)


def build_docx(deck: Deck, path, with_notes=False):
    DocxBuilder(deck, with_notes).build(path)
