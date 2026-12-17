import pytest

from conftest import SAMPLES, ids
from dqi.engine import inspect
from dqi.rules import RuleError, parse_ruleset

BASE = """
meta: {name: t, version: "1"}
rules:
  - id: R1
    check: pptx.prohibited_shapes
    category: prohibited
    title: 禁止図形
"""


def test_default_rules_valid(ruleset):
    assert len(ruleset.rules) >= 40
    cats = {r.category for r in ruleset.rules}
    assert cats == {"required", "prohibited", "recommended"}
    assert ruleset.exceptions, "例外の定義例がある"
    assert {r.method for r in ruleset.rules} == {"structure", "visual"}


@pytest.mark.parametrize("text,needle", [
    ("rules: [", "YAML構文エラー"),
    ("- a\n- b", "最上位"),
    ("rules:\n  - id: X\n    check: nope\n    category: required", "未知の check"),
    ("rules:\n  - id: X\n    check: pptx.slide_size\n    category: must", "category"),
    ("rules:\n  - id: X\n    check: pptx.slide_size\n    category: required\n  - id: X\n    check: pptx.slide_size\n    category: required", "重複"),
    ("rules:\n  - check: pptx.slide_size\n    category: required", "id は必須"),
    ("rules:\n  - id: X\n    check: pptx.slide_size\n    category: required\n    severity: fatal", "severity"),
    ("rules:\n  - id: X\n    check: pptx.font_size\n    category: required\n    params: {min_pt: \"10\"}", "型が不正"),
    ("rules:\n  - id: X\n    check: pptx.slide_size\n    category: required\nexceptions:\n  - id: E\n    rules: [X]", "reason"),
    ("rules:\n  - id: X\n    check: pptx.slide_size\n    category: required\nexceptions:\n  - id: E\n    rules: [X]\n    reason: r\n    where: {text_regex: \"(\"}", "正規表現"),
    ("rules:\n  - id: X\n    target: docx\n    check: pptx.slide_size\n    category: required", "target"),
])
def test_invalid_rules(text, needle):
    with pytest.raises(RuleError) as e:
        parse_ruleset(text)
    assert needle in str(e.value)


def test_unused_param_is_warning():
    rs = parse_ruleset(BASE.replace("title: 禁止図形", "title: 禁止図形\n    params: {foo: 1}"))
    assert any("foo" in w for w in rs.warnings)


def test_exception_marks_finding_not_delete():
    text = BASE + """
exceptions:
  - id: EX1
    rules: ["R*"]
    where: {slide: [2]}
    reason: テスト用の例外
"""
    rs = parse_ruleset(text)
    r = inspect(SAMPLES / "SAMPLE_bad_slides.pptx", rs, visual=False)
    exc = ids(r, "R1", status="excepted")
    assert exc and all(f.exception_id == "EX1" and f.exception_reason == "テスト用の例外" for f in exc)
    assert r.summary()["excepted"] == len(exc)


def test_disabled_rule_not_run():
    rs = parse_ruleset(BASE.replace("title: 禁止図形", "title: 禁止図形\n    enabled: false"))
    r = inspect(SAMPLES / "SAMPLE_bad_slides.pptx", rs, visual=False)
    assert r.findings == [] and r.rules_executed == []


def test_category_and_severity_defaults():
    rs = parse_ruleset("rules:\n  - id: A\n    check: pptx.slide_size\n    category: recommended\n  - id: B\n    check: pptx.slide_size\n    category: prohibited")
    assert [r.severity for r in rs.rules] == ["warning", "error"]


def test_default_titles_not_truncated(ruleset):
    """YAML の ' #' がコメント扱いされて名称が欠けていないか。"""
    for r in ruleset.rules:
        assert r.title.count("(") == r.title.count(")"), r.title
