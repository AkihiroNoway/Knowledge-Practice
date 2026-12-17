from pdrl.textutil import (find_isbns, highlight_segments, make_snippet, normalize_isbn, normalize_text,
                           parse_query)


def test_normalize_removes_spaces_between_japanese_chars():
    assert normalize_text("保 存 則 は\n重要") == "保存則は重要"


def test_normalize_keeps_spaces_between_latin_words_and_nfkc():
    assert normalize_text("ＳＱＬｉｔｅ  の FTS5\n拡張") == "SQLite の FTS5 拡張"


def test_normalize_empty():
    assert normalize_text("") == ""
    assert normalize_text(None) == ""


def test_parse_query_and_phrase_and_exclude():
    q = parse_query('保存則　エネルギー "full text" -運動量 -"a b"')
    assert q.include == ["保存則", "エネルギー", "full text"]
    assert q.exclude == ["運動量", "a b"]


def test_parse_query_dedup_and_fullwidth():
    q = parse_query("ＦＴＳ５ FTS5")
    assert q.include == ["FTS5"]


def test_parse_query_lone_minus_is_term():
    assert parse_query("-").include == ["-"]


def test_isbn_13_and_10():
    assert normalize_isbn("978-4-9990-0001-2") == "9784999000012"
    assert normalize_isbn("4-00-310101-4") == "9784003101018"  # ISBN-10 -> 13
    assert normalize_isbn("978-4-9990-0001-3") is None  # チェックディジット不一致
    assert normalize_isbn("12345") is None
    assert normalize_isbn("") is None


def test_find_isbns_requires_prefix_for_isbn10():
    text = "電話 0312345678 ISBN 4-00-310101-4 および 978-4-9990-0002-9"
    assert find_isbns(text) == ["9784003101018", "9784999000029"]


def test_snippet_and_highlight():
    segs = make_snippet("あいうえお" * 50 + "保存則" + "かきくけこ" * 50, ["保存則"], width=10, max_len=30)
    joined = "".join(s for s, _ in segs)
    assert joined.startswith("…") and joined.endswith("…")
    assert ["保存則", True] in segs
    assert highlight_segments("abcABC", ["abc"]) == [["abc", True], ["ABC", True]]
    assert highlight_segments("x", []) == [["x", False]]
