import zipfile

from docx import Document
from lxml import etree

from mfactory.docx_audit import audit_docx

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"


def test_generated_docx_clean(built):
    res = audit_docx(built["docx"])
    assert res["counts"]["error"] == 0, res["findings"]
    assert res["counts"]["warning"] == 0, res["findings"]
    st = res["stats"]
    assert st["headings1"] == 2 and st["code_paragraphs"] == 6 and st["exercises"] == 6
    assert st["empty_paragraphs"] == 0


def test_heading1_page_break_by_style(built):
    d = Document(built["docx"])
    assert d.styles["Heading 1"].paragraph_format.page_break_before is True
    xml = zipfile.ZipFile(built["docx"]).read("word/document.xml")
    root = etree.fromstring(xml)
    assert root.find(".//{%s}br[@{%s}type='page']" % (W, W)) is None   # 手動改ページを使わない


def test_fonts(built):
    d = Document(built["docx"])
    rf = d.styles["コード"].element.find(".//{%s}rFonts" % W)
    assert rf.get("{%s}ascii" % W) == "Cascadia Code"
    rf = d.styles["Normal"].element.find(".//{%s}rFonts" % W)
    assert rf.get("{%s}eastAsia" % W) == "Meiryo UI"
    assert d.styles["練習問題見出し"].paragraph_format.space_before.pt >= 12


def test_negative_control_default_docx(tmp_path):
    d = Document()
    d.add_heading("章", 1)
    d.add_paragraph("")
    d.add_paragraph("")
    d.add_paragraph("本文")
    d.save(tmp_path / "raw.docx")
    res = audit_docx(tmp_path / "raw.docx")
    rules = {f["rule"] for f in res["findings"]}
    assert {"FONT-THEME", "H1-PAGEBREAK", "EMPTY-PARA", "FONT"} <= rules


def test_instructor_notes_only_when_requested(sample_deck, tmp_path):
    from mfactory.docx_builder import build_docx
    build_docx(sample_deck, tmp_path / "s.docx")
    build_docx(sample_deck, tmp_path / "t.docx", with_notes=True)
    txt = lambda p: "".join(x.text for x in Document(p).paragraphs)
    assert "講師メモ" not in txt(tmp_path / "s.docx")
    assert "講師メモ" in txt(tmp_path / "t.docx")


def test_blank_lines_in_code_are_not_spacing(tmp_path):
    """コード中の空行は「空行での位置調整」と誤警告しない(レビュー指摘の回帰)。"""
    from mfactory.docx_builder import build_docx
    from mfactory.md_parser import parse
    d = parse("---\ntitle: t\n---\n# 章\n## s\n```python\na = 1\n\n\nb = 2\n```\n")
    build_docx(d, tmp_path / "c.docx")
    res = audit_docx(tmp_path / "c.docx")
    assert not [f for f in res["findings"] if f["rule"] == "EMPTY-PARA"]
