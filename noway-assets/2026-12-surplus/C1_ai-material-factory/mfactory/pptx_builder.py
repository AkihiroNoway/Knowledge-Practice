"""Deck -> PPTX 生成。全要素をネイティブ要素(テキストボックス・直角矩形・直線コネクタ・表)で作る。

方針:
- python-pptx が自動図形に付ける <p:style>(テーマの塗り・影を参照)を必ず削除し、塗り・線・効果を明示する。
- テーマ自体も単色・効果なしに書き換え、書体は Meiryo UI に統一する(二重の防御)。
- 文字は自動縮小せず(noAutofit)、行送りを固定ptにして、描画環境による差を小さくする。
- 収まらない場合は本文18pt未満に縮小せず、警告を出して分割を促す。
"""
from __future__ import annotations
import copy
import math
import unicodedata
from typing import List

from lxml import etree
from pptx import Presentation
from pptx.enum.shapes import MSO_CONNECTOR, MSO_SHAPE
from pptx.opc.constants import RELATIONSHIP_TYPE as RT
from pptx.oxml.ns import qn
from pptx.util import Emu, Pt

from . import style as S
from .model import (Answer, Bullets, Code, Deck, Diagram, Exercise, Issue,
                    Paragraph, Slide, Table)

A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"
NO_STYLE_TABLE = "{2D5ABB26-0587-4C30-8999-92F81FD0307C}"   # 組込み「スタイルなし、表のグリッドなし」
LINE_FACTOR = 1.25   # 固定行送り = 文字サイズ x 1.25


# ---------------------------------------------------------------- 文字量の見積り
def text_em(s: str) -> float:
    w = 0.0
    for c in s:
        if unicodedata.east_asian_width(c) in ("W", "F", "A"):
            w += 1.0
        elif c == " ":
            w += 0.3
        else:
            w += 0.56
    return w


def count_lines(text: str, pt: float, width_emu: int, loss: float = 1.06) -> int:
    width_pt = width_emu / S.EMU_PER_PT
    per_line = max(width_pt / pt, 1.0)
    total = 0
    for para in text.split("\n"):
        em = text_em(para) * loss   # 改行位置のロス(1語だけの短い文字列では1.0でよい)
        total += max(1, math.ceil(em / per_line))
    return total


def lines_height(lines: int, pt: float, paras: int = 1, space_pt: float = 0) -> int:
    return int((lines * pt * LINE_FACTOR + max(paras - 1, 0) * space_pt) * S.EMU_PER_PT)


# ---------------------------------------------------------------- XML ヘルパー
def _rgb(parent, tag, color):
    el = etree.SubElement(parent, qn(tag))
    c = etree.SubElement(el, qn("a:srgbClr"))
    c.set("val", color)
    return el


def set_run_font(run, size, color, bold=False, font=S.FONT_JA):
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.color.rgb = _RGB(color)
    rPr = run._r.get_or_add_rPr()
    for tag in ("a:latin", "a:ea", "a:cs"):
        for old in rPr.findall(qn(tag)):
            rPr.remove(old)
    # rPr の子要素順序: ln, fill, effect..., latin, ea, cs, sym ...
    for tag in ("a:latin", "a:ea", "a:cs"):
        el = etree.SubElement(rPr, qn(tag))
        el.set("typeface", font)
    rPr.set("lang", "ja-JP")
    rPr.set("altLang", "en-US")


def _RGB(hexstr):
    from pptx.dml.color import RGBColor
    return RGBColor.from_string(hexstr)


def strip_style(shape):
    """<p:style> を削除し、効果なしを明示する。"""
    el = shape._element
    st = el.find(qn("p:style"))
    if st is not None:
        el.remove(st)
    spPr = el.find(qn("p:spPr"))
    if spPr is not None and spPr.find(qn("a:effectLst")) is None:
        eff = etree.Element(qn("a:effectLst"))
        ln = spPr.find(qn("a:ln"))
        anchor = ln
        if anchor is None:
            for tag in ("a:noFill", "a:solidFill", "a:gradFill", "a:blipFill", "a:pattFill", "a:grpFill",
                        "a:prstGeom", "a:custGeom", "a:xfrm"):
                anchor = spPr.find(qn(tag))
                if anchor is not None:
                    break
        if anchor is not None:
            anchor.addnext(eff)
        else:
            spPr.insert(0, eff)


