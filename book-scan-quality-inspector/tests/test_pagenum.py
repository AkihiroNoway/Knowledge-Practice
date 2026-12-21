"""ノンブル解析の単体テスト(PDF を使わず、検出結果を模擬して判定ロジックを検証する)。"""
from bsqi.pagenum import analyze_series, parse_token


def pages_from(values):
    """values[i] = PDF の i+1 ページで検出された番号(None = ノンブルなし)。"""
    return [{"pagenum_candidates": [] if v is None else
             [{"value": v, "kind": "arabic", "conf": 90.0, "source": "text", "pos": "bottom"}]}
            for v in values]


def types(res, sev=None):
    return [f["type"] for f in res["findings"] if sev is None or f["severity"] == sev]


def test_parse_token():
    assert parse_token("12") == (12, "arabic")
    assert parse_token("- 12 -") == (12, "arabic")
    assert parse_token("１２") == (12, "arabic")       # 全角
    assert parse_token("(7)") == (7, "arabic")
    assert parse_token("xiv") == (14, "roman")
    assert parse_token("第3章") is None
    assert parse_token("2024年") is None
    assert parse_token("abc") is None


def test_clean_sequence_with_unnumbered_pages():
    # 扉・白紙(None)を含んでも、物理ページは連続しているので不備なし
    vals = [None, None, None, 2, 3, 4, 5, None, 7, 8, 9, 10, None, None, 13, 14, 15]
    r = analyze_series(pages_from(vals))
    assert r["findings"] == []
    assert r["inferred"][7] == 6 and r["inferred"][12] == 11   # 番号のないページも推定できる


def test_missing_page_confirmed():
    vals = [1, 2, 3, 4, 5, 7, 8, 9, 10]
    r = analyze_series(pages_from(vals))
    miss = [f for f in r["findings"] if f["type"] == "missing"]
    assert len(miss) == 1 and miss[0]["severity"] == "confirmed"
    assert miss[0]["suggestion"]["values"] == [6, 6]


def test_swapped_pages():
    vals = [1, 2, 3, 4, 6, 5, 7, 8, 9]
    r = analyze_series(pages_from(vals))
    assert types(r, "confirmed") == ["order", "order"]
    assert "missing" not in types(r)


def test_far_moved_page_is_order_not_missing():
    # p.12 が先頭近くに紛れ込み、本来の位置では欠落に見えるケース
    vals = [1, 2, 12, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 14, 15]
    r = analyze_series(pages_from(vals))
    t = types(r)
    assert "order" in t and "missing" not in t and "extra" not in t


def test_duplicate_number_is_extra_page_for_review():
    vals = [1, 2, 3, 4, 5, 5, 6, 7, 8, 9]
    r = analyze_series(pages_from(vals))
    assert "extra" in types(r, "review")


def test_restart_numbering():
    vals = list(range(1, 21)) + list(range(1, 11))
    r = analyze_series(pages_from(vals))
    assert types(r) == ["restart"]


def test_ocr_noise_candidate_is_ignored():
    pages = pages_from([1, 2, 3, 4, 5, 6, 7, 8])
    # 柱(ヘッダ)の年号などの雑音候補が混ざっても、近傍と整合する候補を採用する
    pages[4]["pagenum_candidates"].append({"value": 2024, "kind": "arabic", "conf": 95.0, "source": "ocr", "pos": "top"})
    r = analyze_series(pages)
    assert r["findings"] == []
    assert r["assigned"][4]["value"] == 5
