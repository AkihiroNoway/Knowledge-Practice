import json
import zipfile

import pytest

from conftest import SAMPLES
from dqi.rules import RuleError, default_rules_path
from dqi.service import fix_apply, fix_preview, run_and_store
from dqi.storage import Storage


def test_store_and_restart(tmp_path, ruleset):
    st = Storage(tmp_path / "d")
    src = SAMPLES / "SAMPLE_bad_roster.xlsx"
    data = run_and_store(st, src, src.name, ruleset, "default", visual=False)
    assert data["is_sample"] is True
    st.save_settings({"ruleset": "x", "visual": False, "evil": 1})
    # 「再起動」:新しいインスタンスで同じ保存先を開く
    st2 = Storage(tmp_path / "d")
    lst = st2.list_results()
    assert [r["id"] for r in lst] == [data["id"]]
    assert st2.load_result(data["id"])["summary"] == data["summary"]
    assert st2.settings() == {"ruleset": "x", "visual": False}
    assert {p.suffix for p in (st2.result_dir(data["id"]) / "reports").iterdir()} == {".md", ".html", ".xlsx", ".json"}


def test_real_data_flag(tmp_path, ruleset):
    st = Storage(tmp_path / "d")
    p = tmp_path / "第1章.xlsx"
    p.write_bytes((SAMPLES / "SAMPLE_good_schedule.xlsx").read_bytes())
    assert run_and_store(st, p, p.name, ruleset, "default", visual=False)["is_sample"] is False


def test_fix_via_service_keeps_original(tmp_path, ruleset):
    st = Storage(tmp_path / "d")
    src = SAMPLES / "SAMPLE_bad_slides.pptx"
    data = run_and_store(st, src, src.name, ruleset, "default", visual=False)
    orig = st.original_file(data["id"]).read_bytes()
    plan = fix_preview(st, data["id"], ruleset)
    with pytest.raises(ValueError):
        fix_apply(st, data["id"], [], ruleset)
    res = fix_apply(st, data["id"], [a["id"] for a in plan["actions"]], ruleset)
    assert st.original_file(data["id"]).read_bytes() == orig
    assert res["after"]["by_severity"]["error"] < res["before"]["by_severity"]["error"]
    assert st.load_meta(data["id"])["fixed"][0]["output_name"] == res["output_name"]


def test_ruleset_save_validate_backup(tmp_path):
    st = Storage(tmp_path / "d")
    text = default_rules_path().read_text(encoding="utf-8")
    with pytest.raises(ValueError):
        st.save_ruleset("default", text)
    with pytest.raises(ValueError):
        st.save_ruleset("../evil", text)
    with pytest.raises(RuleError):
        st.save_ruleset("mine", "rules: [")
    assert not (st.root / "rulesets" / "mine.yaml").exists(), "不正なルールは保存しない"
    assert st.save_ruleset("mine", text)["backup"] is None
    r = st.save_ruleset("mine", text.replace('version: "1.0"', 'version: "1.1"'))
    assert r["backup"] and (tmp_path / "d" / "backups").glob("ruleset_mine_*")
    assert st.load_ruleset("mine").version == "1.1"


def test_delete_goes_to_trash_and_back(tmp_path, ruleset):
    st = Storage(tmp_path / "d")
    data = run_and_store(st, SAMPLES / "SAMPLE_good_text.docx", "SAMPLE_good_text.docx", ruleset, "default", visual=False)
    st.delete_result(data["id"])
    assert st.list_results() == []
    name = st.list_trash()[0]
    st.restore_from_trash(name)
    assert len(st.list_results()) == 1


def test_backup_restore_roundtrip(tmp_path, ruleset):
    st = Storage(tmp_path / "d")
    run_and_store(st, SAMPLES / "SAMPLE_good_text.docx", "SAMPLE_good_text.docx", ruleset, "default", visual=False)
    st.save_ruleset("mine", default_rules_path().read_text(encoding="utf-8"))
    bk = st.backup()
    other = Storage(tmp_path / "e")
    run_and_store(other, SAMPLES / "SAMPLE_good_schedule.xlsx", "SAMPLE_good_schedule.xlsx", ruleset, "default", visual=False)
    res = other.restore(bk)
    assert res["results"] == 1 and other.list_results()[0]["file_name"] == "SAMPLE_good_text.docx"
    assert "mine" in [r["name"] for r in other.list_rulesets()]
    assert zipfile.is_zipfile(res["pre_restore_backup"]), "復元前の状態を自動バックアップ"
    # 復元前のバックアップから元に戻せる
    other.restore(res["pre_restore_backup"])
    assert other.list_results()[0]["file_name"] == "SAMPLE_good_schedule.xlsx"


def test_backup_without_originals(tmp_path, ruleset):
    st = Storage(tmp_path / "d")
    run_and_store(st, SAMPLES / "SAMPLE_good_text.docx", "SAMPLE_good_text.docx", ruleset, "default", visual=False)
    with zipfile.ZipFile(st.backup(include_originals=False)) as z:
        assert not [n for n in z.namelist() if "/original/" in n]


@pytest.mark.parametrize("entries,needle", [
    ({"a.txt": "x"}, "manifest"),
    ({"manifest.json": json.dumps({"app": "other"})}, "DQI のバックアップではありません"),
    ({"manifest.json": json.dumps({"app": "Document Quality Inspector"}), "../evil.txt": "x"}, "不正なパス"),
    ({"manifest.json": json.dumps({"app": "Document Quality Inspector"}), "rulesets/x.yaml": "rules: ["}, "不正"),
])
def test_restore_rejects(tmp_path, entries, needle):
    st = Storage(tmp_path / "d")
    z = tmp_path / "b.zip"
    with zipfile.ZipFile(z, "w") as zf:
        for k, v in entries.items():
            zf.writestr(k, v)
    with pytest.raises(ValueError) as e:
        st.restore(z)
    assert needle in str(e.value)
    assert not list((tmp_path / "d" / "backups").glob("pre_restore_*")), "検証失敗時は何も変更しない"


def test_restore_not_zip(tmp_path):
    p = tmp_path / "x.zip"
    p.write_text("no")
    with pytest.raises(ValueError):
        Storage(tmp_path / "d").restore(p)