def set_para_spacing(p, pt, space_before=0, space_after=0):
    pPr = p._p.get_or_add_pPr()
    for tag in ("a:lnSpc", "a:spcBef", "a:spcAft"):
        for old in pPr.findall(qn(tag)):
            pPr.remove(old)
    ln = etree.Element(qn("a:lnSpc")); sp = etree.SubElement(ln, qn("a:spcPts")); sp.set("val", str(int(pt * LINE_FACTOR * 100)))
    bef = etree.Element(qn("a:spcBef")); sp = etree.SubElement(bef, qn("a:spcPts")); sp.set("val", str(int(space_before * 100)))
    aft = etree.Element(qn("a:spcAft")); sp = etree.SubElement(aft, qn("a:spcPts")); sp.set("val", str(int(space_after * 100)))
    # pPr 子要素順: lnSpc, spcBef, spcAft, bu*...
    pPr.insert(0, aft); pPr.insert(0, bef); pPr.insert(0, ln)


def set_bullet(p, level, ordered, size):
    pPr = p._p.get_or_add_pPr()
    indent_emu = int(size * 1.1 * S.EMU_PER_PT)
    marl = indent_emu * (level + 1)
    pPr.set("marL", str(marl))
    pPr.set("indent", str(-indent_emu))
    pPr.set("lvl", "0")
    for tag in ("a:buNone", "a:buChar", "a:buAutoNum", "a:buFont", "a:buClr", "a:buSzPct"):
        for old in pPr.findall(qn(tag)):
            pPr.remove(old)
    buf = etree.SubElement(pPr, qn("a:buFont")); buf.set("typeface", S.FONT_JA)
    if ordered and level == 0:
        b = etree.SubElement(pPr, qn("a:buAutoNum")); b.set("type", "arabicPeriod")
    else:
        b = etree.SubElement(pPr, qn("a:buChar")); b.set("char", "・" if level == 0 else "−")


def no_bullet(p):
    pPr = p._p.get_or_add_pPr()
    if pPr.find(qn("a:buNone")) is None:
        etree.SubElement(pPr, qn("a:buNone"))


def add_text(slide, x, y, w, h, paras, *, anchor="t", insets=(0.05, 0.03, 0.05, 0.03), name=None):
    """paras: [ {text|runs, size, color, bold, align, level, ordered, bullet, font, space_before} ]"""
    tb = slide.shapes.add_textbox(Emu(x), Emu(y), Emu(w), Emu(h))
    if name:
        tb.name = name
    tf = tb.text_frame
    tf.word_wrap = True
    bodyPr = tf._txBody.find(qn("a:bodyPr"))
    l, t, r, b = insets
    bodyPr.set("lIns", str(int(l * S.EMU_PER_IN))); bodyPr.set("tIns", str(int(t * S.EMU_PER_IN)))
    bodyPr.set("rIns", str(int(r * S.EMU_PER_IN))); bodyPr.set("bIns", str(int(b * S.EMU_PER_IN)))
    bodyPr.set("anchor", anchor)
    for old in list(bodyPr):
        bodyPr.remove(old)
    etree.SubElement(bodyPr, qn("a:noAutofit"))
    first = True
    for spec in paras:
        p = tf.paragraphs[0] if first else tf.add_paragraph()
        first = False
        size = spec.get("size", S.SIZE_BODY_MAX)
        set_para_spacing(p, size, spec.get("space_before", 0), 0)
        if spec.get("bullet"):
            set_bullet(p, spec.get("level", 0), spec.get("ordered", False), size)
        else:
            no_bullet(p)
        algn = {"left": "l", "right": "r", "center": "ctr"}[spec.get("align", "left")]
        p._p.get_or_add_pPr().set("algn", algn)
        runs = spec.get("runs") or [dict(text=spec.get("text", ""))]
        for rs in runs:
            r = p.add_run()
            r.text = rs["text"]
            set_run_font(r, rs.get("size", size), rs.get("color", spec.get("color", S.BODY)),
                         rs.get("bold", spec.get("bold", False)), rs.get("font", spec.get("font", S.FONT_JA)))
    return tb


def add_rect(slide, x, y, w, h, fill=None, line=S.RULE, line_pt=0.75, name=None):
    shp = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, Emu(x), Emu(y), Emu(w), Emu(h))
    if name:
        shp.name = name
    if fill:
        shp.fill.solid(); shp.fill.fore_color.rgb = _RGB(fill)
    else:
        shp.fill.background()
    if line:
        shp.line.color.rgb = _RGB(line); shp.line.width = Pt(line_pt)
    else:
        shp.line.fill.background()
    strip_style(shp)
    return shp


