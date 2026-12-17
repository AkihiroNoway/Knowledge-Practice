import datetime as dt
import os
import shutil
import time

import pytest

from conftest import doc_by_file, sha
from pdrl.library import Library, NotFoundError, ValidationError

PHYS = "物理学の考え方_サンプル.pdf"
PHYS_COPY = "物理学の考え方_コピー_サンプル.pdf"
DB = "データベース入門_サンプル.pdf"
SCAN = "スキャン資料_テキストなし_サンプル.pdf"


# ---------------------------------------------------------------- 登録
def test_scan_registers_and_detects_text_status(loaded):
    lib = loaded
    phys = doc_by_file(lib, PHYS)
    assert phys["page_count"] == 6 and phys["ocr_status"] == "text"
    assert phys["title"].startswith("物理学の考え方")
    assert phys["author"] == "架空 太郎"
    assert phys["isbn"] == "9784999000012"  # 奥付から自動抽出
    scan = doc_by_file(lib, SCAN)
    assert scan["ocr_status"] == "none" and scan["text_pages"] == 0
    assert scan["author"] == ""  # 'anonymous' 等の無意味なメタデータは採用しない
    st = lib.stats()
    assert st["documents"] == 5 and st["need_ocr"] == 1


def test_add_folder_validation(lib, tmp_path):
    with pytest.raises(ValidationError):
        lib.add_folder("")
    with pytest.raises(ValidationError):
        lib.add_folder(str(tmp_path / "nope"))
    f = tmp_path / "file.txt"
    f.write_text("x")
    with pytest.raises(ValidationError):
        lib.add_folder(str(f))
    with pytest.raises(ValidationError):
        lib.add_folder(str(lib.paths.data_dir))
    ok = lib.add_folder(str(tmp_path))
    with pytest.raises(ValidationError):
        lib.add_folder(str(tmp_path))  # 二重登録
    assert ok["exists"]


def test_rescan_unchanged_updated_moved_missing(loaded, books):
    lib = loaded
    fid = lib.list_folders()[0]["id"]
    r = lib.scan_folder(fid)
    assert (r.unchanged, r.added, r.updated) == (5, 0, 0)

    # 移動: 引用を付けた資料を別サブフォルダへ移動 -> 同一レコードが追跡される
    phys = doc_by_file(lib, PHYS)
    lib.add_quote(phys["id"], 1, "保存則という視点")
    sub = books / "moved"
    sub.mkdir()
    shutil.move(str(books / PHYS), str(sub / PHYS))
    # 同一内容のコピーも存在するため、コピー側は変更なし、移動側は moved になる
    r = lib.scan_folder(fid)
    assert r.moved == 1, r.as_dict()
    moved = lib.get_document(phys["id"])
    assert moved["file_path"].endswith(os.path.join("moved", PHYS))
    assert moved["quote_count"] == 1 and not moved["is_missing"]

    # 所在不明
    os.remove(books / DB)
    r = lib.scan_folder(fid)
    assert r.missing == 1
    assert doc_by_file(lib, DB)["is_missing"] == 1

    # 内容の更新 (別PDFで上書き) -> updated、本文が入れ替わる
    target = books / "研修設計の基礎_サンプル.pdf"
    shutil.copy2(sub / PHYS, target)
    t = time.time() + 5
    os.utime(target, (t, t))
    r = lib.scan_folder(fid)
    assert r.updated == 1
    assert lib.search("ネーターの定理", doc_ids=[doc_by_file(lib, target.name)["id"]])["total_pages"] == 1


def test_originals_are_never_modified(loaded, books):
    lib = loaded
    before = {p.name: sha(p) for p in books.glob("*.pdf")}
    for d in lib.list_documents()["items"]:
        lib.update_document(d["id"], {"title": d["title"] + "改", "memo": "メモ", "tags": ["a"]})
        lib.add_highlight(d["id"], 1, "x")
    lib.delete_document(doc_by_file(lib, DB)["id"])
    lib.remove_samples()
    after = {p.name: sha(p) for p in books.glob("*.pdf")}
    assert before == after  # 登録解除してもファイルは残り、内容も同一


