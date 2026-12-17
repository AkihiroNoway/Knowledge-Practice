import pytest
from docx import Document
from openpyxl import load_workbook
from pptx import Presentation

from conftest import ids, sha
from dqi.engine import inspect
from dqi.fixer import apply_fixes, build_plan, safe_output_path


@pytest.mark.parametrize("name,opener", [("SAMPLE_bad_slides.pptx", Presentation), ("SAMPLE_bad_text.docx", Document),
                                         ("SAMPLE_bad_roster.xlsx", load_workbook)])
def test_fix_all_writes_separate_file(samples, ruleset, name, opener):
    src = samples / name
    h = sha(src)
    plan = build_plan(src, ruleset)
    assert plan, "修正候補がある"
    res = apply_fixes(src, None, out_dir=samples / "out", ruleset=ruleset)
    out = res["output"]
    assert sha(src) == h, "原本は変更されない"
    assert out != str(src) and "修正版" in out
    opener(out)  # 各ライブラリで開ける(破損していない)
    before = inspect(src, ruleset, visual=False).summary()["by_severity"]
    after = inspect(out, ruleset, visual=False).summary()
    assert after["by_severity"]["error"] <= before["error"]
    if name.endswith((".pptx", ".docx")):
        assert after["by_severity"]["error"] < before["error"]


def test_selected_only(samples, ruleset):
    src = samples / "SAMPLE_bad_slides.pptx"
    plan = build_plan(src, ruleset)
    rr = [a for a in plan if a.action == "shape_to_rect"]
    res = apply_fixes(src, [rr[0].id], out_dir=samples / "out", ruleset=ruleset)
    assert res["applied_count"] == 1
    after = inspect(res["output"], ruleset, visual=False)
    assert len(ids(after, "PPT-SHAPE-001")) == len(ids(inspect(src, ruleset, visual=False), "PPT-SHAPE-001")) - 1
    # 対象外の項目(フォント)は変わらない
    assert ids(after, "PPT-FONT-002")


def test_unknown_ids_reported(samples, ruleset):
    res = apply_fixes(samples / "SAMPLE_bad_slides.pptx", ["zzz"], out_dir=samples / "out", ruleset=ruleset)
    assert res["applied_count"] == 0 and res["unknown_ids"] == ["zzz"]


def test_refuse_overwrite_original(samples):
    src = samples / "SAMPLE_bad_slides.pptx"
    with pytest.raises(ValueError):
        safe_output_path(src, out=src)


def test_existing_output_not_overwritten(samples, ruleset):
    src = samples / "SAMPLE_bad_roster.xlsx"
    out = samples / "fixed.xlsx"
    out.write_bytes(b"keep")
    res = apply_fixes(src, None, out=out, ruleset=ruleset)
    assert out.read_bytes() == b"keep"
    assert res["output"].endswith("fixed(1).xlsx")


def test_docx_page_break_inserted_in_style(samples, ruleset):
    src = samples / "SAMPLE_bad_text.docx"
    plan = build_plan(src, ruleset)
    pb = [a for a in plan if a.action == "page_break_before"]
    res = apply_fixes(src, [a.id for a in pb], out_dir=samples / "out", ruleset=ruleset)
    r = inspect(res["output"], ruleset, visual=False)
    assert not [f for f in ids(r, "DOC-BREAK-001") if f.severity == "error"]
