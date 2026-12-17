import zipfile

import pytest

from conftest import SAMPLES, rewrite_part
from dqi.engine import inspect


@pytest.mark.parametrize("name,content,needle", [
    ("empty.pptx", b"", "空"),
    ("text.docx", b"hello world", "ZIP形式ではありません"),
    ("old.xlsx", b"\xd0\xcf\x11\xe0" + b"\0" * 100, "旧形式"),
    ("data.csv", b"a,b", "対応していない拡張子"),
])
def test_bad_inputs(tmp_path, ruleset, name, content, needle):
    p = tmp_path / name
    p.write_bytes(content)
    r = inspect(p, ruleset, visual=False)
    assert r.errors and needle in r.errors[0]
    assert r.findings == []


def test_zip_without_content_types(tmp_path, ruleset):
    p = tmp_path / "x.pptx"
    with zipfile.ZipFile(p, "w") as z:
        z.writestr("a.txt", "x")
    r = inspect(p, ruleset, visual=False)
    assert "Content_Types" in r.errors[0]


def test_broken_xml_part_does_not_crash(tmp_path, ruleset):
    q = rewrite_part(SAMPLES / "SAMPLE_bad_slides.pptx", tmp_path / "broken.pptx", "ppt/slides/slide2.xml", lambda d: d[:200])
    r = inspect(q, ruleset, visual=False)
    assert r.errors  # 検査エラーとして記録され、処理は継続する
    assert any("XML解析エラー" in e or "エラー" in e for e in r.errors)


def test_missing_file(tmp_path, ruleset):
    r = inspect(tmp_path / "none.pptx", ruleset, visual=False)
    assert r.errors


def test_extension_mismatch(tmp_path, ruleset):
    p = tmp_path / "really_xlsx.pptx"
    p.write_bytes((SAMPLES / "SAMPLE_good_schedule.xlsx").read_bytes())
    r = inspect(p, ruleset, visual=False)
    assert r.errors  # PowerPoint として解析できないことを報告
