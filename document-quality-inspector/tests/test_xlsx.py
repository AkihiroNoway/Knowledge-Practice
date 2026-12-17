import re

from conftest import SAMPLES, ids, rewrite_part
from dqi.engine import inspect


def _r(p, rs):
    return inspect(p, rs, visual=False)


def test_bad_roster(ruleset):
    r = _r(SAMPLES / "SAMPLE_bad_roster.xlsx", ruleset)
    got = {f.rule_id for f in ids(r)}
    assert {"XLS-ERR-001", "XLS-REF-001", "XLS-DUP-001", "XLS-DV-001", "XLS-NOTE-001", "XLS-INT-001"} <= got
    msgs = " ".join(f.message for f in r.findings)
    for needle in ["#DIV/0!", "#REF!", "旧シート", "名前定義「旧範囲」", "S003", "完全に重複", "新入", "120", "表記揺れ",
                   "文字列として保存された数値", "空行", "合計値 999", "結合セル"]:
        assert needle in msgs, needle
    loc = [f for f in ids(r, "XLS-DV-001") if "新入" in f.message][0].location
    assert loc.sheet == "受講者一覧" and loc.cell == "E7"


def test_good_schedule(ruleset):
    r = _r(SAMPLES / "SAMPLE_good_schedule.xlsx", ruleset)
    assert r.summary()["open"] == 0, [f.message for f in r.findings]


def _score(tmp_path, v):
    def fn(data):
        return re.sub(rb'(<c r="F2"[^>]*><v>)85(</v>)', rb'\g<1>' + str(v).encode() + rb'\2', data)
    return rewrite_part(SAMPLES / "SAMPLE_bad_roster.xlsx", tmp_path / f"s{v}.xlsx", "xl/worksheets/sheet1.xml", fn)


def test_validation_boundary(tmp_path, ruleset):
    def f2(r):
        return [f for f in ids(r, "XLS-DV-001") if f.location.cell == "F2"]
    assert not f2(_r(_score(tmp_path, 100), ruleset))
    assert not f2(_r(_score(tmp_path, 0), ruleset))
    assert f2(_r(_score(tmp_path, 101), ruleset))
    assert f2(_r(_score(tmp_path, -1), ruleset))