def test_restart_restores_state(tmp_path, books):
    lib = Library(tmp_path / "data")
    f = lib.add_folder(str(books))
    lib.scan_folder(f["id"])
    did = doc_by_file(lib, PHYS)["id"]
    lib.update_document(did, {"reading_status": "reading", "current_page": 3, "memo": "再起動テスト", "tags": ["物理"]})
    lib.add_quote(did, 2, "運動エネルギー", comment="c", topic="論点A")
    lib.close()
    lib2 = Library(tmp_path / "data")
    d = lib2.get_document(did)
    assert (d["reading_status"], d["current_page"], d["memo"], d["tags"]) == ("reading", 3, "再起動テスト", ["物理"])
    assert lib2.list_quotes(doc_id=did)[0]["topic"] == "論点A"
    assert lib2.search("保存則")["total_docs"] >= 1
    lib2.close()


# ---------------------------------------------------------------- 書誌・入力検証
@pytest.mark.parametrize("field,value", [
    ("title", ""), ("title", "x" * 501), ("isbn", "978-4-9990-0001-3"), ("isbn", "abc"),
    ("pub_year", 999), ("pub_year", dt.date.today().year + 2), ("pub_year", "二〇二〇"),
    ("reading_status", "finished"), ("current_page", 0), ("current_page", 7), ("rating", 0), ("rating", 6),
    ("rating", 2.5), ("started_on", "2024/01/01"), ("memo", "x" * 200_001),
])
def test_update_document_rejects_invalid(loaded, field, value):
    did = doc_by_file(loaded, PHYS)["id"]
    with pytest.raises(ValidationError):
        loaded.update_document(did, {field: value})


@pytest.mark.parametrize("field,value,expected", [
    ("pub_year", 1000, 1000), ("pub_year", dt.date.today().year + 1, dt.date.today().year + 1), ("pub_year", "", None),
    ("isbn", "4-00-310101-4", "9784003101018"), ("isbn", "", ""), ("current_page", 6, 6), ("current_page", 1, 1),
    ("rating", 5, 5), ("rating", None, None), ("title", "  前後空白  ", "前後空白"), ("memo", "x" * 200_000, "x" * 200_000),
])
def test_update_document_accepts_boundaries(loaded, field, value, expected):
    did = doc_by_file(loaded, PHYS)["id"]
    assert loaded.update_document(did, {field: value})[field] == expected


def test_finished_before_started_rejected(loaded):
    did = doc_by_file(loaded, PHYS)["id"]
    loaded.update_document(did, {"started_on": "2024-05-01"})
    with pytest.raises(ValidationError):
        loaded.update_document(did, {"finished_on": "2024-04-30"})
    assert loaded.update_document(did, {"finished_on": "2024-05-01"})["finished_on"] == "2024-05-01"


def test_not_found(lib):
    with pytest.raises(NotFoundError):
        lib.get_document(999)
    with pytest.raises(NotFoundError):
        lib.delete_quote(999)


# ---------------------------------------------------------------- タグ・リンク
def test_tags_normalize_merge_delete(loaded):
    lib = loaded
    a, b = doc_by_file(lib, PHYS)["id"], doc_by_file(lib, DB)["id"]
    assert lib.set_tags(a, "物理, #教材候補、物理 ,") == ["物理", "教材候補"]
    lib.set_tags(b, ["教材"])
    t = {x["name"]: x for x in lib.list_tags()}
    lib.rename_tag(t["教材"]["id"], "教材候補")  # 既存タグへ統合
    t = {x["name"]: x for x in lib.list_tags()}
    assert "教材" not in t and t["教材候補"]["doc_count"] == 2
    assert lib.list_documents(tag="教材候補")["total"] == 2
    with pytest.raises(ValidationError):
        lib.set_tags(a, ["x" * 51])
    lib.delete_tag(t["物理"]["id"])
    assert lib.get_document(a)["tags"] == ["教材候補"]


