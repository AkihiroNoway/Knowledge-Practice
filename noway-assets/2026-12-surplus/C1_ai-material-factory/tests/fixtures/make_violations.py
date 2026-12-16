"""わざと規約違反を仕込んだテスト用PPTXを生成する。

仕込む違反(実効 = スライドに描画されるもの):
  S1: 角丸(roundRect)+直接の影 / p:style経由の継承(テーマのグラデーション塗りと影)/ 直接のグラデーション(塗り・線)
      / 文字の光彩とグラデーション / 3D(scene3d, sp3d+bevelT)
  S2: グループ内部の round2SameRect(光彩)と snipRoundRect / round1Rect / round2DiagRect / wedgeRoundRectCallout
      / flowChartAlternateProcess / 表セルのグラデーション / スライド背景のグラデーション
  S3: レイアウト上の描画図形(ソフトエッジ)/ レイアウトのタイトルプレースホルダーから継承される影
  S4: グラフ系列のグラデーションと影
  S5: レイアウトから継承される背景グラデーション
仕込む「実効なし」(info になるべきもの):
  未使用レイアウト上の角丸+影 / テーマの未参照 effectStyle・fillStyle
"""
import copy
import sys

from lxml import etree
from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.enum.chart import XL_CHART_TYPE
from pptx.enum.shapes import MSO_SHAPE
from pptx.util import Emu, Inches, Pt

A = "http://schemas.openxmlformats.org/drawingml/2006/main"
P = "http://schemas.openxmlformats.org/presentationml/2006/main"


def a(tag):
    return "{%s}%s" % (A, tag)


def X(s):
    return etree.fromstring(f'<root xmlns:a="{A}" xmlns:p="{P}">{s}</root>')[0]


GRAD = ('<a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:srgbClr val="4F81BD"/></a:gs>'
        '<a:gs pos="100000"><a:srgbClr val="FFFFFF"/></a:gs></a:gsLst><a:lin ang="5400000" scaled="0"/></a:gradFill>')
SHADOW = ('<a:effectLst><a:outerShdw blurRad="50800" dist="38100" dir="2700000" algn="tl" rotWithShape="0">'
          '<a:prstClr val="black"><a:alpha val="40000"/></a:prstClr></a:outerShdw></a:effectLst>')


def spPr(shape):
    return shape._element.find("{%s}spPr" % P)


def strip_style(shape):
    st = shape._element.find("{%s}style" % P)
    if st is not None:
        shape._element.remove(st)


def set_geom(shape, prst):
    pg = spPr(shape).find(a("prstGeom"))
    pg.set("prst", prst)


def add_after_geom(sp, xml):
    el = X(xml)
    pg = sp.find(a("prstGeom"))
    order = ["xfrm", "custGeom", "prstGeom", "noFill", "solidFill", "gradFill", "blipFill", "pattFill", "grpFill",
             "ln", "effectLst", "effectDag", "scene3d", "sp3d", "extLst"]
    idx = order.index(etree.QName(el).localname)
    for i, ch in enumerate(sp):
        ln = etree.QName(ch).localname
        if ln in order and order.index(ln) > idx:
            sp.insert(i, el)
            return el
    sp.append(el)
    return el


def page_number(slide, n):
    tb = slide.shapes.add_textbox(Inches(12.2), Inches(7.0), Inches(0.8), Inches(0.35))
    tb.text_frame.text = str(n)
    tb.name = "頁番号"


_scratch = Presentation()
_scratch_slide = _scratch.slides.add_slide(_scratch.slide_layouts[6])


def layout_shape(layout, prst_shape, x, y, w, h):
    """レイアウトの図形は python-pptx から追加できないため、作業用スライドで作って複製する。"""
    sh = _scratch_slide.shapes.add_shape(prst_shape, x, y, w, h)
    el = copy.deepcopy(sh._element)
    tree = layout._element.find("{%s}cSld/{%s}spTree" % (P, P))
    ids = [int(c.get("id")) for c in tree.iter("{%s}cNvPr" % P)]
    el.find(".//{%s}cNvPr" % P).set("id", str(max(ids + [1]) + 100))
    tree.append(el)

    class _S:
        _element = el

        @property
        def name(self):
            return el.find(".//{%s}cNvPr" % P).get("name")

        @name.setter
        def name(self, v):
            el.find(".//{%s}cNvPr" % P).set("name", v)
    return _S()


