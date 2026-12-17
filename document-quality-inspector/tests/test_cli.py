import json

from conftest import sha
from dqi.cli import main


def test_inspect_folder_and_exit_codes(samples, tmp_path):
    out = tmp_path / "rep"
    assert main(["inspect", str(samples / "SAMPLE_good_text.docx"), "--out", str(out), "--no-visual", "--fail-on", "error"]) == 0
    assert main(["inspect", str(samples), "--out", str(out), "--no-visual", "--fail-on", "error"]) == 1
    idx = json.loads((out / "一括検査_概要.json").read_text(encoding="utf-8"))
    assert len(idx) == 6
    assert (out / "SAMPLE_bad_slides_検査レポート.xlsx").exists()
    assert main(["inspect", str(samples), "--out", str(out), "--no-visual", "--format", "pdf"]) == 2


def test_fix_preview_then_apply(samples, tmp_path, capsys):
    src = samples / "SAMPLE_bad_slides.pptx"
    h = sha(src)
    before = set(samples.iterdir())
    assert main(["fix", str(src), "--plan-json", str(tmp_path / "plan.json")]) == 0
    assert set(samples.iterdir()) == before, "プレビューではファイルを作らない"
    plan = json.loads((tmp_path / "plan.json").read_text(encoding="utf-8"))
    assert main(["fix", str(src), "--apply", "--yes", "--only", plan[0]["id"], "--out", str(tmp_path / "o.pptx")]) == 0
    assert (tmp_path / "o.pptx").exists() and sha(src) == h
    assert main(["fix", str(src), "--apply", "--yes", "--out", str(src)]) == 2, "原本と同じ出力先は拒否"


def test_fix_apply_needs_confirmation(samples, tmp_path, monkeypatch):
    monkeypatch.setattr("builtins.input", lambda *_: "n")
    assert main(["fix", str(samples / "SAMPLE_bad_slides.pptx"), "--apply", "--out", str(tmp_path / "o.pptx")]) == 1
    assert not (tmp_path / "o.pptx").exists()


def test_rules_commands(tmp_path, capsys):
    assert main(["rules", "checks"]) == 0
    assert "pptx.prohibited_shapes" in capsys.readouterr().out
    bad = tmp_path / "bad.yaml"
    bad.write_text("rules: [", encoding="utf-8")
    assert main(["rules", "validate", str(bad)]) == 1


def test_backup_restore_cli(tmp_path):
    d = tmp_path / "data"
    assert main(["--data", str(d), "backup", "--out", str(tmp_path / "b.zip")]) == 0
    assert main(["--data", str(d), "restore", str(tmp_path / "b.zip"), "--yes"]) == 0
