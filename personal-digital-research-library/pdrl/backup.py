"""バックアップと復元。

バックアップ (ZIP) の内容:
- library.db    : SQLite オンラインバックアップAPIで取得した一貫性のある複製
- manifest.json : 作成日時、アプリ版、スキーマ版、件数、DBのSHA-256
- catalog.json  : 書誌・タグ・メモ・重要箇所・引用の可読エクスポート (DBが壊れても再利用できるように)
- derived/ocr/* : (任意) OCR派生PDF
原本PDFは含めない (容量と著作権の観点から)。

復元時は必ず「復元前の自動バックアップ」を作成してから置き換える。
"""

from __future__ import annotations

import datetime as _dt
import hashlib
import json
import os
import re
import sqlite3
import tempfile
import zipfile
from pathlib import Path

from . import __version__
from . import db as dbmod

NAME_RE = re.compile(r"^pdrl-backup-[0-9]{8}-[0-9]{6}(-[0-9]+)?\.zip$")


def _sha(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def catalog(lib) -> dict:
    docs = lib._q(
        """SELECT id, file_path, file_name, sha256, page_count, title, author, isbn, publisher, pub_year,
                  classification, reading_status, current_page, started_on, finished_on, rating, memo,
                  is_sample, ocr_status, created_at, updated_at FROM documents ORDER BY id"""
    )
    tags = lib._q(
        "SELECT dt.doc_id, t.name FROM document_tags dt JOIN tags t ON t.id=dt.tag_id ORDER BY dt.doc_id, t.name"
    )
    tmap: dict[int, list[str]] = {}
    for t in tags:
        tmap.setdefault(t["doc_id"], []).append(t["name"])
    for d in docs:
        d["tags"] = tmap.get(d["id"], [])
    return {
        "format": "pdrl-catalog",
        "version": 1,
        "exported_at": _dt.datetime.now().isoformat(timespec="seconds"),
        "documents": docs,
        "highlights": lib._q("SELECT * FROM highlights ORDER BY id"),
        "quotes": lib._q("SELECT * FROM quotes ORDER BY id"),
        "links": lib._q("SELECT * FROM links ORDER BY id"),
        "folders": lib._q("SELECT * FROM folders ORDER BY id"),
    }


def create_backup(lib, note: str = "", include_ocr: bool = False) -> dict:
    lib.paths.backups.mkdir(parents=True, exist_ok=True)
    stamp = _dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    name = f"pdrl-backup-{stamp}.zip"
    n = 1
    while (lib.paths.backups / name).exists():
        n += 1
        name = f"pdrl-backup-{stamp}-{n}.zip"
    target = lib.paths.backups / name
    with tempfile.TemporaryDirectory(dir=lib.paths.data_dir) as td:
        snap = Path(td) / "library.db"
        with lib.lock:
            dest = sqlite3.connect(str(snap))
            lib.conn.commit()
            lib.conn.backup(dest)
            dest.close()
            cat = catalog(lib)
            stats = lib.stats()
        manifest = {
            "format": "pdrl-backup",
            "app_version": __version__,
            "schema_version": dbmod.SCHEMA_VERSION,
            "created_at": _dt.datetime.now().isoformat(timespec="seconds"),
            "note": (note or "")[:500],
            "db_sha256": _sha(snap),
            "include_ocr": bool(include_ocr),
            "counts": {k: stats.get(k) for k in ("documents", "pages", "quotes", "highlights", "tags", "samples")},
        }
        tmp_zip = target.with_suffix(".tmp")
        with zipfile.ZipFile(tmp_zip, "w", compression=zipfile.ZIP_DEFLATED) as z:
            z.write(snap, "library.db")
            z.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
            z.writestr("catalog.json", json.dumps(cat, ensure_ascii=False, indent=2, default=str))
            if include_ocr and lib.paths.ocr_dir.exists():
                for f in sorted(lib.paths.ocr_dir.glob("*.pdf")):
                    z.write(f, f"derived/ocr/{f.name}")
        os.replace(tmp_zip, target)
    return {"name": name, "size": target.stat().st_size, **manifest}


def list_backups(lib) -> list[dict]:
    out = []
    if not lib.paths.backups.exists():
        return out
    for f in sorted(lib.paths.backups.glob("pdrl-backup-*.zip"), reverse=True):
        info = {"name": f.name, "size": f.stat().st_size}
        try:
            with zipfile.ZipFile(f) as z:
                info.update(json.loads(z.read("manifest.json").decode("utf-8")))
        except Exception as e:
            info["error"] = f"読み取り不可: {e}"
        out.append(info)
    return out


def resolve_backup(lib, name: str) -> Path:
    if not NAME_RE.match(name or ""):
        raise ValueError("バックアップ名が不正です。")
    p = lib.paths.backups / name
    if not p.exists():
        raise FileNotFoundError("バックアップが見つかりません。")
    return p


def verify_backup(path: Path) -> dict:
    """ZIP構造、manifest、DBのハッシュと整合性を検査する。問題があれば ValueError。"""
    try:
        z = zipfile.ZipFile(path)
    except zipfile.BadZipFile:
        raise ValueError("ZIPファイルとして読み取れません。")
    with z:
        names = set(z.namelist())
        if "library.db" not in names or "manifest.json" not in names:
            raise ValueError("PDRLのバックアップ形式ではありません (library.db / manifest.json がありません)。")
        bad = z.testzip()
        if bad:
            raise ValueError(f"ZIP内のファイルが破損しています: {bad}")
        manifest = json.loads(z.read("manifest.json").decode("utf-8"))
        if manifest.get("format") != "pdrl-backup":
            raise ValueError("PDRLのバックアップ形式ではありません。")
        if int(manifest.get("schema_version", 0)) > dbmod.SCHEMA_VERSION:
            raise ValueError("新しい版のアプリで作成されたバックアップです。アプリを更新してください。")
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "library.db"
            with open(p, "wb") as f:
                f.write(z.read("library.db"))
            if manifest.get("db_sha256") and _sha(p) != manifest["db_sha256"]:
                raise ValueError("データベースのハッシュが一致しません (破損の可能性)。")
            c = sqlite3.connect(str(p))
            try:
                res = dbmod.check_integrity(c)
                cnt = c.execute("SELECT COUNT(*) FROM documents").fetchone()[0]
            finally:
                c.close()
            if res != "ok":
                raise ValueError(f"データベースの整合性検査に失敗しました: {res}")
    manifest["verified_documents"] = cnt
    return manifest


def restore_backup(lib, path: Path) -> dict:
    """バックアップから復元する。事前に現在の状態を自動バックアップする。"""
    path = Path(path)
    manifest = verify_backup(path)
    pre = create_backup(lib, note=f"復元前の自動バックアップ (復元元: {path.name})", include_ocr=True)
    with zipfile.ZipFile(path) as z, lib.lock:
        tmp = lib.paths.data_dir / "library.db.restoring"
        with open(tmp, "wb") as f:
            f.write(z.read("library.db"))
        lib.close()
        try:
            for suffix in ("-wal", "-shm"):
                w = Path(str(lib.paths.db) + suffix)
                if w.exists():
                    w.unlink()
            os.replace(tmp, lib.paths.db)
            restored_ocr = 0
            for name in z.namelist():
                if name.startswith("derived/ocr/") and name.endswith(".pdf"):
                    base = Path(name).name
                    if not re.match(r"^[\w.\-]+\.pdf$", base):
                        continue
                    (lib.paths.ocr_dir / base).write_bytes(z.read(name))
                    restored_ocr += 1
        finally:
            lib.reopen()
    return {"restored_from": path.name, "pre_restore_backup": pre["name"], "manifest": manifest,
            "restored_ocr_files": restored_ocr}


def import_backup_file(lib, data: bytes) -> dict:
    """アップロードされたZIPを検査し、バックアップフォルダへ保存する (復元はしない)。"""
    stamp = _dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    name = f"pdrl-backup-{stamp}.zip"
    n = 1
    while (lib.paths.backups / name).exists():
        n += 1
        name = f"pdrl-backup-{stamp}-{n}.zip"
    tmp = lib.paths.backups / (name + ".upload")
    tmp.write_bytes(data)
    try:
        manifest = verify_backup(tmp)
    except Exception:
        tmp.unlink()
        raise
    os.replace(tmp, lib.paths.backups / name)
    return {"name": name, **manifest}
