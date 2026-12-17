import json
import zipfile

import pytest

from conftest import doc_by_file
from pdrl import backup as B
from pdrl import export as E

PHYS = "物理学の考え方_サンプル.pdf"


def test_backup_restore_roundtrip(loaded):
    lib = loaded
    did = doc_by_file(lib, PHYS)["id"]
    lib.update_document(did, {"memo": "バックアップ前", "tags": ["物理"]})
    lib.add_quote(did, 1, "保存則という視点")
    b = B.create_backup(lib, note="テスト")
    assert B.NAME_RE.match(b["name"]) and b["counts"]["documents"] == 5 and b["counts"]["quotes"] == 1
    with zipfile.ZipFile(lib.paths.backups / b["name"]) as z:
        assert set(z.namelist()) >= {"library.db", "manifest.json", "catalog.json"}
        cat = json.loads(z.read("catalog.json"))
        assert cat["documents"][0]["title"] and cat["quotes"][0]["text"] == "保存則という視点"

    # 変更・削除してから復元
    lib.update_document(did, {"memo": "変更後"})
    lib.delete_document(doc_by_file(lib, "データベース入門_サンプル.pdf")["id"])
    r = B.restore_backup(lib, lib.paths.backups / b["name"])
    assert r["pre_restore_backup"] != b["name"]
    d = lib.get_document(did)
    assert d["memo"] == "バックアップ前" and d["tags"] == ["物理"]
    assert lib.stats()["documents"] == 5
    assert lib.search("全文検索")["total_pages"] > 0  # FTS索引も復元される

    # 復元前の自動バックアップから「元に戻す」ことができる
    B.restore_backup(lib, lib.paths.backups / r["pre_restore_backup"])
    assert lib.get_document(did)["memo"] == "変更後" and lib.stats()["documents"] == 4
    names = [x["name"] for x in B.list_backups(lib)]
    assert len(names) == 3 and len(set(names)) == 3


def test_verify_rejects_bad_files(loaded, tmp_path):
    lib = loaded
    bad = tmp_path / "bad.zip"
    bad.write_bytes(b"not a zip")
    with pytest.raises(ValueError):
        B.verify_backup(bad)
    other = tmp_path / "other.zip"
    with zipfile.ZipFile(other, "w") as z:
        z.writestr("hello.txt", "x")
    with pytest.raises(ValueError):
        B.verify_backup(other)
    # ハッシュ不一致 (改ざん・破損)
    b = B.create_backup(lib)
    src = lib.paths.backups / b["name"]
    tampered = tmp_path / "tampered.zip"
    with zipfile.ZipFile(src) as zin, zipfile.ZipFile(tampered, "w") as zout:
        for n in zin.namelist():
            data = zin.read(n)
            if n == "manifest.json":
                m = json.loads(data)
                m["db_sha256"] = "0" * 64
                data = json.dumps(m).encode()
            zout.writestr(n, data)
    with pytest.raises(ValueError):
        B.verify_backup(tampered)
    # 失敗した復元では現在のデータは変わらない
    before = lib.stats()
    with pytest.raises(ValueError):
        B.restore_backup(lib, tampered)
    assert lib.stats() == before


def test_resolve_backup_rejects_traversal(loaded):
    for name in ["../library.db", "pdrl-backup-x.zip", "/etc/passwd", ""]:
        with pytest.raises((ValueError, FileNotFoundError)):
            B.resolve_backup(loaded, name)


def test_import_backup_file(loaded):
    b = B.create_backup(loaded)
    data = (loaded.paths.backups / b["name"]).read_bytes()
    r = B.import_backup_file(loaded, data)
    assert r["name"] != b["name"] and r["verified_documents"] == 5
    with pytest.raises(ValueError):
        B.import_backup_file(loaded, b"garbage")
    assert not list(loaded.paths.backups.glob("*.upload"))


def test_export_context_markdown(loaded):
    lib = loaded
    did = doc_by_file(lib, PHYS)["id"]
    lib.update_document(did, {"memo": "要点メモ", "publisher": "サンプル書房", "pub_year": 2021})
    lib.add_highlight(did, 3, "ネーターの定理", importance=3)
    lib.add_quote(did, 1, "保存則という視点", comment="導入に使える")
    r = E.build_context(lib, doc_ids=[did], query="対称性", title="調査テスト", purpose="教材化")
    md = r["markdown"]
    assert md.startswith("# 調査テスト")
    assert "著作権" in md and "外部公開" in md
    assert f"[D{did} p.3] (重要度3) ネーターの定理" in md
    assert f"[D{did} p.1]" in md and "> 保存則という視点" in md
    assert "## 全文検索結果: 対称性" in md
    assert (lib.paths.exports / r["filename"]).read_text(encoding="utf-8") == md
    # 検索語だけでも対象資料が自動で選ばれる
    r2 = E.build_context(lib, query="trigram")
    assert r2["documents"] == 1
    # 上限で切り詰め
    r3 = E.build_context(lib, query="保存則", max_chars=2000)
    assert r3["truncated"] and len(r3["markdown"]) < 2100
    with pytest.raises(ValueError):
        E.build_context(lib)


def test_catalog_csv_has_bom_and_rows(loaded):
    csv_text = E.catalog_csv(loaded)
    assert csv_text.startswith("\ufeffid,title")
    assert csv_text.count("\r\n") == 6
    js = json.loads(E.catalog_json(loaded))
    assert js["format"] == "pdrl-catalog" and len(js["documents"]) == 5
