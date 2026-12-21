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
    theme = [f for f in res["findings"] if f["source"] == "theme" and f["rule"] in ("FILL-GRAD", "EFFECT")]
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
    # 角丸で狭まっていた文字領域を保つため、内側余白に角の分(半径 x 0.29289)を加算する
    d = int(min(3, 1.4) * 914400 * 16667 / 100000 * 0.29289)
    assert int(bp1.get("lIns")) == 180000 + d and int(bp1.get("tIns")) == 72000 + d
    assert int(bp1.get("rIns")) == 91440 + d and int(bp1.get("bIns")) == 45720 + d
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


# ---- 別視点レビューで見つかった問題の回帰テスト
from pptx.util import Inches
from pptx.enum.shapes import MSO_SHAPE

P = OA.NS["p"]


def _one_slide(tmp_path, fn, layout=6):
    prs = Presentation()
    prs.slide_width, prs.slide_height = 12192000, 6858000
    s = prs.slides.add_slide(prs.slide_layouts[layout])
    fn(prs, s)
    p = tmp_path / "x.pptx"
    prs.save(p)
    return p


def test_bgref_color_replaces_phclr(tmp_path):
    """bgRef idx=1001 + 黒: テーマ側の phClr を bgRef の色で置き換えて判定する。"""
    def f(prs, s):
        cSld = s._element.find("{%s}cSld" % P)
        cSld.insert(0, make_violations.X('<p:bg><p:bgRef idx="1001"><a:srgbClr val="000000"/></p:bgRef></p:bg>'))
    p = _one_slide(tmp_path, f)
    res = OA.audit(p)
    assert any(x["rule"] == "BG" and "000000" in x["detail"] for x in res["findings"])
    out = OA.audit_and_fix(p, tmp_path / "f.pptx")
    assert not any(x["rule"] == "BG" for x in out["after"]["findings"])


def test_inherited_placeholder_roundrect(tmp_path):
    """レイアウトのプレースホルダーが角丸なら、継承したスライドのプレースホルダーも角丸として検出・修正する。"""
    def f(prs, s):
        lay = prs.slide_layouts[5]
        for ph in lay.placeholders:
            if "TITLE" in str(ph.placeholder_format.type):
                sp = ph._element.find("{%s}spPr" % P)
                make_violations.add_after_geom(sp, '<a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom>')
    prs = Presentation()
    prs.slide_width, prs.slide_height = 12192000, 6858000
    f(prs, None)
    s = prs.slides.add_slide(prs.slide_layouts[5])
    s.shapes.title.text = "題"
    prs.save(tmp_path / "x.pptx")
    res = OA.audit(tmp_path / "x.pptx")
    hit = [x for x in res["findings"] if x["rule"] == "GEOM-ROUND" and x["severity"] == "error"]
    assert hit and hit[0]["source"].startswith("継承")
    out = OA.audit_and_fix(tmp_path / "x.pptx", tmp_path / "f.pptx")
    assert not [x for x in out["after"]["findings"] if x["rule"] == "GEOM-ROUND" and x["severity"] == "error"]
    z0, z1 = zipfile.ZipFile(tmp_path / "x.pptx"), zipfile.ZipFile(tmp_path / "f.pptx")
    assert z0.read("ppt/slideLayouts/slideLayout6.xml") == z1.read("ppt/slideLayouts/slideLayout6.xml")


def test_inherited_3d_with_local_empty_effectlst(tmp_path):
    """effectRef 経由の3Dは、局所の空 effectLst があっても残るので検出・修正する。"""
    def f(prs, s):
        th = prs.slide_master.part.part_related_by(
            "http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme")
        sh = s.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(1), Inches(1), Inches(2), Inches(1))
        sh.name = "継承3D"
        sh.fill.solid()
        make_violations.add_after_geom(sh._element.find("{%s}spPr" % P), "<a:effectLst/>")
        sh._element.find(".//{%s}effectRef" % A).set("idx", "3")   # 既定テーマの effectStyleLst[2] は scene3d/sp3d を含む
    p = _one_slide(tmp_path, f)
    res = OA.audit(p)
    assert any(x["rule"] == "3D" and x["severity"] == "error" for x in res["findings"])
    assert not any(x["shape"] == "effectStyleLst[2]" for x in res["findings"])   # 参照済みなので「未参照」に出さない
    out = OA.audit_and_fix(p, tmp_path / "f.pptx")
    assert out["after"]["counts"]["error"] == 0, out["after"]["findings"]


def test_hidden_master_shapes_not_fixed(tmp_path):
    """レイアウトが showMasterSp=0 のとき、マスター上の図形は描画されないので修正しない。"""
    def f(prs, s):
        lay = prs.slide_layouts[6]
        lay._element.set("showMasterSp", "0")
        tree = prs.slide_master._element.find("{%s}cSld/{%s}spTree" % (P, P))
        tmp = make_violations.layout_shape(prs.slide_layouts[0], MSO_SHAPE.ROUNDED_RECTANGLE, 0, 0, 100, 100)
        el = tmp._element
        el.getparent().remove(el)
        tree.append(el)
        s.shapes.add_textbox(Inches(12), Inches(7), Inches(0.5), Inches(0.3)).text_frame.text = "1"
    p = _one_slide(tmp_path, f)
    out = OA.audit_and_fix(p, tmp_path / "f.pptx")
    assert out["before"]["counts"]["error"] == 0
    assert out["fixed_count"] == 0


def test_terminator_and_offslide_picture(tmp_path):
    def f(prs, s):
        t = s.shapes.add_shape(MSO_SHAPE.FLOWCHART_TERMINATOR, Inches(1), Inches(1), Inches(2), Inches(1))
        t.name = "端子"
        c = s.shapes.add_connector(1, Inches(12), Inches(1), Inches(14), Inches(1))
        c.name = "外へ出る線"
    p = _one_slide(tmp_path, f)
    res = OA.audit(p)
    assert any(x["rule"] == "GEOM-ROUND" and "端子" in x["shape"] for x in res["findings"])
    assert any(x["rule"] == "OFFSLIDE" and "外へ出る線" in x["shape"] for x in res["findings"])
