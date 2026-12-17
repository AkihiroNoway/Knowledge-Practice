"""全データのエクスポート・バックアップ・復元.

- バックアップは data/backups/ に新しいファイルとして作成し、既存ファイルは上書きしない
- 復元・一括登録・サンプル削除の前には自動でバックアップを作成する
- APIキー(secrets.json)はバックアップ・エクスポートに含めない
"""

from __future__ import annotations

import json
import re
import sqlite3
from datetime import datetime
from pathlib import Path

from . import __version__
from .db import SCHEMA_VERSION, now_iso

TABLES = ["domains", "questions", "attempts", "review_state", "settings"]
BACKUP_FORMAT = "active-recall-studio/backup"
NAME_RE = re.compile(r"^ars-backup-[0-9]{8}-[0-9]{6}(?:-[0-9]+)?-[a-z0-9_-]{1,40}\.json$")


class BackupError(Exception):
    pass


def dump(conn: sqlite3.Connection, scope: str = "all") -> dict:
    """scope: all=全データ / real=実データのみ / sample=サンプルのみ."""
    data: dict = {
        "format": BACKUP_FORMAT,
        "schema_version": SCHEMA_VERSION,
        "app_version": __version__,
        "created_at": now_iso(),
        "scope": scope,
        "tables": {},
    }
    flag = {"real": 0, "sample": 1}.get(scope)
    for t in TABLES:
        if flag is None or t == "settings":
            rows = conn.execute(f"SELECT * FROM {t}").fetchall()
        elif t == "domains":
            rows = conn.execute(
                "SELECT * FROM domains d WHERE d.is_sample=? OR EXISTS (SELECT 1 FROM questions q WHERE q.domain_id=d.id AND q.is_sample=?)",
                (flag, flag),
            ).fetchall()
        elif t == "questions":
            rows = conn.execute("SELECT * FROM questions WHERE is_sample=?", (flag,)).fetchall()
        else:
            rows = conn.execute(
                f"SELECT t.* FROM {t} t JOIN questions q ON q.id=t.question_id WHERE q.is_sample=?", (flag,)
            ).fetchall()
        data["tables"][t] = [dict(r) for r in rows]
    return data


def backup_dir(data_dir: Path) -> Path:
    d = Path(data_dir) / "backups"
    d.mkdir(parents=True, exist_ok=True)
    return d


def create_backup(conn: sqlite3.Connection, data_dir: Path, reason: str = "manual") -> dict:
    reason = re.sub(r"[^a-z0-9_-]", "", (reason or "manual").lower())[:40] or "manual"
    d = backup_dir(data_dir)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    name = f"ars-backup-{stamp}-{reason}.json"
    n = 1
    while (d / name).exists():  # 既存ファイルは決して上書きしない
        n += 1
        name = f"ars-backup-{stamp}-{n}-{reason}.json"
    payload = json.dumps(dump(conn), ensure_ascii=False, indent=1)
    path = d / name
    with open(path, "x", encoding="utf-8") as f:
        f.write(payload)
    return describe(path)


def describe(path: Path) -> dict:
    st = path.stat()
    return {"name": path.name, "size": st.st_size, "modified": datetime.fromtimestamp(st.st_mtime).isoformat(timespec="seconds")}


def list_backups(data_dir: Path) -> list[dict]:
    d = backup_dir(data_dir)
    files = [p for p in d.iterdir() if p.is_file() and NAME_RE.match(p.name)]
    return [describe(p) for p in sorted(files, key=lambda p: p.name, reverse=True)]


def read_backup(data_dir: Path, name: str) -> dict:
    if not NAME_RE.match(name or ""):
        raise BackupError("バックアップ名が不正です。")
    path = backup_dir(data_dir) / name
    if not path.is_file():
        raise BackupError("バックアップが見つかりません。")
    return json.loads(path.read_text(encoding="utf-8"))


def validate_dump(data: object) -> dict:
    if not isinstance(data, dict) or data.get("format") != BACKUP_FORMAT:
        raise BackupError("Active Recall Studio のバックアップ形式ではありません。")
    sv = data.get("schema_version")
    if not isinstance(sv, int) or sv > SCHEMA_VERSION or sv < 1:
        raise BackupError(f"対応していないスキーマ版です({sv})。")
    tables = data.get("tables")
    if not isinstance(tables, dict) or not all(isinstance(tables.get(t, []), list) for t in TABLES):
        raise BackupError("バックアップの tables が不正です。")
    if data.get("scope", "all") != "all":
        raise BackupError("復元には全データのバックアップ(scope=all)が必要です。部分エクスポートは一括登録をご利用ください。")
    return data


def restore(conn: sqlite3.Connection, data: dict) -> dict:
    """全データを置き換える. 呼び出し側で事前バックアップを作成すること."""
    validate_dump(data)
    cols = {t: [r["name"] for r in conn.execute(f"PRAGMA table_info({t})")] for t in TABLES}
    counts = {}
    try:
        conn.execute("BEGIN")
        conn.execute("PRAGMA defer_foreign_keys = ON")
        for t in reversed(TABLES):
            conn.execute(f"DELETE FROM {t}")
        for t in TABLES:
            rows = data["tables"].get(t, [])
            for r in rows:
                if not isinstance(r, dict):
                    raise BackupError(f"{t} の行データが不正です。")
                keys = [k for k in r if k in cols[t]]
                conn.execute(
                    f"INSERT INTO {t}({', '.join(keys)}) VALUES ({', '.join('?' * len(keys))})",
                    [r[k] for k in keys],
                )
            counts[t] = len(rows)
        conn.execute("COMMIT")
    except Exception as e:
        conn.execute("ROLLBACK")
        if isinstance(e, BackupError):
            raise
        raise BackupError(f"復元に失敗したため、変更を取り消しました: {e}") from e
    return counts
