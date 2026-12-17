import pytest

from conftest import SAMPLES, ids
from dqi import render
from dqi.engine import inspect

needs_lo = pytest.mark.skipif(render.find_soffice() is None, reason="LibreOffice がないため描画検査テストを省略")


@needs_lo
def test_visual_overflow_detected(tmp_path, ruleset):
    r = inspect(SAMPLES / "SAMPLE_bad_slides.pptx", ruleset, visual=True, render_dir=tmp_path)
    assert r.visual["status"] == "done" and r.visual["page_count"] == 4
    vis = ids(r, "PPT-VIS-001", method="visual")
    assert any(f.location.slide == 3 and "TextBox 2" in f.location.shape for f in vis)
    assert all(f.method == "structure" for f in r.findings if not f.rule_id.startswith(("PPT-VIS", "DOC-VIS", "XLS-VIS")))
    assert r.summary()["by_method"]["visual"] >= 1


@needs_lo
def test_visual_good_slides_no_overflow(tmp_path, ruleset):
    r = inspect(SAMPLES / "SAMPLE_good_slides.pptx", ruleset, visual=True, render_dir=tmp_path)
    assert not ids(r, "PPT-VIS-001") and not ids(r, "PPT-VIS-002")


@needs_lo
def test_visual_docx_margin(tmp_path, ruleset):
    r = inspect(SAMPLES / "SAMPLE_bad_text.docx", ruleset, visual=True, render_dir=tmp_path)
    assert ids(r, "DOC-VIS-002")


def test_visual_disabled(ruleset):
    r = inspect(SAMPLES / "SAMPLE_bad_slides.pptx", ruleset, visual=False)
    assert r.visual["status"] == "skipped" and not ids(r, method="visual")


def test_visual_without_renderer(monkeypatch, tmp_path, ruleset):
    monkeypatch.setattr(render, "find_soffice", lambda: None)
    r = inspect(SAMPLES / "SAMPLE_bad_slides.pptx", ruleset, visual=True, render_dir=tmp_path)
    assert r.visual["status"] == "skipped" and "LibreOffice" in r.visual["reason"]
    assert not ids(r, method="visual")
    assert ids(r, method="structure"), "構造検査は実施される"
