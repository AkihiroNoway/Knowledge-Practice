"""SQLite 接続とスキーマ管理。

スキーマはバージョン番号(PRAGMA user_version)で管理し、
起動時に不足分のマイグレーションを順に適用する。
"""
from __future__ import annotations

import os
import sqlite3
import threading
from contextlib import contextmanager

SCHEMA_VERSION = 1

SCHEMA_V1 = """
CREATE TABLE IF NOT EXISTS exams (
    code        TEXT PRIMARY KEY,          -- IP, FE, AP, PYB
    name        TEXT NOT NULL,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    note        TEXT NOT NULL DEFAULT ''
);

-- 試験区分ごとの試験形式(模擬試験編成の既定値に使用)
CREATE TABLE IF NOT EXISTS exam_sections (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    exam_code       TEXT NOT NULL REFERENCES exams(code),
    name            TEXT NOT NULL,          -- 科目A など
    question_count  INTEGER NOT NULL,
    time_limit_min  INTEGER NOT NULL,
    choice_count    INTEGER NOT NULL DEFAULT 4,
    pass_note       TEXT NOT NULL DEFAULT '',
    source          TEXT NOT NULL DEFAULT '',
    UNIQUE (exam_code, name)
);

-- 出題範囲(シラバス項目)。公開された出題範囲に基づく。
CREATE TABLE IF NOT EXISTS syllabus_items (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    exam_code   TEXT NOT NULL REFERENCES exams(code),
    field       TEXT NOT NULL,              -- 分野(テクノロジ系 等)
    major       TEXT NOT NULL DEFAULT '',   -- 大分類
    code        TEXT NOT NULL,              -- 中分類番号など
    title       TEXT NOT NULL,              -- 中分類名
    source      TEXT NOT NULL DEFAULT '',   -- 根拠資料と版
    sort_order  INTEGER NOT NULL DEFAULT 0,
    UNIQUE (exam_code, code)
);

CREATE TABLE IF NOT EXISTS questions (
    id                    INTEGER PRIMARY KEY AUTOINCREMENT,
    public_id             TEXT NOT NULL UNIQUE,     -- Q-IP-000001 / SMP-IP-0001
    exam_code             TEXT NOT NULL REFERENCES exams(code),
    syllabus_item_id      INTEGER REFERENCES syllabus_items(id),
    syllabus_detail       TEXT NOT NULL DEFAULT '', -- 小分類・用語例など
    learning_objective    TEXT NOT NULL DEFAULT '',
    stem                  TEXT NOT NULL DEFAULT '',
    choices_json          TEXT NOT NULL DEFAULT '[]', -- [{label,text,is_correct,rationale}]
    explanation           TEXT NOT NULL DEFAULT '',
    estimated_difficulty  INTEGER,                    -- 作問時の推定 1..5
    prerequisites         TEXT NOT NULL DEFAULT '',
    author                TEXT NOT NULL DEFAULT '',
    review_status         TEXT NOT NULL DEFAULT 'draft',
    review_comment        TEXT NOT NULL DEFAULT '',
    reviewer              TEXT NOT NULL DEFAULT '',
    originality_basis     TEXT NOT NULL DEFAULT '',   -- 作問根拠(出題範囲・公式資料)
    originality_declared  INTEGER NOT NULL DEFAULT 0, -- オリジナル作問の宣言
    tags                  TEXT NOT NULL DEFAULT '',
    is_sample             INTEGER NOT NULL DEFAULT 0,
    revision              INTEGER NOT NULL DEFAULT 1,
    created_at            TEXT NOT NULL,
    updated_at            TEXT NOT NULL,
    deleted_at            TEXT
);
CREATE INDEX IF NOT EXISTS idx_questions_exam ON questions(exam_code);
CREATE INDEX IF NOT EXISTS idx_questions_status ON questions(review_status);

CREATE TABLE IF NOT EXISTS question_revisions (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    question_id   INTEGER NOT NULL REFERENCES questions(id),
    revision      INTEGER NOT NULL,
    snapshot_json TEXT NOT NULL,
    changed_at    TEXT NOT NULL,
    change_note   TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_rev_q ON question_revisions(question_id);

CREATE TABLE IF NOT EXISTS review_logs (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    question_id  INTEGER NOT NULL REFERENCES questions(id),
    from_status  TEXT NOT NULL,
    to_status    TEXT NOT NULL,
    reviewer     TEXT NOT NULL DEFAULT '',
    comment      TEXT NOT NULL DEFAULT '',
    created_at   TEXT NOT NULL
);

-- 模擬試験(編成結果)
CREATE TABLE IF NOT EXISTS mock_exams (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    title           TEXT NOT NULL,
    exam_code       TEXT NOT NULL,
    time_limit_min  INTEGER NOT NULL,
    conditions_json TEXT NOT NULL DEFAULT '{}',
    report_json     TEXT NOT NULL DEFAULT '{}',
    is_sample       INTEGER NOT NULL DEFAULT 0,
    created_at      TEXT NOT NULL,
    deleted_at      TEXT
);

CREATE TABLE IF NOT EXISTS mock_exam_items (
    mock_exam_id  INTEGER NOT NULL REFERENCES mock_exams(id),
    position      INTEGER NOT NULL,
    question_id   INTEGER NOT NULL REFERENCES questions(id),
    revision      INTEGER NOT NULL,
    PRIMARY KEY (mock_exam_id, position)
);

-- 受験記録(アプリ内受験)
CREATE TABLE IF NOT EXISTS attempts (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    mock_exam_id  INTEGER NOT NULL REFERENCES mock_exams(id),
    taker_label   TEXT NOT NULL DEFAULT '',   -- 仮名・受験者番号(実名非推奨)
    started_at    TEXT NOT NULL,
    finished_at   TEXT,
    score         INTEGER,
    total         INTEGER,
    is_sample     INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS responses (
    attempt_id      INTEGER NOT NULL REFERENCES attempts(id),
    question_id     INTEGER NOT NULL REFERENCES questions(id),
    selected_label  TEXT,
    is_correct      INTEGER NOT NULL,
    PRIMARY KEY (attempt_id, question_id)
);

-- 外部(紙・研修など)で実施した結果の集計取込
CREATE TABLE IF NOT EXISTS result_imports (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    question_id    INTEGER NOT NULL REFERENCES questions(id),
    administered_on TEXT NOT NULL DEFAULT '',
    context        TEXT NOT NULL DEFAULT '',
    n_total        INTEGER NOT NULL,
    n_correct      INTEGER NOT NULL,
    choice_counts_json TEXT NOT NULL DEFAULT '{}',
    is_sample      INTEGER NOT NULL DEFAULT 0,
    created_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
    key    TEXT PRIMARY KEY,
    value  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    action      TEXT NOT NULL,
    detail      TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL
);
"""