def test_links(loaded):
    lib = loaded
    a, b = doc_by_file(lib, PHYS)["id"], doc_by_file(lib, DB)["id"]
    lib.add_link(a, target_doc=b, note="関連")
    lib.add_link(a, url="https://example.com/paper", label="論文")
    with pytest.raises(ValidationError):
        lib.add_link(a)
    with pytest.raises(ValidationError):
        lib.add_link(a, target_doc=a)
    with pytest.raises(ValidationError):
        lib.add_link(a, url="javascript:alert(1)")
    assert len(lib.get_document(a)["links"]) == 2
    back = lib.get_document(b)["links"]
    assert back[0]["direction"] == "in" and back[0]["doc_id"] == a


# ---------------------------------------------------------------- 引用・重要箇所
def test_quotes_and_citation(loaded):
    lib = loaded
    did = doc_by_file(lib, PHYS)["id"]
    lib.update_document(did, {"publisher": "サンプル書房", "pub_year": 2021})
    q = lib.add_quote(did, 2, "振り子の運動", page_end=3, topic="エネルギー")
    assert q["citation"] == "架空 太郎『物理学の考え方 ―保存則から読み解く自然』、サンプル書房、2021年、pp.2-3 (ISBN 9784999000012)"
    q2 = lib.add_quote(did, 4, "近似", page_end=4)
    assert q2["page_end"] is None and q2["citation"].endswith("p.4 (ISBN 9784999000012)")
    for bad in [dict(page_start=0), dict(page_start=7), dict(page_start=3, page_end=2), dict(page_start=1, text="  ")]:
        args = {"page_start": 1, "text": "t", **bad}
        with pytest.raises(ValidationError):
            lib.add_quote(did, args["page_start"], args["text"], args.get("page_end"))
    upd = lib.update_quote(q["id"], {"comment": "要確認", "page_end": ""})
    assert upd["comment"] == "要確認" and upd["page_end"] is None
    assert [x["id"] for x in lib.list_quotes(q="振り子")] == [q["id"]]
    assert lib.quote_topics() == ["エネルギー"]
    lib.delete_quote(q["id"])
    assert len(lib.list_quotes(doc_id=did)) == 1


def test_highlights(loaded):
    lib = loaded
    did = doc_by_file(lib, PHYS)["id"]
    h = lib.add_highlight(did, 3, "ネーターの定理", note="対称性", importance=3)
    with pytest.raises(ValidationError):
        lib.add_highlight(did, 3, "x", importance=4)
    with pytest.raises(ValidationError):
        lib.add_highlight(did, 99, "x")
    assert lib.update_highlight(h["id"], {"importance": 1})["importance"] == 1
    assert lib.list_highlights(q="対称性")[0]["id"] == h["id"]
    lib.delete_highlight(h["id"])
    assert lib.list_highlights(doc_id=did) == []


# ---------------------------------------------------------------- 検索
def test_search_long_short_mixed_and_exclude(loaded):
    lib = loaded
    r = lib.search("保存則")  # 3文字: FTS5
    assert r["index_mode"] == "fts5" and r["total_docs"] == 3  # 物理(2ファイル) + 研修設計
    r = lib.search("物理")  # 2文字: LIKE
    assert r["index_mode"] == "like" and r["total_docs"] == 2
    r = lib.search("保存則 理科")  # 混在 (AND条件はページ単位)
    assert r["index_mode"] == "fts5+like" and [g["doc_id"] for g in r["groups"]] == [doc_by_file(lib, "研修設計の基礎_サンプル.pdf")["id"]]
    r = lib.search("保存則 -理科")
    assert r["total_docs"] == 2
    r = lib.search('"エネルギー保存則"')
    assert r["total_pages"] >= 1
    assert lib.search("存在しない語句xyz")["total_pages"] == 0


