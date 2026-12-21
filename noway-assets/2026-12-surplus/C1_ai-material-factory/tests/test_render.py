"""LibreOffice を使う描画検査のテスト(LibreOffice が無ければ skip と表示される)。"""
import pytest
from docx import Document
from pptx import Presentation
from pptx.util import Inches, Pt

from mfactory import render_check as RC

pytestmark = pytest.mark.skipif(not RC.soffice_available(), reason="LibreOffice が無い")


def test_sample_pptx_render_clean(built, tmp_path):
    r = RC.run_render(built["pptx"], tmp_path, "pptx", title="t")
    assert r["pages"] == 12
    assert r["findings"] == [], r["findings"]
    assert len(r["pngs"]) == 12
    from PIL import Image
    im = Image.open(r["contact_sheet"])
    assert im.size[0] > 1000


def test_sample_docx_render_chapters_start_pages(built, sample_deck, tmp_path):
    titles = [f"第{i}章  {c.title}" for i, c in enumerate(sample_deck.chapters, 1)]
    r = RC.run_render(built["docx"], tmp_path, "docx", chapter_titles=titles)
    assert r["findings"] == [], r["findings"]
    assert len(r["chapter_pages"]) == 2
    assert r["chapter_pages"][titles[0]] < r["chapter_pages"][titles[1]]


def _deck(tmp_path, fn):
    prs = Presentation()
    prs.slide_width, prs.slide_height = 12192000, 6858000
    s = prs.slides.add_slide(prs.slide_layouts[6])
    fn(s)
    p = tmp_path / "d.pptx"
    prs.save(p)
    return p


def _tb(s, x, y, w, h, text, size=20):
    tb = s.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
    tf = tb.text_frame
    tf.word_wrap = True
    tf.text = text
    for p in tf.paragraphs:
        for r in p.runs:
            r.font.size = Pt(size)
    return tb


def test_detects_overflow(tmp_path):
    p = _deck(tmp_path, lambda s: _tb(s, 1, 1, 3, 0.6, "\n".join(f"あふれる行 {i}" for i in range(8))))
    r = RC.run_render(p, tmp_path, "pptx")
    assert any(f["kind"] == "はみ出し" for f in r["findings"]), r["findings"]


def test_detects_overlap(tmp_path):
    def f(s):
        _tb(s, 1, 1, 5, 0.8, "重なる文字列その一", 28)
        _tb(s, 1.2, 1.05, 5, 0.8, "重なる文字列その二", 28)
    r = RC.run_render(_deck(tmp_path, f), tmp_path, "pptx")
    assert any(x["kind"] == "重なり" for x in r["findings"]), r["findings"]


def test_detects_offpage_text(tmp_path):
    p = _deck(tmp_path, lambda s: _tb(s, 11.8, 3, 3, 0.6, "右端から外へ出る文字列です"))
    r = RC.run_render(p, tmp_path, "pptx")
    assert any(x["kind"] in ("頁外", "はみ出し") for x in r["findings"]), r["findings"]


def test_docx_chapter_without_page_break_detected(tmp_path):
    d = Document()
    d.add_paragraph("前置きの段落")
    h = d.add_heading("第1章  はじめに", 1)
    h.paragraph_format.page_break_before = False
    d.add_paragraph("本文")
    d.save(tmp_path / "x.docx")
    r = RC.run_render(tmp_path / "x.docx", tmp_path, "docx", chapter_titles=["第1章  はじめに"])
    assert any(x["kind"] == "改ページ" for x in r["findings"])


def test_fixed_violation_deck_renders(violations, tmp_path):
    from mfactory import ooxml_audit as OA
    out = tmp_path / "fixed.pptx"
    OA.audit_and_fix(violations, out)
    pdf = RC.to_pdf(out, tmp_path)
    import pymupdf
    with pymupdf.open(pdf) as d:
        assert d.page_count == 5


def test_hidden_slide_and_layout_text(tmp_path):
    """非表示スライドで頁がずれない / レイアウト上の文字を「あふれ」と誤検出しない(レビュー指摘の回帰)。"""
    import make_violations
    from pptx.enum.shapes import MSO_SHAPE
    prs = Presentation()
    prs.slide_width, prs.slide_height = 12192000, 6858000
    lay = prs.slide_layouts[6]
    sh = make_violations.layout_shape(lay, MSO_SHAPE.RECTANGLE, Inches(0.5), Inches(6.8), Inches(4), Inches(0.5))
    el = sh._element
    txb = make_violations.X('<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>社名フッター</a:t></a:r></a:p></p:txBody>')
    el.append(txb)
    for i, text in enumerate(["一枚目の本文", "非表示の本文", "三枚目の本文"]):
        s = prs.slides.add_slide(lay)
        _tb(s, 1 + i, 1 + i, 4, 0.8, text)
        if i == 1:
            s._element.set("show", "0")
    prs.save(tmp_path / "h.pptx")
    r = RC.run_render(tmp_path / "h.pptx", tmp_path, "pptx")
    assert r["pages"] == 2
    assert r["findings"] == [], r["findings"]


def test_exercise_with_bullets_and_code_fits(tmp_path):
    """練習問題内の箇条書き・コードも見積りと描画が一致し、はみ出さない(レビュー指摘の回帰)。"""
    from mfactory.md_parser import parse
    from mfactory.pptx_builder import build_pptx
    md = ("---\ntitle: t\n---\n# 章\n## 演習\n> 要点\n::: exercise 問1\n次のコードの出力を答えなさい。\n"
          "- 条件1: 変数を使う\n- 条件2: 関数は使わない\n```python\nx = 1\ny = 2\nprint(x + y)\n```\n:::\n")
    issues, _ = build_pptx(parse(md), tmp_path / "e.pptx")
    assert not [i for i in issues if i.level == "warning"]
    r = RC.run_render(tmp_path / "e.pptx", tmp_path, "pptx")
    assert r["findings"] == [], r["findings"]
    from pptx import Presentation as P
    fonts = {r.font.name for sh in P(tmp_path / "e.pptx").slides[3].shapes if sh.name == "練習問題"
             for p in sh.text_frame.paragraphs for r in p.runs}
    assert "Cascadia Code" in fonts
