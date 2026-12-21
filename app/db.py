"""SQLite 接続、スキーマ移行(マイグレーション)、バックアップ/復元。"""
from __future__ import annotations

import re
import shutil
import sqlite3
from datetime import datetime, timedelta
from pathlib import Path

from .resource import now_iso

COMMON_DDL = """
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    uid TEXT NOT NULL UNIQUE,
    is_sample INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
"""

BACKUP_NAME_RE = re.compile(r"^kc-\d{8}-\d{6}(-\d+)?-(manual|auto|pre-restore|pre-import|pre-migration|pre-sample)\.db$")


def connect(db_path: Path) -> sqlite3.Connection:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path), timeout=10, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA busy_timeout = 10000")
    return conn


class Transaction:
    """with Transaction(conn): ... で BEGIN/COMMIT/ROLLBACK を行う。"""

    def __init__(self, conn: sqlite3.Connection):
        self.conn = conn

    def __enter__(self):
        self.conn.execute("BEGIN IMMEDIATE")
        return self.conn

    def __exit__(self, exc_type, exc, tb):
        if exc_type is None:
            self.conn.execute("COMMIT")
        else:
            self.conn.execute("ROLLBACK")
        return False


def ensure_migration_table(conn: sqlite3.Connection):
    conn.execute(
        """CREATE TABLE IF NOT EXISTS schema_migrations (
            module TEXT NOT NULL,
            version INTEGER NOT NULL,
            applied_at TEXT NOT NULL,
            PRIMARY KEY (module, version)
        )"""
    )
    conn.execute(
        """CREATE TABLE IF NOT EXISTS app_meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        )"""
    )


def pending_migrations(conn: sqlite3.Connection, migrations: list[tuple[str, int, str]]):
    ensure_migration_table(conn)
    applied = {(r["module"], r["version"]) for r in conn.execute("SELECT module, version FROM schema_migrations")}
    return [m for m in migrations if (m[0], m[1]) not in applied]


def apply_migrations(conn: sqlite3.Connection, migrations: list[tuple[str, int, str]]) -> int:
    todo = pending_migrations(conn, migrations)
    for module, version, sql in todo:
        with Transaction(conn):
            for stmt in [s.strip() for s in sql.split(";") if s.strip()]:
                conn.execute(stmt)
            conn.execute(
                "INSERT INTO schema_migrations (module, version, applied_at) VALUES (?, ?, ?)",
                (module, version, now_iso()),
            )
    return len(todo)


def schema_versions(conn: sqlite3.Connection) -> dict[str, int]:
    rows = conn.execute("SELECT module, MAX(version) AS v FROM schema_migrations GROUP BY module").fetchall()
    return {r["module"]: r["v"] for r in rows}


# ---------------------------------------------------------------- バックアップ


def _backup_name(kind: str, backup_dir: Path) -> str:
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    name = f"kc-{stamp}-{kind}.db"
    n = 1
    while (backup_dir / name).exists():
        name = f"kc-{stamp}-{n}-{kind}.db"
        n += 1
    return name


def create_backup(db_path: Path, backup_dir: Path, kind: str = "manual") -> Path:
    """SQLite のオンラインバックアップ API で整合性のある複製を作る。"""
    backup_dir.mkdir(parents=True, exist_ok=True)
    target = backup_dir / _backup_name(kind, backup_dir)
    src = sqlite3.connect(str(db_path))
    try:
        dst = sqlite3.connect(str(target))
        try:
            src.backup(dst)
        finally:
            dst.close()
    finally:
        src.close()
    return target


def list_backups(backup_dir: Path) -> list[dict]:
    if not backup_dir.is_dir():
        return []
    items = []
    for p in sorted(backup_dir.glob("kc-*.db"), key=lambda x: x.stat().st_mtime, reverse=True):
        if not BACKUP_NAME_RE.match(p.name):
            continue
        st = p.stat()
        kind = BACKUP_NAME_RE.match(p.name).group(2)
        items.append({
            "name": p.name, "size": st.st_size, "kind": kind,
            "created_at": datetime.fromtimestamp(st.st_mtime).astimezone().isoformat(timespec="seconds"),
        })
    return items


def resolve_backup(backup_dir: Path, name: str) -> Path:
    if not BACKUP_NAME_RE.match(name or ""):
        raise ValueError("バックアップ名が不正です。")
    path = backup_dir / name
    if not path.is_file():
        raise FileNotFoundError(name)
    return path


def verify_backup(path: Path) -> None:
    conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    try:
        result = conn.execute("PRAGMA integrity_check").fetchone()[0]
        if result != "ok":
            raise ValueError(f"バックアップファイルの整合性検査に失敗しました: {result}")
        has = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'"
        ).fetchone()
        if not has:
            raise ValueError("このファイルは Knowledge Cockpit のデータベースではありません。")
    except sqlite3.DatabaseError as exc:
        raise ValueError(f"バックアップファイルを読み込めません: {exc}") from exc
    finally:
        conn.close()


def restore_backup(db_path: Path, backup_dir: Path, name: str) -> dict:
    """復元前に現在の DB を pre-restore として必ず退避してから復元する。"""
    source = resolve_backup(backup_dir, name)
    verify_backup(source)
    safety = create_backup(db_path, backup_dir, "pre-restore")
    src = sqlite3.connect(str(source))
    try:
        dst = sqlite3.connect(str(db_path))
        try:
            src.backup(dst)
        finally:
            dst.close()
    finally:
        src.close()
    return {"restored": name, "safety_backup": safety.name}


def auto_backup(db_path: Path, backup_dir: Path, keep: int, interval_hours: int) -> Path | None:
    """前回の自動バックアップから一定時間経過していれば自動バックアップを作成する。
    削除対象は自動バックアップ(-auto.db)のうち保持数を超えた古いもののみ。手動バックアップは削除しない。"""
    if not db_path.exists():
        return None
    autos = sorted(backup_dir.glob("kc-*-auto.db")) if backup_dir.is_dir() else []
    if autos:
        last = datetime.fromtimestamp(autos[-1].stat().st_mtime)
        if datetime.now() - last < timedelta(hours=interval_hours):
            return None
    path = create_backup(db_path, backup_dir, "auto")
    autos = sorted(backup_dir.glob("kc-*-auto.db"))
    if keep > 0 and len(autos) > keep:
        for old in autos[: len(autos) - keep]:
            old.unlink()
    return path


def copy_file_safely(src: Path, dst: Path):
    """既存ファイルを上書きしないコピー。"""
    if dst.exists():
        raise FileExistsError(dst)
    shutil.copy2(src, dst)
