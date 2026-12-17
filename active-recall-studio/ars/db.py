"""SQLite 接続とスキーマ移行."""

from __future__ import annotations

import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

SCHEMA_VERSION = 1

MIGRATIONS: dict[int, str] = {
    1: """
    CREATE TABLE domains (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        description TEXT NOT NULL DEFAULT '',
        sort_order INTEGER NOT NULL DEFAULT 0,
        is_sample INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    CREATE TABLE questions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        domain_id INTEGER NOT NULL REFERENCES domains(id),
        qtype TEXT NOT NULL,
        title TEXT NOT NULL,
        prompt TEXT NOT NULL,
        figure_text TEXT NOT NULL DEFAULT '',
        figure_image TEXT NOT NULL DEFAULT '',
        model_answer TEXT NOT NULL,
        key_points TEXT NOT NULL DEFAULT '[]',
        misconceptions TEXT NOT NULL DEFAULT '[]',
        related TEXT NOT NULL DEFAULT '',
        concept TEXT NOT NULL DEFAULT '',
        prerequisites TEXT NOT NULL DEFAULT '[]',
        tags TEXT NOT NULL DEFAULT '[]',
        difficulty INTEGER NOT NULL DEFAULT 2,
        answer_value REAL,
        tolerance REAL,
        unit TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT '',
        is_sample INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    CREATE INDEX idx_questions_domain ON questions(domain_id);
    CREATE INDEX idx_questions_concept ON questions(concept);
    CREATE TABLE attempts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        question_id INTEGER NOT NULL REFERENCES questions(id),
        answer TEXT NOT NULL DEFAULT '',
        explanation TEXT NOT NULL DEFAULT '',
        duration_sec INTEGER,
        auto_eval TEXT,
        self_score INTEGER,
        checked_points TEXT NOT NULL DEFAULT '[]',
        confidence INTEGER,
        reflection TEXT NOT NULL DEFAULT '',
        review_before TEXT,
        ai_eval TEXT,
        created_at TEXT NOT NULL,
        rated_at TEXT
    );
    CREATE INDEX idx_attempts_question ON attempts(question_id);
    CREATE TABLE review_state (
        question_id INTEGER PRIMARY KEY REFERENCES questions(id),
        ease REAL NOT NULL DEFAULT 2.5,
        interval_days REAL NOT NULL DEFAULT 0,
        reps INTEGER NOT NULL DEFAULT 0,
        lapses INTEGER NOT NULL DEFAULT 0,
        mastery REAL NOT NULL DEFAULT 0,
        last_score INTEGER,
        due_at TEXT,
        last_attempt_at TEXT
    );
    CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );
    """,
}


def now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def connect(path: str | Path) -> sqlite3.Connection:
    conn = sqlite3.connect(str(path), timeout=10, isolation_level=None, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 10000")
    return conn


def current_version(conn: sqlite3.Connection) -> int:
    conn.execute("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)")
    row = conn.execute("SELECT MAX(version) AS v FROM schema_version").fetchone()
    return int(row["v"] or 0)


def migrate(conn: sqlite3.Connection) -> int:
    """未適用の移行を順に適用する。データを削除する移行は行わない."""
    version = current_version(conn)
    if version > SCHEMA_VERSION:
        raise RuntimeError(
            f"データベースのスキーマ版({version})がアプリの対応版({SCHEMA_VERSION})より新しいため開けません。"
        )
    for v in range(version + 1, SCHEMA_VERSION + 1):
        conn.executescript("BEGIN;" + MIGRATIONS[v] + f"INSERT INTO schema_version(version) VALUES ({v});COMMIT;")
    return SCHEMA_VERSION


def init_db(path: str | Path) -> None:
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    conn = connect(path)
    try:
        migrate(conn)
    finally:
        conn.close()


@contextmanager
def transaction(conn: sqlite3.Connection):
    """複数の更新を1つのトランザクションにまとめる. 例外時はすべて取り消す."""
    if conn.in_transaction:
        yield conn
        return
    conn.execute("BEGIN IMMEDIATE")
    try:
        yield conn
    except BaseException:
        conn.execute("ROLLBACK")
        raise
    else:
        conn.execute("COMMIT")
