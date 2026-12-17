import re

from conftest import SAMPLES, ids, rewrite_part
from dqi.engine import inspect


def _r(path, ruleset):
    return inspect(path, ruleset, visual=False)


def test_bad_slides_detects_main_rules(ruleset):
    r = _r(SAMPLES / "SAMPLE_bad_slides.pptx", ruleset)
    msgs = {f.rule_id for f in ids(r)}
    for rid in ["PPT-FONT-001", "PPT-FONT-002", "PPT-FSIZE-001", "PPT-SHAPE-001", "PPT-EFFECT-001", "PPT-LAYOUT-001",
                "PPT-LAYOUT-003", "PPT-TEXT-001", "PPT-TABLE-001", "PPT-ANIM-001", "PPT-COLOR-001", "PPT-NUM-001"]:
        assert rid in msgs, rid
    shapes = [f for f in ids(r, "PPT-SHAPE-001")]
    assert any("roundRect" in f.evidence for f in shapes)
    assert any("wedgeRoundRectCallout" in f.evidence for f in shapes)
    eff = " ".join(f.evidence for f in ids(r, "PPT-EFFECT-001"))
    assert "outerShdw" in eff and "glow" in eff and "gradFill" in eff
    # テーマ参照による継承(effectRef / fillRef)を検出している
    assert any("effectRef" in f.evidence and "effectStyleLst" in f.evidence for f in ids(r, "PPT-EFFECT-001"))
    assert any("fillRef" in f.evidence for f in ids(r, "PPT-EFFECT-001"))
    # 検出箇所・根拠・修正案が揃っている
    for f in r.findings:
        assert f.location.label() and f.evidence and f.suggestion and f.message


def test_good_slides_has_no_errors(ruleset):
    r = _r(SAMPLES / "SAMPLE_good_slides.pptx", ruleset)
    assert r.summary()["by_severity"]["error"] == 0
    assert r.summary()["by_severity"]["warning"] == 0
    assert not r.errors


def _with_sz(tmp_path, sz):
    def fn(data):
        assert b'sz="800"' in data
        return re.sub(rb'sz="800"', b'sz="%d"' % sz, data)
    return rewrite_part(SAMPLES / "SAMPLE_bad_slides.pptx", tmp_path / f"sz{sz}.pptx", "ppt/slides/slide2.xml", fn)


def test_font_size_boundary(tmp_path, ruleset):
    def small(r):
        return [f for f in ids(r, "PPT-FSIZE-001") if f.location.slide == 2 and "下限" in f.message]
    assert small(_r(_with_sz(tmp_path, 1000), ruleset)) == []          # 10pt ちょうどは可
    assert small(_r(_with_sz(tmp_path, 999), ruleset))                  # 9.99pt は不可
    assert small(_r(_with_sz(tmp_path, 800), ruleset))


def _move_box(tmp_path, x):
    def fn(data):
        # スライド3 の「はみ出す図形」の x 座標を変更(幅 0.35*W=4267200)
        return re.sub(rb'<a:off x="9753600"', b'<a:off x="%d"' % x, data)
    return rewrite_part(SAMPLES / "SAMPLE_bad_slides.pptx", tmp_path / f"x{x}.pptx", "ppt/slides/slide3.xml", fn)


def test_off_slide_boundary(tmp_path, ruleset):
    w = 12192000 - 4267200
    assert not [f for f in ids(_r(_move_box(tmp_path, w), ruleset), "PPT-LAYOUT-001")]       # 右端ちょうど
    assert [f for f in ids(_r(_move_box(tmp_path, w + 1), ruleset), "PPT-LAYOUT-001")]        # 1 EMU 超過


def test_group_transform(tmp_path, ruleset):
    """グループの子座標がスライド内でも、グループ変換後に外へ出る場合を検出する。"""
    from pptx import Presentation
    from pptx.util import Emu
    prs = Presentation()
    prs.slide_width, prs.slide_height = Emu(12192000), Emu(6858000)
    s = prs.slides.add_slide(prs.slide_layouts[6])
    grp = s.shapes.add_group_shape()
    grp.shapes.add_textbox(Emu(100000), Emu(100000), Emu(1000000), Emu(500000)).text_frame.text = "子"
    p = tmp_path / "grp.pptx"
    prs.save(p)

    def fn(data):
        return re.sub(rb'<p:grpSpPr>.*?</p:grpSpPr>',
                      b'<p:grpSpPr><a:xfrm><a:off x="11500000" y="100000"/><a:ext cx="2000000" cy="1000000"/>'
                      b'<a:chOff x="100000" y="100000"/><a:chExt cx="1000000" cy="500000"/></a:xfrm></p:grpSpPr>', data, flags=re.S)
    q = rewrite_part(p, tmp_path / "grp2.pptx", "ppt/slides/slide1.xml", fn)
    r = _r(q, ruleset)
    off = ids(r, "PPT-LAYOUT-001")
    assert off and "右" in off[0].message


def test_unused_template_issue_downgraded(tmp_path, ruleset):
    """未使用レイアウト内の禁止図形は情報に下げる(誤検出抑制)。"""
    def fn(data):
        return data.replace(b'<p:spTree>', b'<p:spTree><p:sp><p:nvSpPr><p:cNvPr id="99" name="RR"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>'
                            b'<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="10" cy="10"/></a:xfrm><a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom></p:spPr></p:sp>', 1)
    q = rewrite_part(SAMPLES / "SAMPLE_good_slides.pptx", tmp_path / "lay.pptx", "ppt/slideLayouts/slideLayout2.xml", fn)
    r = _r(q, ruleset)
    f = ids(r, "PPT-SHAPE-001")
    assert f and f[0].severity == "info" and "未使用" in f[0].message