def add_line(slide, x1, y1, x2, y2, color=S.NAVY, pt=1.0, arrow=False, name=None):
    c = slide.shapes.add_connector(MSO_CONNECTOR.STRAIGHT, Emu(x1), Emu(y1), Emu(x2), Emu(y2))
    if name:
        c.name = name
    c.line.color.rgb = _RGB(color)
    c.line.width = Pt(pt)
    strip_style(c)
    if arrow:
        ln = c._element.spPr.find(qn("a:ln"))
        te = etree.SubElement(ln, qn("a:tailEnd")); te.set("type", "triangle"); te.set("w", "med"); te.set("len", "med")
    return c


def rect_text(shape, paras, anchor="ctr", insets=(0.08, 0.04, 0.08, 0.04)):
    """矩形の中に文字を入れる(図解のノード用)。"""
    tf = shape.text_frame
    tf.word_wrap = True
    bodyPr = tf._txBody.find(qn("a:bodyPr"))
    l, t, r, b = insets
    bodyPr.set("lIns", str(int(l * S.EMU_PER_IN))); bodyPr.set("tIns", str(int(t * S.EMU_PER_IN)))
    bodyPr.set("rIns", str(int(r * S.EMU_PER_IN))); bodyPr.set("bIns", str(int(b * S.EMU_PER_IN)))
    bodyPr.set("anchor", anchor)
    for old in list(bodyPr):
        bodyPr.remove(old)
    etree.SubElement(bodyPr, qn("a:noAutofit"))
    first = True
    for spec in paras:
        p = tf.paragraphs[0] if first else tf.add_paragraph()
        first = False
        size = spec["size"]
        set_para_spacing(p, size)
        no_bullet(p)
        p._p.get_or_add_pPr().set("algn", {"left": "l", "center": "ctr"}[spec.get("align", "center")])
        r = p.add_run(); r.text = spec["text"]
        set_run_font(r, size, spec.get("color", S.BLACK), spec.get("bold", False))


# ---------------------------------------------------------------- テーマの清浄化
def clean_theme(prs):
    part = prs.slide_master.part.part_related_by(RT.THEME)
    root = etree.fromstring(part.blob)
    ns = {"a": A_NS}
    # 書体
    for font_tag in ("a:majorFont", "a:minorFont"):
        f = root.find(".//" + font_tag, ns)
        for sub in ("a:latin", "a:ea", "a:cs"):
            el = f.find(sub, ns)
            if el is not None:
                el.set("typeface", S.FONT_JA)
    # 配色
    clr = root.find(".//a:clrScheme", ns)
    clr.set("name", "NoWay Standard")
    mapping = {"dk1": S.BLACK, "lt1": S.WHITE, "dk2": S.NAVY, "lt2": S.SUBBG, "accent1": S.ACCENT,
               "accent2": S.NAVY, "accent3": S.BODY, "accent4": "7F7F7F", "accent5": "A6A6A6",
               "accent6": S.RULE, "hlink": S.ACCENT, "folHlink": "7030A0"}
    for k, v in mapping.items():
        el = clr.find("a:" + k, ns)
        if el is None:
            continue
        for ch in list(el):
            el.remove(ch)
        c = etree.SubElement(el, qn("a:srgbClr")); c.set("val", v)
    fmt = root.find(".//a:fmtScheme", ns)
    fmt.set("name", "NoWay Flat")

    def solid_list(tag):
        lst = fmt.find(tag, ns)
        for ch in list(lst):
            lst.remove(ch)
        for _ in range(3):
            sf = etree.SubElement(lst, qn("a:solidFill"))
            c = etree.SubElement(sf, qn("a:schemeClr")); c.set("val", "phClr")
    solid_list("a:fillStyleLst")
    solid_list("a:bgFillStyleLst")
    eff = fmt.find("a:effectStyleLst", ns)
    for ch in list(eff):
        eff.remove(ch)
    for _ in range(3):
        es = etree.SubElement(eff, qn("a:effectStyle"))
        etree.SubElement(es, qn("a:effectLst"))
    ln_lst = fmt.find("a:lnStyleLst", ns)
    for ln in ln_lst:
        for g in ln.findall("a:gradFill", ns):
            ln.remove(g)
    part._blob = etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)


