from conftest import SAMPLES, ids, rewrite_part
from dqi.engine import inspect


def _r(p, rs):
    return inspect(p, rs, visual=False)


def test_bad_text_detects_main_rules(ruleset):
    r = _r(SAMPLES / "SAMPLE_bad_text.docx", ruleset)
    got = {f.rule_id for f in ids(r)}
    for rid in ["DOC-FONT-001", "DOC-FONT-002", "DOC-CODE-001", "DOC-STYLE-001", "DOC-HEAD-001", "DOC-BREAK-001",
                "DOC-BREAK-002", "DOC-CAP-001", "DOC-EX-001"]:
        assert rid in got, rid
    cap = " ".join(f.message for f in ids(r, "DOC-CAP-001"))
    assert "図5" in cap and "参照切れ" in cap and "_Ref999999" in cap and "連番" in cap
    assert any("1 → 3" in f.message for f in ids(r, "DOC-HEAD-001"))
    assert any("空の見出し" in f.message for f in ids(r, "DOC-HEAD-001"))


def test_good_text_passes(ruleset):
    r = _r(SAMPLES / "SAMPLE_good_text.docx", ruleset)
    assert r.summary()["by_severity"]["error"] == 0 and r.summary()["by_severity"]["warning"] == 0


def _strip_pbb(tmp_path, extra=b""):
    def fn(data):
        return data.replace(b"<w:pageBreakBefore/>", b"")
    return rewrite_part(SAMPLES / "SAMPLE_good_text.docx", tmp_path / "nopbb.docx", "word/styles.xml", fn)


def test_chapter_break_style_vs_manual(tmp_path, ruleset):
    p = _strip_pbb(tmp_path)
    r = _r(p, ruleset)
    assert any(f.severity == "error" for f in ids(r, "DOC-BREAK-001"))
    # 手動改ページを直前に入れると「エラー」ではなく「情報(スタイル推奨)」
    head = '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>第2章'.encode()

    def fn(data):
        assert head in data
        return data.replace(head, b'<w:p><w:r><w:br w:type="page"/></w:r></w:p>' + head)
    q = rewrite_part(p, tmp_path / "manual.docx", "word/document.xml", fn)
    r2 = _r(q, ruleset)
    f2 = ids(r2, "DOC-BREAK-001")
    assert f2 and all(f.severity == "info" for f in f2) and "手動改ページ" in f2[0].message


def test_first_chapter_not_required_to_break(ruleset):
    r = _r(SAMPLES / "SAMPLE_bad_text.docx", ruleset)
    assert all(f.location.paragraph != 1 for f in ids(r, "DOC-BREAK-001"))


def test_caption_sentence_is_not_caption(ruleset):
    r = _r(SAMPLES / "SAMPLE_good_text.docx", ruleset)
    assert not any("重複" in f.message for f in r.findings)