def build(path):
    prs = Presentation()
    prs.slide_width = Emu(12192000)
    prs.slide_height = Emu(6858000)
    L = prs.slide_layouts

    # ---- 未使用レイアウト(Content with Caption)に角丸+影 -> info であるべき
    lay_unused = L[7]
    sp = layout_shape(lay_unused, MSO_SHAPE.ROUNDED_RECTANGLE, Inches(1), Inches(1), Inches(2), Inches(1))
    sp.name = "未使用レイアウトの角丸"
    strip_style(sp)
    add_after_geom(spPr(sp), SHADOW)

    # ---- S1
    s1 = prs.slides.add_slide(L[6])
    r1 = s1.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Inches(0.6), Inches(0.6), Inches(3), Inches(1.4))
    r1.name = "角丸+影"
    strip_style(r1)
    r1.fill.solid()
    r1.text_frame.text = "角丸の図形"
    bp = r1.text_frame._txBody.find(a("bodyPr"))
    bp.set("lIns", "180000"); bp.set("tIns", "72000")
    add_after_geom(spPr(r1), SHADOW)

    r2 = s1.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(4.2), Inches(0.6), Inches(3), Inches(1.4))
    r2.name = "テーマ継承(塗りidx3・効果idx2)"
    r2.text_frame.text = "p:style 継承"

    r3 = s1.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(7.8), Inches(0.6), Inches(3), Inches(1.4))
    r3.name = "直接グラデーション"
    strip_style(r3)
    add_after_geom(spPr(r3), GRAD)
    add_after_geom(spPr(r3), f'<a:ln w="19050">{GRAD}</a:ln>')
    add_after_geom(spPr(r3), "<a:effectLst/>")

    tb = s1.shapes.add_textbox(Inches(0.6), Inches(2.6), Inches(6), Inches(1))
    tb.name = "文字効果"
    tb.text_frame.text = "光る文字"
    rPr = tb.text_frame.paragraphs[0].runs[0]._r.get_or_add_rPr()
    rPr.append(X(GRAD))
    rPr.append(X('<a:effectLst><a:glow rad="63500"><a:srgbClr val="FFC000"/></a:glow></a:effectLst>'))

    r5 = s1.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(7.8), Inches(2.6), Inches(3), Inches(1.4))
    r5.name = "3D"
    strip_style(r5)
    add_after_geom(spPr(r5), "<a:effectLst/>")
    add_after_geom(spPr(r5), '<a:scene3d><a:camera prst="orthographicFront"/><a:lightRig rig="threePt" dir="t"/></a:scene3d>')
    add_after_geom(spPr(r5), '<a:sp3d><a:bevelT w="63500" h="25400"/></a:sp3d>')
    page_number(s1, 1)

    # ---- S2
    s2 = prs.slides.add_slide(L[6])
    grp = s2.shapes.add_group_shape()
    grp.name = "グループ"
    g1 = grp.shapes.add_shape(MSO_SHAPE.ROUND_2_SAME_RECTANGLE, Inches(0.6), Inches(0.6), Inches(2), Inches(1))
    g1.name = "グループ内round2SameRect"
    strip_style(g1)
    add_after_geom(spPr(g1), '<a:effectLst><a:glow rad="101600"><a:srgbClr val="0070C0"/></a:glow></a:effectLst>')
    g2 = grp.shapes.add_shape(MSO_SHAPE.SNIP_ROUND_RECTANGLE, Inches(3), Inches(0.6), Inches(2), Inches(1))
    g2.name = "グループ内snipRoundRect"
    strip_style(g2)
    add_after_geom(spPr(g2), "<a:effectLst/>")
    for i, prst in enumerate(["round1Rect", "round2DiagRect", "wedgeRoundRectCallout", "flowChartAlternateProcess"]):
        sh = s2.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(0.6 + i * 2.6), Inches(2.2), Inches(2.2), Inches(1))
        sh.name = prst
        strip_style(sh)
        set_geom(sh, prst)
        add_after_geom(spPr(sh), "<a:effectLst/>")
        sh.text_frame.text = prst
    gf = s2.shapes.add_table(2, 2, Inches(0.6), Inches(3.8), Inches(5), Inches(1))
    gf.name = "表"
    tcPr = gf.table.cell(0, 0)._tc.get_or_add_tcPr()
    tcPr.append(X(GRAD))
    cSld = s2._element.find("{%s}cSld" % P)
    cSld.insert(0, X(f"<p:bg><p:bgPr>{GRAD}<a:effectLst/></p:bgPr></p:bg>"))
    page_number(s2, 2)

    # ---- S3: レイアウト(Title Only)のタイトルに影、レイアウト上の装飾図形にソフトエッジ
    lay3 = L[5]
    for ph in lay3.placeholders:
        if ph.placeholder_format.type is not None and "TITLE" in str(ph.placeholder_format.type):
            add_after_geom(spPr(ph), SHADOW)
    deco = layout_shape(lay3, MSO_SHAPE.RECTANGLE, Inches(0), Inches(6.9), Inches(13.33), Inches(0.2))
    deco.name = "レイアウト帯(ソフトエッジ)"
    strip_style(deco)
    add_after_geom(spPr(deco), '<a:effectLst><a:softEdge rad="31750"/></a:effectLst>')
    s3 = prs.slides.add_slide(lay3)
    s3.shapes.title.text = "継承された影を持つタイトル"
    page_number(s3, 3)

    # ---- S4: グラフ
    s4 = prs.slides.add_slide(L[6])
    cd = CategoryChartData()
    cd.categories = ["A", "B", "C"]
    cd.add_series("系列1", (3, 5, 2))
    ch = s4.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED, Inches(1), Inches(1), Inches(6), Inches(4), cd)
    ch.name = "グラフ"
    ser = ch.chart._chartSpace.find(".//{http://schemas.openxmlformats.org/drawingml/2006/chart}ser")
    C = "http://schemas.openxmlformats.org/drawingml/2006/chart"
    sp = etree.fromstring(f'<c:spPr xmlns:c="{C}" xmlns:a="{A}">{GRAD}{SHADOW}</c:spPr>')
    # c:ser の子順序: idx, order, tx, spPr, ...
    tx = ser.find("{%s}tx" % C)
    tx.addnext(sp)
    page_number(s4, 4)

    # ---- S5: レイアウト(Title and Content)の背景がグラデーション -> スライドに継承
    lay5 = L[1]
    lcSld = lay5._element.find("{%s}cSld" % P)
    lcSld.insert(0, X(f"<p:bg><p:bgPr>{GRAD}<a:effectLst/></p:bgPr></p:bg>"))
    s5 = prs.slides.add_slide(lay5)
    s5.shapes.title.text = "背景を継承"
    page_number(s5, 5)

    prs.save(path)


