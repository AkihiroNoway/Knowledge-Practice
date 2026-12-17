"""バックアップと復元。

バックアップ: SQLite のオンラインバックアップAPIで DB を複製し、メタ情報と共にZIP化する。
復元: ZIPを安全に解析 → DBの整合性・形式を確認 → 現在のデータを自動バックアップ → 置き換え。
"""

from __future__ import annotations

import json
import os
import sqlite3
import tempfile
from datetime import datetime

from . import __version__
from .store import SCHEMA_VERSION, Store, StoreError, now
from .zipsafe import Limits, analyze_zip, build_zip

META_NAME = "aisam-backup.json"
DB_NAME = "aisam.db"


def _db_bytes(store: Store) -> bytes:
    fd, tmp = tempfile.mkstemp(suffix=".db")
    os.close(fd)
    try:
        dst = sqlite3.connect(tmp)
        with store.lock:
            store.conn.commit()
            store.conn.backup(dst)
        dst.close()
        with open(tmp, "rb") as f:
            return f.read()
    finally:
        os.remove(tmp)


def create_backup(store: Store, backup_dir: str, label="manual") -> dict:
    os.makedirs(backup_dir, exist_ok=True)
    db = _db_bytes(store)
    meta = {"app": "AI Skills & Agent Manager", "app_version": __version__, "schema_version": SCHEMA_VERSION,
            "created_at": now(), "label": label, "stats": store.stats()}
    data = build_zip({META_NAME: json.dumps(meta, ensure_ascii=False, indent=2), DB_NAME: db})
    ts = datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    safe_label = "".join(c for c in label if c.isalnum() or c in "-_")[:30] or "backup"
    fname = f"aisam-backup-{ts}-{safe_label}.zip"
    path = os.path.join(backup_dir, fname)
    with open(path, "wb") as f:
        f.write(data)
    with store.lock:
        store._audit("backup.create", None, {"file": fname, "label": label})
        store.conn.commit()
    return {"filename": fname, "path": path, "size": len(data), "meta": meta}


def list_backups(backup_dir: str):
    if not os.path.isdir(backup_dir):
        return []
    out = []
    for fn in sorted(os.listdir(backup_dir), reverse=True):
        if fn.startswith("aisam-backup-") and fn.endswith(".zip"):
            p = os.path.join(backup_dir, fn)
            out.append({"filename": fn, "size": os.path.getsize(p),
                        "modified": datetime.fromtimestamp(os.path.getmtime(p)).isoformat(timespec="seconds")})
    return out


def read_backup_file(backup_dir: str, filename: str) -> bytes:
    if os.path.basename(filename) != filename or not filename.startswith("aisam-backup-") or not filename.endswith(".zip"):
        raise StoreError("バックアップファイル名が不正です。")
    p = os.path.join(backup_dir, filename)
    if not os.path.isfile(p):
        raise StoreError("バックアップファイルが見つかりません。", 404)
    with open(p, "rb") as f:
        return f.read()


def validate_backup(data: bytes):
    rep = analyze_zip(data, Limits(max_zip_bytes=500 * 1024 * 1024, max_total_uncompressed=2 * 1024 ** 3,
                                   max_file_uncompressed=2 * 1024 ** 3, max_ratio=1000), strip_common_root=False)
    if not rep.ok:
        raise StoreError("バックアップZIPが安全でないか破損しています: " + "; ".join(i.message for i in rep.issues if i.level == "error"))
    if META_NAME not in rep.files or DB_NAME not in rep.files:
        raise StoreError("このアプリのバックアップファイルではありません。")
    try:
        meta = json.loads(rep.files[META_NAME].decode("utf-8"))
    except Exception as e:  # noqa: BLE001
        raise StoreError(f"バックアップのメタ情報を読めません: {e}")
    if int(meta.get("schema_version", 0)) > SCHEMA_VERSION:
        raise StoreError("このバックアップは新しい版のアプリで作成されています。")
    fd, tmp = tempfile.mkstemp(suffix=".db")
    os.close(fd)
    try:
        with open(tmp, "wb") as f:
            f.write(rep.files[DB_NAME])
        c = sqlite3.connect(tmp)
        try:
            ok = c.execute("PRAGMA integrity_check").fetchone()[0]
            if ok != "ok":
                raise StoreError("バックアップのデータベースが破損しています。")
            tables = {r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            for t in ("packages", "versions", "blobs", "scenarios", "runs", "results"):
                if t not in tables:
                    raise StoreError(f"バックアップに必要な表 {t} がありません。")
        except sqlite3.DatabaseError as e:
            raise StoreError(f"バックアップのデータベースを読めません: {e}")
        finally:
            c.close()
    except Exception:
        os.remove(tmp)
        raise
    return meta, tmp


def restore_backup(store: Store, data: bytes, backup_dir: str) -> dict:
    meta, tmp = validate_backup(data)
    try:
        safety = create_backup(store, backup_dir, label="before-restore")
        src = sqlite3.connect(tmp)
        with store.lock:
            store.conn.commit()
            src.backup(store.conn)
            store.conn.commit()
            store._audit("backup.restore", None, {"restored_from": meta.get("created_at"), "safety_backup": safety["filename"]})
            store.conn.commit()
        src.close()
    finally:
        os.remove(tmp)
    return {"restored_meta": meta, "safety_backup": safety["filename"], "stats": store.stats()}
