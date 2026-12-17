"""SQLite 接続とスキーマ管理。"""
from __future__ import annotations

import sqlite3
from pathlib import Path

from .constants import SCHEMA_VERSION

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta(
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS projects(
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    code          TEXT NOT NULL UNIQUE,
    name          TEXT NOT NULL,
    customer      TEXT NOT NULL DEFAULT '',
    description   TEXT NOT NULL DEFAULT '',
    total_minutes INTEGER,
    days          REAL,
    is_sample     INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS id_counters(
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    type       TEXT NOT NULL,
    next_no    INTEGER NOT NULL,
    PRIMARY KEY(project_id, type)
);
CREATE TABLE IF NOT EXISTS items(
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    uid         TEXT NOT NULL UNIQUE,
    type        TEXT NOT NULL,
    title       TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status      TEXT NOT NULL DEFAULT '下書き',
    progress    TEXT NOT NULL DEFAULT '未着手',
    priority    TEXT NOT NULL DEFAULT '中',
    owner       TEXT NOT NULL DEFAULT '',
    minutes     INTEGER,
    tags        TEXT NOT NULL DEFAULT '',
    attrs       TEXT NOT NULL DEFAULT '{}',
    version     INTEGER NOT NULL DEFAULT 1,
    deleted     INTEGER NOT NULL DEFAULT 0,
    approved_by TEXT,
    approved_at TEXT,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_items_project ON items(project_id, type);
CREATE TABLE IF NOT EXISTS links(
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    source_id  INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    target_id  INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    kind       TEXT NOT NULL,
    note       TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    UNIQUE(source_id, target_id)
);
CREATE INDEX IF NOT EXISTS idx_links_project ON links(project_id);
CREATE TABLE IF NOT EXISTS history(
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    entity     TEXT NOT NULL,
    entity_id  INTEGER,
    uid        TEXT NOT NULL DEFAULT '',
    action     TEXT NOT NULL,
    actor      TEXT NOT NULL DEFAULT '',
    comment    TEXT NOT NULL DEFAULT '',
    before     TEXT,
    after      TEXT,
    diff       TEXT,
    at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_history_project ON history(project_id, id);
CREATE INDEX IF NOT EXISTS idx_history_entity ON history(entity, entity_id);
CREATE TABLE IF NOT EXISTS baselines(
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    note       TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    snapshot   TEXT NOT NULL
);
"""


def connect(path: str | Path) -> sqlite3.Connection:
    """DB に接続し、スキーマを用意する。"""
    if str(path) != ":memory:":
        Path(path).parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), check_same_thread=False, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    if str(path) != ":memory:":
        conn.execute("PRAGMA journal_mode = WAL")
        conn.execute("PRAGMA synchronous = NORMAL")
    init_schema(conn)
    return conn


def init_schema(conn: sqlite3.Connection) -> None:
    conn.executescript(SCHEMA)
    row = conn.execute("SELECT value FROM meta WHERE key='schema_version'").fetchone()
    if row is None:
        conn.execute("INSERT INTO meta(key, value) VALUES('schema_version', ?)", (str(SCHEMA_VERSION),))
    elif int(row["value"]) > SCHEMA_VERSION:
        raise RuntimeError(
            f"データベースのスキーマ版({row['value']})がアプリ({SCHEMA_VERSION})より新しいため開けません。"
        )
    # 将来の移行処理は int(row['value']) < SCHEMA_VERSION の分岐に追加する。
