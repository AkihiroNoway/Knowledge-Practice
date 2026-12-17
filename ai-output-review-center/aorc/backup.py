"""データベースのバックアップと復元。

- バックアップは SQLite のオンラインバックアップAPIで一貫性のあるコピーを作る。
- 復元前・インポート前・削除前には、必ず現在の状態を自動バックアップする。
- ファイル名は厳格なパターンに限定し、パストラバーサルを防ぐ。
"""

import os
import re
import sqlite3
from datetime import datetime

from .db import connect, verify_database_file
from .errors import NotFound, ValidationError

NAME_RE = re.compile(r"^aorc-\d{8}-\d{6}(-\d{1,3})?(-[a-z0-9_]{1,30})?\.db$")


def backup_dir(data_dir):
    path = os.path.join(data_dir, "backups")
    os.makedirs(path, exist_ok=True)
    return path


def _safe_reason(reason):
    reason = re.sub(r"[^a-z0-9_]", "_", (reason or "manual").lower())[:30]
    return reason or "manual"


def _new_name(directory, reason):
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    base = f"aorc-{stamp}-{_safe_reason(reason)}.db"
    if not os.path.exists(os.path.join(directory, base)):
        return base
    for i in range(1, 1000):
        name = f"aorc-{stamp}-{i}-{_safe_reason(reason)}.db"
        if not os.path.exists(os.path.join(directory, name)):
            return name
    raise ValidationError("バックアップファイル名を決定できませんでした")


def create_backup(db_path, data_dir, reason="manual"):
    directory = backup_dir(data_dir)
    name = _new_name(directory, reason)
    dest_path = os.path.join(directory, name)
    src = connect(db_path)
    try:
        dest = sqlite3.connect(dest_path)
        try:
            src.backup(dest)
        finally:
            dest.close()
    finally:
        src.close()
    return describe(directory, name)


def describe(directory, name):
    path = os.path.join(directory, name)
    st = os.stat(path)
    m = re.match(r"^aorc-\d{8}-\d{6}(?:-\d{1,3})?-?([a-z0-9_]*)\.db$", name)
    return {
        "name": name,
        "size": st.st_size,
        "modified": datetime.fromtimestamp(st.st_mtime).astimezone().replace(microsecond=0).isoformat(),
        "reason": m.group(1) if m else "",
    }


def list_backups(data_dir):
    directory = backup_dir(data_dir)
    items = [describe(directory, n) for n in os.listdir(directory) if NAME_RE.match(n)]
    return sorted(items, key=lambda x: x["name"], reverse=True)


def resolve(data_dir, name):
    if not isinstance(name, str) or not NAME_RE.match(name):
        raise ValidationError("バックアップ名が不正です")
    path = os.path.join(backup_dir(data_dir), name)
    if not os.path.isfile(path):
        raise NotFound("バックアップが見つかりません")
    return path


def restore_backup(db_path, data_dir, name):
    """指定バックアップで現在のDBを置き換える。事前に現在の状態を自動バックアップする。"""
    src_path = resolve(data_dir, name)
    ok, msg = verify_database_file(src_path)
    if not ok:
        raise ValidationError(f"このバックアップは復元できません: {msg}")
    safety = create_backup(db_path, data_dir, reason="before_restore")
    src = sqlite3.connect(f"file:{src_path}?mode=ro", uri=True)
    try:
        dest = connect(db_path)
        try:
            src.backup(dest)
        finally:
            dest.close()
    finally:
        src.close()
    return {"restored": name, "safety_backup": safety["name"]}


def save_uploaded_backup(data_dir, raw_bytes):
    """アップロードされたDBファイルを検証し、バックアップ一覧に追加する(この時点では復元しない)。"""
    if not raw_bytes:
        raise ValidationError("ファイルが空です")
    directory = backup_dir(data_dir)
    name = _new_name(directory, "uploaded")
    path = os.path.join(directory, name)
    tmp = path + ".tmp"
    with open(tmp, "wb") as f:
        f.write(raw_bytes)
    ok, msg = verify_database_file(tmp)
    if not ok:
        os.remove(tmp)
        raise ValidationError(f"アップロードされたファイルは利用できません: {msg}")
    os.replace(tmp, path)
    return describe(directory, name)
