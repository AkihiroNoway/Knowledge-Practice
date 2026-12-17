import json

from openpyxl import load_workbook

from conftest import SAMPLES
from dqi.engine import inspect
from dqi.report import write_reports


def test_all_formats(tmp_path, ruleset):
    r = inspect(SAMPLES / "SAMPLE_bad_roster.xlsx", ruleset, visual=False).to_dict()
    paths = write_reports(r, tmp_path, stem="rep")
    assert set(paths) == {"md", "html", "xlsx", "json"}
    data = json.loads((tmp_path / "rep.json").read_text(encoding="utf-8"))
    assert data["summary"]["total"] == len(data["findings"]) > 0
    f = data["findings"][0]
    for k in ("location_label", "severity", "evidence", "suggestion", "method", "category"):
        assert f[k] != "" or k == "suggestion"
    md = (tmp_path / "rep.md").read_text(encoding="utf-8")
    assert "構造検査の結果" in md and "視覚検査の結果" in md and "未実施" in md
    wb = load_workbook(tmp_path / "rep.xlsx")
    assert wb.sheetnames == ["概要", "検出一覧", "ルール別集計", "検査方法"]
    assert wb["検出一覧"].max_row == len(data["findings"]) + 1
    assert wb["検出一覧"].auto_filter.ref
    html = (tmp_path / "rep.html").read_text(encoding="utf-8")
    assert "id='q'" in html and "構造検査" in html


def test_html_escapes(tmp_path, ruleset):
    r = inspect(SAMPLES / "SAMPLE_bad_roster.xlsx", ruleset, visual=False).to_dict()
    r["file_name"] = "<script>alert(1)</script>.xlsx"
    r["findings"][0]["message"] = "<img src=x onerror=alert(1)>"
    write_reports(r, tmp_path, ["html", "md"], stem="x")
    html = (tmp_path / "x.html").read_text(encoding="utf-8")
    assert "<script>alert(1)" not in html and "<img src=x" not in html