# 期待値(テストで使用)
EXPECTED_EFFECTIVE = {
    # (slide, rule, 図形名の一部)
    (1, "GEOM-ROUND", "角丸+影"), (1, "EFFECT", "角丸+影"),
    (1, "FILL-GRAD", "テーマ継承"), (1, "EFFECT", "テーマ継承"),
    (1, "FILL-GRAD", "直接グラデーション"),
    (1, "FILL-GRAD", "文字効果"), (1, "EFFECT", "文字効果"),
    (1, "3D", "3D"),
    (2, "GEOM-ROUND", "グループ内round2SameRect"), (2, "EFFECT", "グループ内round2SameRect"),
    (2, "GEOM-ROUND", "グループ内snipRoundRect"),
    (2, "GEOM-ROUND", "round1Rect"), (2, "GEOM-ROUND", "round2DiagRect"),
    (2, "GEOM-ROUND", "wedgeRoundRectCallout"), (2, "GEOM-ROUND", "flowChartAlternateProcess"),
    (2, "FILL-GRAD", "表"), (2, "FILL-GRAD", "背景"),
    (3, "EFFECT", "レイアウト帯"), (3, "EFFECT", "Title"),
    (4, "FILL-GRAD", "グラフ"), (4, "EFFECT", "グラフ"),
    (5, "FILL-GRAD", "背景"),
}

if __name__ == "__main__":
    build(sys.argv[1] if len(sys.argv) > 1 else "violations.pptx")
