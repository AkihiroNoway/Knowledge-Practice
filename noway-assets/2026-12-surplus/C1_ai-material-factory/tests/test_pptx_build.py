import zipfile

from lxml import etree
from pptx import Presentation

from mfactory import ooxml_audit as OA
from mfactory import style as S

A = OA.NS["a"]


def test_size_and_count(built):
    prs = Presentation(built["pptx"])
    assert (prs.slide_width, prs.slide_height) == (S.SLIDE_W, S.SLIDE_H)
    assert len(prs.slides) == 12   # 表紙 + 目次 + 章扉2 + 本文8
    assert not [i for i in built["issues"] if i.level != "info"]


def test_generated_deck_is_clean(built):
    res = OA.audit(built["pptx"])
    assert res["counts"]["error"] == 0, res["findings"]
    assert res["counts"]["warning"] == 0, res["findings"]
    assert res["counts"]["info"] == 0   # テーマも清浄化しているため未使用定義もない


def test_no_style_and_explicit_fonts(built):
    z = zipfile.ZipFile(built["pptx"])
    for n in z.namelist():
        if n.startswith("ppt/slides/slide") and n.endswith(".xml"):
            root = etree.fromstring(z.read(n))
            assert root.find(".//{%s}style" % OA.NS["p"]) is None, n
            for r in root.iter("{%s}rPr" % A):
                if r.getparent().tag == "{%s}r" % A:
                    lat = r.find("{%s}latin" % A)
                    ea = r.find("{%s}ea" % A)
                    assert lat is not None and lat.get("typeface") in S.ALLOWED_FONTS, n
                    assert ea is not None and ea.get("typeface") in S.ALLOWED_FONTS, n
            for pg in root.iter("{%s}prstGeom" % A):
                assert pg.get("prst") in ("rect", "line", "straightConnector1"), pg.get("prst")


def test_text_size_hierarchy_and_colors(built):
    prs = Presentation(built["pptx"])
    s = prs.slides[3]   # 本文1枚目
    shapes = {sh.name: sh for sh in s.shapes}
    title = shapes["タイトル"].text_frame.paragraphs[0].runs[0].font
    assert 26 <= title.size.pt <= 32 and str(title.color.rgb) == S.NAVY
    key = shapes["キーメッセージ"].text_frame.paragraphs[0].runs[0].font
    assert 22 <= key.size.pt <= 28 and str(key.color.rgb) == S.ACCENT
    body = shapes["本文"].text_frame.paragraphs[0].runs[0].font
    assert 18 <= body.size.pt <= 22 and str(body.color.rgb) == S.BODY
    num = shapes["頁番号"]
    assert num.left + num.width <= S.SLIDE_W - S.MARGIN_X + 10 and num.top > S.SLIDE_H * 0.85
    fld = num._element.find(".//{%s}fld" % A)
    assert fld is not None and fld.get("type") == "slidenum"


def test_table_native_and_aligned(built):
    prs = Presentation(built["pptx"])
    tables = [sh for sl in prs.slides for sh in sl.shapes if sh.has_table]
    assert len(tables) == 1
    t = tables[0].table
    hdr = t.cell(0, 0)._tc.tcPr.find("{%s}solidFill/{%s}srgbClr" % (A, A))
    assert hdr.get("val") == S.NAVY
    ln = t.cell(1, 1)._tc.tcPr.find("{%s}lnB/{%s}solidFill/{%s}srgbClr" % (A, A, A))
    assert ln.get("val") == S.RULE


def test_notes_and_answers_in_notes(built):
    prs = Presentation(built["pptx"])
    notes = [sl.notes_slide.notes_text_frame.text for sl in prs.slides if sl.has_notes_slide]
    assert any("演習10分" in n and "[解答 問1]" in n for n in notes)


def test_diagram_connectors_attached(built):
    prs = Presentation(built["pptx"])
    s = prs.slides[4]   # Gitの3つの領域
    cx = [sh for sh in s.shapes if sh.shape_type is not None and sh.name.startswith("図矢印")]
    assert len(cx) == 3
    for c in cx:
        el = c._element
        assert el.find(".//{%s}stCxn" % A) is not None and el.find(".//{%s}endCxn" % A) is not None
        assert el.find(".//{%s}tailEnd" % A).get("type") == "triangle"


def test_overflow_warning_for_dense_slide(tmp_path):
    from mfactory.md_parser import parse
    from mfactory.pptx_builder import build_pptx
    body = "\n".join(f"- とても長い説明文がここに入ります。これは収まらないことを確かめるための文章です{i}" for i in range(14))
    d = parse(f"---\ntitle: t\n---\n# 章\n## 多すぎる\n> 要点\n{body}\n")
    issues, _ = build_pptx(d, tmp_path / "x.pptx")
    assert any("収まらない" in i.message for i in issues)
