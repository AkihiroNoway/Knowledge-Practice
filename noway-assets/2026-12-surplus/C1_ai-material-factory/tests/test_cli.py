import json

import factory
from mfactory import render_check as RC
from conftest import SAMPLE


def test_build_end_to_end(tmp_path):
    rc = factory.main(["build", str(SAMPLE), "--out", str(tmp_path), "--date", "20261216",
                       *([] if RC.soffice_available() else ["--no-render"])])
    assert rc == 0
    base = tmp_path / "20261216_C1_git_basics"
    for suf in (".pptx", "_受講者テキスト.docx", "_QAレポート.md", "_QAレポート.json"):
        assert (tmp_path / (base.name + suf)).exists(), suf
    r = json.loads((tmp_path / (base.name + "_QAレポート.json")).read_text(encoding="utf-8"))
    s = r["summary"]
    for k in ("pptx_pages_inspected", "found", "fixed", "remaining", "status"):
        assert k in s
    md = (tmp_path / (base.name + "_QAレポート.md")).read_text(encoding="utf-8")
    assert "PowerPoint・Word 本体での表示・互換性は未保証" in md
    assert "未検査項目" in md
    assert "**" not in md
    if RC.soffice_available():
        assert s["pptx_pages_inspected"] == 12 and s["docx_pages_inspected"] >= 4
        assert s["status"].startswith("機械検査は合格")


def test_build_stops_on_manuscript_error(tmp_path):
    bad = tmp_path / "bad.md"
    bad.write_text("# 章\n## s\n```diagram cycle\nA\n```\n", encoding="utf-8")
    assert factory.main(["build", str(bad), "--out", str(tmp_path / "o"), "--no-render"]) == 2
    assert list((tmp_path / "o").glob("*_QAレポート.json"))
    assert not list((tmp_path / "o").glob("*.pptx"))


def test_audit_subcommand_fix(violations, tmp_path):
    out = tmp_path / "f.pptx"
    assert factory.main(["audit", str(violations)]) == 1
    assert factory.main(["audit", str(violations), "--fix", str(out), "--md", str(tmp_path / "r.md")]) == 0
    assert "修正後" in (tmp_path / "r.md").read_text(encoding="utf-8")


def test_parse_subcommand(capsys):
    assert factory.main(["parse", str(SAMPLE)]) == 0
    assert "Gitの全体像" in capsys.readouterr().out