# ---------------------------------------------------------------- 本体
class PptxBuilder:
    def __init__(self, deck: Deck):
        self.deck = deck
        self.issues: List[Issue] = []
        self.slide_map = []   # [{slide, kind, title, line}]
        self.prs = Presentation()
        self.prs.slide_width = Emu(S.SLIDE_W)
        self.prs.slide_height = Emu(S.SLIDE_H)
        clean_theme(self.prs)
        self.blank = self.prs.slide_layouts[6]
        self.content_w = S.SLIDE_W - 2 * S.MARGIN_X

    # -- 共通
    def _new_slide(self, kind, title, line):
        s = self.prs.slides.add_slide(self.blank)
        self.slide_map.append(dict(slide=len(self.prs.slides), kind=kind, title=title, line=line))
        return s

    def _footer(self, slide, source=""):
        n = len(self.prs.slides)
        w = int(1.0 * S.EMU_PER_IN)
        tb = add_text(slide, S.SLIDE_W - S.MARGIN_X - w, S.FOOT_TOP, w, S.FOOT_H,
                      [dict(text="", size=S.SIZE_FOOT, color=S.BODY, align="right")], anchor="b", name="頁番号")
        # 頁番号はフィールド(slidenum)で挿入
        p = tb.text_frame.paragraphs[0]._p
        for r in p.findall(qn("a:r")):
            p.remove(r)
        fld = etree.SubElement(p, qn("a:fld"))
        fld.set("id", "{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}")
        fld.set("type", "slidenum")
        rPr = etree.SubElement(fld, qn("a:rPr")); rPr.set("lang", "ja-JP"); rPr.set("sz", str(S.SIZE_FOOT * 100))
        _rgb(rPr, "a:solidFill", S.BODY)
        for tag in ("a:latin", "a:ea", "a:cs"):
            e = etree.SubElement(rPr, qn(tag)); e.set("typeface", S.FONT_JA)
        t = etree.SubElement(fld, qn("a:t")); t.text = str(n)
        end = p.find(qn("a:endParaRPr"))
        if end is not None:
            p.remove(end); p.append(end)
        if source:
            sw = S.SLIDE_W - 2 * S.MARGIN_X - w - S.GAP
            lines = count_lines(source, S.SIZE_FOOT, sw)
            h = max(S.FOOT_H, lines_height(lines, S.SIZE_FOOT) + int(0.06 * S.EMU_PER_IN))
            add_text(slide, S.MARGIN_X, S.FOOT_TOP + S.FOOT_H - h, sw, h,
                     [dict(text=source, size=S.SIZE_FOOT, color=S.BODY)], anchor="b", name="出典")

    def _title(self, slide, title, line):
        size = S.SIZE_TITLE
        while count_lines(title, size, self.content_w - int(0.1 * S.EMU_PER_IN)) > 1 and size > 26:
            size -= 2
        if count_lines(title, size, self.content_w) > 1:
            self.issues.append(Issue("warning", line, f"タイトル「{title}」が1行に収まらない可能性があります(短文化を推奨)"))
        add_text(slide, S.MARGIN_X, S.TITLE_TOP, self.content_w, S.TITLE_H,
                 [dict(text=title, size=size, color=S.NAVY, bold=True)], anchor="b", name="タイトル")
        add_line(slide, S.MARGIN_X, S.RULE_Y, S.SLIDE_W - S.MARGIN_X, S.RULE_Y, S.NAVY, 1.0, name="タイトル下線")

    # -- 表紙・目次・章扉
    def cover(self):
        m = self.deck.meta
        s = self._new_slide("cover", m.get("title", ""), 1)
        w = self.content_w
        add_text(s, S.MARGIN_X, int(1.9 * S.EMU_PER_IN), w, int(1.5 * S.EMU_PER_IN),
                 [dict(text=m.get("title", ""), size=S.SIZE_COVER_TITLE, color=S.NAVY, bold=True)], anchor="b", name="表紙タイトル")
        add_line(s, S.MARGIN_X, int(3.55 * S.EMU_PER_IN), S.SLIDE_W - S.MARGIN_X, int(3.55 * S.EMU_PER_IN), S.NAVY, 1.5, name="表紙線")
        if m.get("subtitle"):
            add_text(s, S.MARGIN_X, int(3.75 * S.EMU_PER_IN), w, int(0.6 * S.EMU_PER_IN),
                     [dict(text=m["subtitle"], size=S.SIZE_COVER_SUB, color=S.BODY)], name="表紙副題")
        info = "  ".join(x for x in (m.get("course", ""), m.get("date", ""), m.get("author", "")) if x)
        if info:
            add_text(s, S.MARGIN_X, int(5.6 * S.EMU_PER_IN), w, int(0.45 * S.EMU_PER_IN),
                     [dict(text=info, size=16, color=S.BODY)], name="表紙情報")

    def agenda(self):
        s = self._new_slide("agenda", "本日の内容", 1)
        self._title(s, "本日の内容", 1)
        paras = []
        for i, ch in enumerate(self.deck.chapters, 1):
            paras.append(dict(text=f"第{i}章  {ch.title}", size=S.SIZE_BODY_MAX, color=S.BODY, space_before=10 if i > 1 else 0))
            for sl in ch.slides:
                paras.append(dict(text=sl.title, size=S.SIZE_BODY_MIN, color=S.BODY, bullet=True, level=1, space_before=2))
        total = sum(count_lines(p["text"], p["size"], self.content_w) for p in paras)
        h_needed = sum(lines_height(1, p["size"]) for p in paras) + 12 * len(self.deck.chapters) * S.EMU_PER_PT
        top = S.KEY_TOP
        avail = S.BODY_BOTTOM - top
        if h_needed > avail:
            # 章名だけに絞る
            paras = [p for p in paras if not p.get("bullet")]
            self.issues.append(Issue("info", 1, "目次はスライド数が多いため章名のみ表示しました"))
        add_text(s, S.MARGIN_X, top, self.content_w, avail, paras, name="目次")
        self._footer(s)

    def chapter(self, idx, ch):
        s = self._new_slide("chapter", ch.title, ch.line)
        add_text(s, S.MARGIN_X, int(2.35 * S.EMU_PER_IN), self.content_w, int(0.5 * S.EMU_PER_IN),
                 [dict(text=f"第{idx}章", size=20, color=S.ACCENT, bold=True)], anchor="b", name="章番号")
        add_text(s, S.MARGIN_X, int(2.9 * S.EMU_PER_IN), self.content_w, int(1.1 * S.EMU_PER_IN),
                 [dict(text=ch.title, size=S.SIZE_CHAPTER, color=S.NAVY, bold=True)], name="章タイトル")
        add_line(s, S.MARGIN_X, int(4.1 * S.EMU_PER_IN), S.SLIDE_W - S.MARGIN_X, int(4.1 * S.EMU_PER_IN), S.NAVY, 1.5, name="章線")
        self._footer(s)

    # -- 本文ブロックの高さ見積り
    def _block_height(self, b, sz):
        w = self.content_w
        if isinstance(b, Bullets):
            lines = sum(count_lines(t, sz["body"], w - int(sz["body"] * 1.1 * (lvl + 1) * S.EMU_PER_PT)) for lvl, t in b.items)
            return lines_height(lines, sz["body"], len(b.items), 6) + int(0.08 * S.EMU_PER_IN)
        if isinstance(b, Paragraph):
            return lines_height(count_lines(b.text, sz["body"], w), sz["body"]) + int(0.08 * S.EMU_PER_IN)
        if isinstance(b, Exercise):
            # 描画と同じ段落列で見積もる
            paras = self._exercise_paras(b, sz["body"], sz["code"])
            inner = w - int(0.3 * S.EMU_PER_IN)
            total = 0
            for p in paras:
                txt = "".join(r["text"] for r in p.get("runs", [])) or p.get("text", "")
                ind = int(p["size"] * 1.1 * S.EMU_PER_PT) if p.get("bullet") else 0
                total += lines_height(count_lines(txt, p["size"], inner - ind), p["size"]) + int(p.get("space_before", 0) * S.EMU_PER_PT)
            return total + int(0.2 * S.EMU_PER_IN)
        if isinstance(b, Answer):
            return 0
        if isinstance(b, Code):
            n = len(b.text.split("\n"))
            return lines_height(n, sz["code"]) + int(0.25 * S.EMU_PER_IN)
        if isinstance(b, Table):
            return sum(self._table_row_heights(b, sz["table"]))
        if isinstance(b, Diagram):
            if b.type == "flow":
                return len(b.rows) * int(1.45 * S.EMU_PER_IN) + (len(b.rows) - 1) * int(0.2 * S.EMU_PER_IN)
            return len(b.rows) * int(0.62 * S.EMU_PER_IN) + (len(b.rows) - 1) * S.GAP
        return 0

    @staticmethod
    def _exercise_paras(b, size, code_size):
        """練習問題を段落列にする。1段落目に問番号、箇条書き・コードはそれぞれの書式で別段落にする。"""
        paras = []
        title_run = dict(text=b.title + "  ", bold=True, color=S.NAVY)
        first = True
        for bb in b.blocks or [Paragraph("")]:
            if isinstance(bb, Paragraph):
                runs = ([title_run] if first else []) + [dict(text=bb.text, color=S.BODY)]
                paras.append(dict(runs=runs, size=size, space_before=0 if first else 4))
                first = False
            elif isinstance(bb, Bullets):
                if first:
                    paras.append(dict(runs=[title_run], size=size)); first = False
                for lvl, t in bb.items:
                    paras.append(dict(text=t, size=size, color=S.BODY, bullet=True, level=lvl, ordered=bb.ordered, space_before=2))
            elif isinstance(bb, Code):
                if first:
                    paras.append(dict(runs=[title_run], size=size)); first = False
                for line in bb.text.split("\n"):
                    paras.append(dict(text=line or " ", size=code_size, color=S.BLACK, font=S.FONT_CODE))
        return paras

    @staticmethod
    def _plain(b):
        if isinstance(b, Paragraph):
            return b.text
        if isinstance(b, Bullets):
            return " ".join(t for _, t in b.items)
        if isinstance(b, Code):
            return b.text
        return ""

    def _table_col_widths(self, t: Table):
        ems = []
        for c in range(len(t.header)):
            col = [t.header[c]] + [r[c] for r in t.rows]
            ems.append(max(4.0, min(max(text_em(x) for x in col), 30.0)))
        tot = sum(ems)
        widths = [int(self.content_w * e / tot) for e in ems]
        widths[-1] = self.content_w - sum(widths[:-1])
        return widths

    def _table_row_heights(self, t: Table, size):
        widths = self._table_col_widths(t)
        pad = int(0.16 * S.EMU_PER_IN)
        heights = []
        for row in [t.header] + t.rows:
            n = max(count_lines(x or " ", size, w - int(0.2 * S.EMU_PER_IN)) for x, w in zip(row, widths))
            heights.append(max(int(0.42 * S.EMU_PER_IN), lines_height(n, size) + pad))
        return heights

    # -- 本文ブロックの描画
    def _draw_bullets(self, s, b, x, y, w, h, size):
        paras = [dict(text=t, size=size, color=S.BODY, bullet=True, level=lvl, ordered=b.ordered,
                      space_before=6 if i else 0) for i, (lvl, t) in enumerate(b.items)]
        add_text(s, x, y, w, h, paras, name="本文")

    def _draw_table(self, s, t: Table, x, y, size):
        widths = self._table_col_widths(t)
        heights = self._table_row_heights(t, size)
        gf = s.shapes.add_table(len(t.rows) + 1, len(t.header), Emu(x), Emu(y), Emu(sum(widths)), Emu(sum(heights)))
        gf.name = "表"
        tbl = gf.table
        tblPr = tbl._tbl.tblPr
        tblPr.set("firstRow", "1"); tblPr.set("bandRow", "0")
        sid = tblPr.find(qn("a:tableStyleId"))
        if sid is None:
            sid = etree.SubElement(tblPr, qn("a:tableStyleId"))
        sid.text = NO_STYLE_TABLE
        for i, wd in enumerate(widths):
            tbl.columns[i].width = Emu(wd)
        for r, hh in enumerate(heights):
            tbl.rows[r].height = Emu(hh)
        import re
        numeric = re.compile(r"^[\s+\-−]?[\d,]+(\.\d+)?\s*(%|円|件|人|時間|分|pt)?$")
        for r, row in enumerate([t.header] + t.rows):
            for c, val in enumerate(row):
                cell = tbl.cell(r, c)
                cell.text = ""
                p = cell.text_frame.paragraphs[0]
                align = t.align[c]
                if align == "auto":
                    align = "right" if (r > 0 and numeric.match(val or "")) else "left"
                if r == 0:
                    align = "left" if t.align[c] in ("auto", "left") else t.align[c]
                p._p.get_or_add_pPr().set("algn", {"left": "l", "right": "r", "center": "ctr"}[align])
                set_para_spacing(p, size)
                run = p.add_run(); run.text = val
                set_run_font(run, size, S.WHITE if r == 0 else S.BLACK, bold=(r == 0))
                tcPr = cell._tc.get_or_add_tcPr()
                for ch in list(tcPr):
                    tcPr.remove(ch)
                tcPr.set("marL", str(int(0.1 * S.EMU_PER_IN))); tcPr.set("marR", str(int(0.1 * S.EMU_PER_IN)))
                tcPr.set("marT", str(int(0.05 * S.EMU_PER_IN))); tcPr.set("marB", str(int(0.05 * S.EMU_PER_IN)))
                tcPr.set("anchor", "ctr")
                for side in ("a:lnL", "a:lnR", "a:lnT", "a:lnB"):
                    ln = etree.SubElement(tcPr, qn(side)); ln.set("w", "9525"); ln.set("cmpd", "sng")
                    _rgb(ln, "a:solidFill", S.RULE)
                _rgb(tcPr, "a:solidFill", S.NAVY if r == 0 else S.WHITE)
        return sum(heights)

    def _draw_code(self, s, b: Code, x, y, w, h, size):
        lines = b.text.split("\n")
        tb = add_text(s, x, y, w, h, [dict(text=l if l else " ", size=size, color=S.BLACK, font=S.FONT_CODE) for l in lines],
                      insets=(0.15, 0.1, 0.15, 0.1), name="コード")
        tb.fill.solid(); tb.fill.fore_color.rgb = _RGB(S.SUBBG)
        tb.line.color.rgb = _RGB(S.RULE); tb.line.width = Pt(0.75)
        strip_style(tb)
        maxem = max(len(l) * 0.6 for l in lines) if lines else 0
        if maxem * size * S.EMU_PER_PT > w - int(0.3 * S.EMU_PER_IN):
            return False
        return True

    def _draw_flow(self, s, d: Diagram, x, y, w, size):
        row_h = int(1.45 * S.EMU_PER_IN)
        node_h = int(0.95 * S.EMU_PER_IN)
        label_h = int(0.4 * S.EMU_PER_IN)
        for ri, row in enumerate(d.rows):
            n = len(row)
            labs = [lab for _, lab in row if lab]
            # ラベル幅(コード書体は約0.6em)+左右の余白
            arrow_w = max(int(1.35 * S.EMU_PER_IN), max((int(len(l) * 0.6 * S.SIZE_DIAGRAM_LABEL * S.EMU_PER_PT) + int(0.3 * S.EMU_PER_IN)) for l in labs)) if labs else int(0.6 * S.EMU_PER_IN)
            node_w = int((w - arrow_w * (n - 1)) / n)
            node_w = min(node_w, int(3.2 * S.EMU_PER_IN))
            total = node_w * n + arrow_w * (n - 1)
            x0 = x + (w - total) // 2 if False else x   # 左揃え(規約: 左揃え基本)
            ny = y + ri * (row_h + int(0.2 * S.EMU_PER_IN)) + int(0.25 * S.EMU_PER_IN)
            shapes = []
            inner = node_w - int(0.16 * S.EMU_PER_IN)

            def fit(name):
                # 語の途中で折り返さないよう、まず14pt(図の下限)まで縮めて1行に収める。無理なら元のサイズで2行まで許す
                fs = size
                while count_lines(name, fs, inner, 1.0) > 1 and fs > S.SIZE_DIAGRAM_LABEL:
                    fs -= 2
                if count_lines(name, fs, inner, 1.0) > 1:
                    fs = size
                while count_lines(name, fs, inner) > 2 and fs > S.SIZE_DIAGRAM_LABEL:
                    fs -= 2
                return fs
            fs = min(fit(name) for name, _ in row)   # 同じ行のノードは同じ文字サイズにそろえる
            for i, (name, lab) in enumerate(row):
                nx = x0 + i * (node_w + arrow_w)
                shp = add_rect(s, nx, ny, node_w, node_h, fill=S.SUBBG, line=S.NAVY, line_pt=1.0, name=f"図ノード{ri+1}-{i+1}")
                if count_lines(name, fs, inner) > 2:
                    self.issues.append(Issue("warning", 0, f"図のノード「{name}」が長く、収まらない可能性があります"))
                rect_text(shp, [dict(text=name, size=fs, color=S.BLACK)])
                shapes.append(shp)
            for i, (name, lab) in enumerate(row[:-1]):
                a, b = shapes[i], shapes[i + 1]
                cy = ny + node_h // 2
                c = add_line(s, a.left + a.width, cy, b.left, cy, S.BODY, 1.5, arrow=True, name=f"図矢印{ri+1}-{i+1}")
                c.begin_connect(a, 3); c.end_connect(b, 1)
                if lab:
                    add_text(s, a.left + a.width, cy - label_h - int(0.03 * S.EMU_PER_IN), arrow_w, label_h,
                             [dict(text=lab, size=S.SIZE_DIAGRAM_LABEL, color=S.ACCENT, align="center", font=S.FONT_CODE)],
                             anchor="b", insets=(0.02, 0.0, 0.02, 0.0), name=f"図ラベル{ri+1}-{i+1}")

    def _draw_stack(self, s, d: Diagram, x, y, w, size):
        h = int(0.62 * S.EMU_PER_IN)
        name_w = int(w * 0.3)
        for i, (name, desc) in enumerate(d.rows):
            yy = y + i * (h + S.GAP)
            a = add_rect(s, x, yy, name_w, h, fill=S.NAVY, line=S.NAVY, name=f"層名{i+1}")
            rect_text(a, [dict(text=name, size=size, color=S.WHITE, bold=True, align="left")], anchor="ctr")
            b = add_rect(s, x + name_w, yy, w - name_w, h, fill=None, line=S.RULE, name=f"層説明{i+1}")
            rect_text(b, [dict(text=desc, size=S.SIZE_DIAGRAM_LABEL + 2, color=S.BODY, align="left")], anchor="ctr")

    def content(self, sl: Slide):
        s = self._new_slide("content", sl.title, sl.line)
        self._title(s, sl.title, sl.line)
        y = S.KEY_TOP
        if sl.key_message:
            ks = S.SIZE_KEY
            while count_lines(sl.key_message, ks, self.content_w) > 1 and ks > 22:
                ks -= 2
            n = count_lines(sl.key_message, ks, self.content_w)
            kh = max(S.KEY_H, lines_height(n, ks) + int(0.12 * S.EMU_PER_IN))
            add_text(s, S.MARGIN_X, y, self.content_w, kh,
                     [dict(text=sl.key_message, size=ks, color=S.ACCENT, bold=True)], anchor="ctr", name="キーメッセージ")
            y += kh + S.GAP
        y += S.GAP
        blocks = [b for b in sl.blocks if not isinstance(b, Answer)]
        avail = S.BODY_BOTTOM - y
        if sl.source:
            avail -= int(0.25 * S.EMU_PER_IN)
        chosen = None
        for body, table, code in ((22, 16, 16), (20, 16, 16), (20, 14, 14), (18, 14, 14)):
            sz = dict(body=body, table=table, code=code)
            need = sum(self._block_height(b, sz) for b in blocks) + S.GAP * 2 * max(len(blocks) - 1, 0)
            if need <= avail:
                chosen = sz
                break
        if chosen is None:
            chosen = dict(body=18, table=14, code=14)
            self.issues.append(Issue("warning", sl.line, f"スライド「{sl.title}」の本文が領域に収まらない見込みです(18pt未満には縮小しません。分割を推奨)"))
        x, w = S.MARGIN_X, self.content_w
        for b in blocks:
            h = self._block_height(b, chosen)
            if isinstance(b, Bullets):
                self._draw_bullets(s, b, x, y, w, h, chosen["body"])
            elif isinstance(b, Paragraph):
                add_text(s, x, y, w, h, [dict(text=b.text, size=chosen["body"], color=S.BODY)], name="本文")
            elif isinstance(b, Exercise):
                add_text(s, x, y, w, h, self._exercise_paras(b, chosen["body"], chosen["code"]),
                         insets=(0.15, 0.08, 0.15, 0.08), name="練習問題")
                add_line(s, x, y, x, y + h, S.NAVY, 2.0, name="練習問題の縦線")
            elif isinstance(b, Code):
                if not self._draw_code(s, b, x, y, w, h, chosen["code"]):
                    self.issues.append(Issue("warning", sl.line, "コードの行が長く、枠からはみ出す可能性があります"))
            elif isinstance(b, Table):
                h = self._draw_table(s, b, x, y, chosen["table"])
            elif isinstance(b, Diagram):
                if b.type == "flow":
                    self._draw_flow(s, b, x, y, w, S.SIZE_DIAGRAM)
                else:
                    self._draw_stack(s, b, x, y, w, S.SIZE_DIAGRAM)
            y += h + S.GAP * 2
        self._footer(s, sl.source)
        # 講師ノート(解答も講師ノートへ)
        notes = sl.notes
        answers = [b for b in sl.blocks if isinstance(b, Answer)]
        if answers:
            notes += ("\n\n" if notes else "") + "\n".join(
                f"[解答 {a.title}] " + " / ".join(self._plain(bb) for bb in a.blocks) for a in answers)
        if notes:
            s.notes_slide.notes_text_frame.text = notes

    def build(self, path):
        self.cover()
        self.agenda()
        for i, ch in enumerate(self.deck.chapters, 1):
            self.chapter(i, ch)
            for sl in ch.slides:
                self.content(sl)
        self.prs.save(path)
        return self.issues, self.slide_map


def build_pptx(deck: Deck, path):
    return PptxBuilder(deck).build(path)