MIGRATIONS = {1: SCHEMA_V1}


class Database:
    """スレッドセーフな単一ファイル SQLite ラッパー。"""

    def __init__(self, path: str):
        self.path = path
        self._lock = threading.RLock()
        d = os.path.dirname(os.path.abspath(path))
        os.makedirs(d, exist_ok=True)
        self._conn = self._connect()
        self.migrate()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.path, check_same_thread=False, isolation_level=None)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA journal_mode = WAL")
        conn.execute("PRAGMA synchronous = NORMAL")
        return conn

    def migrate(self) -> None:
        with self._lock:
            cur = self._conn.execute("PRAGMA user_version").fetchone()[0]
            for v in range(cur + 1, SCHEMA_VERSION + 1):
                self._conn.executescript("BEGIN;" + MIGRATIONS[v] + f"PRAGMA user_version={v};COMMIT;")

    @contextmanager
    def tx(self):
        """トランザクション。例外時はロールバックする。"""
        with self._lock:
            self._conn.execute("BEGIN IMMEDIATE")
            try:
                yield self._conn
            except BaseException:
                self._conn.execute("ROLLBACK")
                raise
            else:
                self._conn.execute("COMMIT")

    def query(self, sql: str, params=()) -> list[sqlite3.Row]:
        with self._lock:
            return self._conn.execute(sql, params).fetchall()

    def one(self, sql: str, params=()):
        with self._lock:
            return self._conn.execute(sql, params).fetchone()

    def execute(self, sql: str, params=()):
        with self._lock:
            return self._conn.execute(sql, params)

    def backup_to(self, dest_path: str) -> None:
        """オンラインバックアップ API で整合性のある複製を作る。"""
        with self._lock:
            dst = sqlite3.connect(dest_path)
            try:
                self._conn.backup(dst)
            finally:
                dst.close()

    def replace_with(self, src_path: str) -> None:
        """別ファイルの内容で現在の DB を置き換える(呼出側で事前バックアップ必須)。"""
        with self._lock:
            src = sqlite3.connect(src_path)
            try:
                src.backup(self._conn)
            finally:
                src.close()
            self.migrate()

    def close(self) -> None:
        with self._lock:
            self._conn.close()
