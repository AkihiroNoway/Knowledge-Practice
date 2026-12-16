import zipfile

from lxml import etree
from pptx import Presentation

import make_violations
from mfactory import ooxml_audit as OA

A = OA.NS["a"]


def _key_set(findings, severity):
    return {(f["slide"], f["rule"], f["shape"]) for f in findings if f["severity"] == severity}


def test_all_planted_violations_detected(violations):
    res = OA.audit(violations)
    errs = [f for f in res["findings"] if f["severity"] == "error"]
    for slide, rule, frag in make_violations.EXPECTED_EFFECTIVE:
        assert any(f["slide"] == slide and f["rule"] == rule and frag in f["shape"] for f in errs), (slide, rule, frag)
    assert res["counts"]["error"] == len(make_violations.EXPECTED_EFFECTIVE) + 2  # 3Dは scene3d と sp3d の2件、角丸+影 等は個別


def test_inheritance_sources_reported(violations):
    res = OA.audit(violations)
    by = {(f["rule"], f["shape"].split("(")[0]): f for f in res["findings"] if f["severity"] == "error"}
    assert "fillRef idx=3" in by[("FILL-GRAD", "テーマ継承")]["source"]
    assert "effectRef idx=2" in by[("EFFECT", "テーマ継承")]["source"]
    title = [f for f in res["findings"] if f["slide"] == 3 and f["rule"] == "EFFECT" and "Title" in f["shape"]][0]
    assert title["source"].startswith("継承: ppt/slideLayouts/")
    bg5 = [f for f in res["findings"] if f["slide"] == 5 and f["shape"] == "背景"][0]
    assert "継承" in bg5["source"]


def test_unused_definitions_are_info_only(violations):
    res = OA.audit(violations)
    unused = [f for f in res["findings"] if "未使用レイアウト" in f["shape"]]
    assert unused and all(f["severity"] == "info" and not f["effective"] for f in unused)
    theme = [f for f in res["findings"] if f["source"] == "theme"]
    assert theme and all(f["severity"] == "info" for f in theme)
    # 参照されているテーマ定義(fillStyleLst[2], effectStyleLst[1])は info に出ない
    shapes = {f["shape"] for f in theme}
    assert "fillStyleLst[2]" not in shapes and "effectStyleLst[1]" not in shapes
    assert "effectStyleLst[0]" in shapes


def test_fix_removes_all_effective_errors(violations, tmp_path):
    out = tmp_path / "fixed.pptx"
    res = OA.audit_and_fix(violations, out)
    assert res["after"]["counts"]["error"] == 0, [f for f in res["after"]["findings"] if f["severity"] == "error"]
    assert res["fixed_count"] >= 20
    Presentation(out)   # python-pptx で開ける
    again = OA.audit_and_fix(out, tmp_path / "fixed2.pptx")
    assert again["fixed_count"] == 0   # 冪等


def _shape(z, part, name):
    root = etree.fromstring(z.read(part))
    for c in root.iter("{%s}cNvPr" % OA.NS["p"]):
        if c.get("name") == name:
            return c.getparent().getparent()
    raise KeyError(name)


def test_fix_preserves_geometry_text_and_insets(violations, tmp_path):
    out = tmp_path / "fixed.pptx"
    OA.audit_and_fix(violations, out)
    z0, z1 = zipfile.ZipFile(violations), zipfile.ZipFile(out)
    b, a = _shape(z0, "ppt/slides/slide1.xml", "角丸+影"), _shape(z1, "ppt/slides/slide1.xml", "角丸+影")
    xf = lambda e: etree.tostring(e.find(".//{%s}xfrm" % A))
    assert xf(b) == xf(a)
    assert a.find(".//{%s}prstGeom" % A).get("prst") == "rect"
    bp0, bp1 = b.find(".//{%s}bodyPr" % A), a.find(".//{%s}bodyPr" % A)
    assert dict(bp0.attrib) == dict(bp1.attrib)
    assert OA.shape_text(a) == OA.shape_text(b) == "角丸の図形"
    # グループ内部の座標も不変
    g0 = _shape(z0, "ppt/slides/slide2.xml", "グループ内round2SameRect")
    g1 = _shape(z1, "ppt/slides/slide2.xml", "グループ内round2SameRect")
    assert xf(g0) == xf(g1)


def test_fix_does_not_touch_theme_or_unused_layout(violations, tmp_path):
    out = tmp_path / "fixed.pptx"
    OA.audit_and_fix(violations, out)
    z0, z1 = zipfile.ZipFile(violations), zipfile.ZipFile(out)
    assert z0.read("ppt/theme/theme1.xml") == z1.read("ppt/theme/theme1.xml")
    assert z0.read("ppt/slideLayouts/slideLayout8.xml") == z1.read("ppt/slideLayouts/slideLayout8.xml")
    assert z0.read("ppt/slideLayouts/slideLayout2.xml") == z1.read("ppt/slideLayouts/slideLayout2.xml")


def test_inherited_style_fix_is_explicit(violations, tmp_path):
    out = tmp_path / "fixed.pptx"
    OA.audit_and_fix(violations, out)
    z1 = zipfile.ZipFile(out)
    el = _shape(z1, "ppt/slides/slide1.xml", "テーマ継承(塗りidx3・効果idx2)")
    spPr = el.find("{%s}spPr" % OA.NS["p"])
    assert spPr.find("{%s}solidFill" % A) is not None
    assert spPr.find("{%s}effectLst" % A) is not None and len(spPr.find("{%s}effectLst" % A)) == 0
    assert el.find(".//{%s}effectRef" % A).get("idx") == "0"
    # 子要素の順序がスキーマ順(xfrm, prstGeom, 塗り, ln, effectLst)
    order = [etree.QName(c).localname for c in spPr]
    assert order.index("prstGeom") < order.index("solidFill") < order.index("effectLst")


def test_callout_fix_has_note(violations, tmp_path):
    res = OA.audit_and_fix(violations, tmp_path / "f.pptx")
    notes = [c for x in res["fixes"] for c in x["changes"] if "wedgeRoundRectCallout" in c]
    assert notes and "要確認" in notes[0]


def test_cli_exit_codes(violations, tmp_path):
    assert OA.main([str(violations), "--md", str(tmp_path / "a.md")]) == 1
    assert OA.main([str(violations), "--fix", str(tmp_path / "f.pptx"), "--json", str(tmp_path / "f.json")]) == 0
    assert (tmp_path / "f.json").exists()


def test_detects_python_pptx_default_shape(tmp_path):
    """python-pptx の既定の自動図形(p:style付き)はテーマ継承で影・グラデーションになることを検出する。"""
    from pptx.enum.shapes import MSO_SHAPE
    from pptx.util import Inches
    prs = Presentation()
    s = prs.slides.add_slide(prs.slide_layouts[6])
    s.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(1), Inches(1), Inches(1), Inches(1))
    prs.save(tmp_path / "d.pptx")
    res = OA.audit(tmp_path / "d.pptx")
    rules = {f["rule"] for f in res["findings"] if f["severity"] == "error"}
    assert {"FILL-GRAD", "EFFECT", "SIZE"} <= rules