def test_search_fullwidth_and_case_insensitive(loaded):
    assert loaded.search("ｆｔｓ５")["total_pages"] == 2
    assert loaded.search("sqlite")["total_pages"] >= 1


def test_search_single_char_and_symbols(loaded):
    assert loaded.search("則")["total_pages"] > 0
    assert loaded.search('a"b')["total_pages"] == 0  # FTS構文を壊す記号でも例外にならない
    assert loaded.search("100%")["total_pages"] == 0
    assert loaded.search("___")["total_pages"] == 0  # LIKEワイルドカードはエスケープされる


def test_search_validation(loaded):
    with pytest.raises(ValidationError):
        loaded.search("")
    with pytest.raises(ValidationError):
        loaded.search("   ")
    with pytest.raises(ValidationError):
        loaded.search("x" * 201)


def test_search_filters_group_flat_pagination(loaded):
    lib = loaded
    did = doc_by_file(lib, DB)["id"]
    r = lib.search("全文検索", doc_ids=[did])
    assert r["total_docs"] == 1 and r["groups"][0]["pages"][0]["snippet"]
    assert lib.search("保存則", sample="sample")["total_pages"] == 0
    flat = lib.search("保存則", group=False, limit=2)
    assert len(flat["items"]) == 2 and flat["items"][0]["hits"] >= flat["items"][1]["hits"]
    page2 = lib.search("保存則", group=False, limit=2, offset=2)
    assert {(i["doc_id"], i["page_no"]) for i in flat["items"]}.isdisjoint({(i["doc_id"], i["page_no"]) for i in page2["items"]})
    lib.set_tags(did, ["DB"])
    assert lib.search("検索", tag="DB")["total_docs"] == 1


def test_list_documents_filters_and_sort(loaded):
    lib = loaded
    assert lib.list_documents(ocr="need")["total"] == 1
    assert lib.list_documents(sample="sample")["total"] == 0 and lib.list_documents(sample="real")["total"] == 5
    assert lib.list_documents(q="架空")["total"] == 2
    asc = [d["page_count"] for d in lib.list_documents(sort="page_count")["items"]]
    assert asc == sorted(asc)
    with pytest.raises(ValidationError):
        lib.list_documents(sort="file_path; DROP TABLE documents")
    with pytest.raises(ValidationError):
        lib.list_documents(status="bad")


def test_get_page_bounds(loaded):
    did = doc_by_file(loaded, PHYS)["id"]
    p = loaded.get_page(did, 6, "ISBN")
    assert any(hit for _, hit in p["segments"])
    with pytest.raises(ValidationError):
        loaded.get_page(did, 0)
    with pytest.raises(ValidationError):
        loaded.get_page(did, 7)


# ---------------------------------------------------------------- 重複
def test_duplicates(loaded):
    lib = loaded
    r = lib.find_duplicates()
    assert len(r["exact"]) == 1
    names = {d["file_path"].split(os.sep)[-1] for d in r["exact"][0]["documents"]}
    assert names == {PHYS, PHYS_COPY}
    assert r["candidates"] == []  # 完全一致のペアは候補に重ねて出さない
    a, b = doc_by_file(lib, DB)["id"], doc_by_file(lib, "研修設計の基礎_サンプル.pdf")["id"]
    lib.update_document(b, {"isbn": lib.get_document(a)["isbn"]})
    r = lib.find_duplicates()
    assert any("ISBN" in c["reason"] for c in r["candidates"])


def test_remove_samples_and_delete(loaded):
    lib = loaded
    f = lib.list_folders()[0]
    assert lib.remove_folder(f["id"])["removed_documents"] == 0
    lib.conn.execute("UPDATE documents SET is_sample=1")
    assert lib.remove_samples() == 5
    assert lib.stats()["documents"] == 0
