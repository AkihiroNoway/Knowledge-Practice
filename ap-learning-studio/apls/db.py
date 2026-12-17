"""SQLite スキーマ定義と接続管理。標準ライブラリ sqlite3 のみを使用する。"""
import sqlite3
import threading

from . import syllabus

SCHEMA_VERSION = 1

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT
);

CREATE TABLE IF NOT EXISTS syllabus_nodes (
    id TEXT PRIMARY KEY,
    parent_id TEXT REFERENCES syllabus_nodes(id),
    level TEXT NOT NULL CHECK (level IN ('field','major','middle','minor')),
    code TEXT NOT NULL,
    name TEXT NOT NULL,
    sort_order INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS concepts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    syllabus_id TEXT NOT NULL REFERENCES syllabus_nodes(id),
    summary TEXT NOT NULL DEFAULT '',
    detail TEXT NOT NULL DEFAULT '',
    keywords TEXT NOT NULL DEFAULT '',
    understanding INTEGER NOT NULL DEFAULT 0 CHECK (understanding BETWEEN 0 AND 4),
    my_explanation TEXT NOT NULL DEFAULT '',
    is_sample INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS concept_prereqs (
    concept_id INTEGER NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
    prereq_id INTEGER NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
    PRIMARY KEY (concept_id, prereq_id),
    CHECK (concept_id <> prereq_id)
);

CREATE TABLE IF NOT EXISTS understanding_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    concept_id INTEGER NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
    level INTEGER NOT NULL,
    prev_level INTEGER NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    logged_on TEXT NOT NULL,
    is_sample INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS books (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    author TEXT NOT NULL DEFAULT '',
    publisher TEXT NOT NULL DEFAULT '',
    edition TEXT NOT NULL DEFAULT '',
    total_pages INTEGER,
    owned INTEGER NOT NULL DEFAULT 1,
    note TEXT NOT NULL DEFAULT '',
    is_sample INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS book_sections (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    page_start INTEGER NOT NULL,
    page_end INTEGER NOT NULL,
    syllabus_id TEXT REFERENCES syllabus_nodes(id),
    status TEXT NOT NULL DEFAULT 'unread' CHECK (status IN ('unread','reading','read','reread')),
    in_scope INTEGER NOT NULL DEFAULT 1,
    read_on TEXT,
    note TEXT NOT NULL DEFAULT '',
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_sample INTEGER NOT NULL DEFAULT 0,
    CHECK (page_start >= 1 AND page_end >= page_start)
);

CREATE TABLE IF NOT EXISTS section_concepts (
    section_id INTEGER NOT NULL REFERENCES book_sections(id) ON DELETE CASCADE,
    concept_id INTEGER NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
    PRIMARY KEY (section_id, concept_id)
);

CREATE TABLE IF NOT EXISTS questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    exam_part TEXT NOT NULL CHECK (exam_part IN ('A','B')),
    source TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL,
    syllabus_id TEXT REFERENCES syllabus_nodes(id),
    b_field TEXT,
    stage INTEGER NOT NULL DEFAULT 0 CHECK (stage BETWEEN 0 AND 4),
    memo TEXT NOT NULL DEFAULT '',
    explanation TEXT NOT NULL DEFAULT '',
    book_ref TEXT NOT NULL DEFAULT '',
    is_sample INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS question_concepts (
    question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
    concept_id INTEGER NOT NULL REFERENCES concepts(id) ON DELETE CASCADE,
    PRIMARY KEY (question_id, concept_id)
);

CREATE TABLE IF NOT EXISTS attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
    attempted_on TEXT NOT NULL,
    result TEXT NOT NULL CHECK (result IN ('correct','partial','incorrect')),
    stage_before INTEGER NOT NULL,
    stage_after INTEGER NOT NULL CHECK (stage_after BETWEEN 1 AND 4),
    minutes INTEGER,
    score INTEGER,
    error_cause TEXT,
    note TEXT NOT NULL DEFAULT '',
    is_sample INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS review_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_type TEXT NOT NULL CHECK (item_type IN ('concept','question')),
    item_id INTEGER NOT NULL,
    due_on TEXT NOT NULL,
    interval_days INTEGER NOT NULL DEFAULT 0,
    ease REAL NOT NULL DEFAULT 2.5,
    reps INTEGER NOT NULL DEFAULT 0,
    lapses INTEGER NOT NULL DEFAULT 0,
    last_reviewed_on TEXT,
    last_rating INTEGER,
    is_sample INTEGER NOT NULL DEFAULT 0,
    UNIQUE (item_type, item_id)
);

CREATE TABLE IF NOT EXISTS review_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    review_item_id INTEGER NOT NULL REFERENCES review_items(id) ON DELETE CASCADE,
    reviewed_on TEXT NOT NULL,
    rating INTEGER NOT NULL CHECK (rating BETWEEN 0 AND 3),
    interval_days INTEGER NOT NULL,
    is_sample INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS study_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    studied_on TEXT NOT NULL,
    minutes INTEGER NOT NULL CHECK (minutes BETWEEN 1 AND 1440),
    exam_part TEXT NOT NULL DEFAULT 'A' CHECK (exam_part IN ('A','B','common')),
    activity TEXT NOT NULL DEFAULT 'input' CHECK (activity IN ('input','practice','review','output','other')),
    syllabus_id TEXT REFERENCES syllabus_nodes(id),
    book_id INTEGER REFERENCES books(id) ON DELETE SET NULL,
    note TEXT NOT NULL DEFAULT '',
    is_sample INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS plans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    plan_date TEXT NOT NULL,
    mode TEXT NOT NULL CHECK (mode IN ('full','short','min')),
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','done','skipped')),
    reflection TEXT NOT NULL DEFAULT '',
    is_sample INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_concepts_syllabus ON concepts(syllabus_id);
CREATE INDEX IF NOT EXISTS idx_questions_syllabus ON questions(syllabus_id);
CREATE INDEX IF NOT EXISTS idx_attempts_question ON attempts(question_id);
CREATE INDEX IF NOT EXISTS idx_attempts_date ON attempts(attempted_on);
CREATE INDEX IF NOT EXISTS idx_reviews_due ON review_items(due_on);
CREATE INDEX IF NOT EXISTS idx_sessions_date ON study_sessions(studied_on);
CREATE INDEX IF NOT EXISTS idx_plans_date ON plans(plan_date);
"""

# 利用者データのテーブル (エクスポート・インポート・サンプル削除の対象)。親→子の順。
USER_TABLES = [
    "concepts", "concept_prereqs", "understanding_logs", "books", "book_sections",
    "section_concepts", "questions", "question_concepts", "attempts", "review_items",
    "review_logs", "study_sessions", "plans", "settings",
]


class Database:
    """スレッドセーフな単一接続ラッパー。ローカル単一利用者を前提とする。"""

    def __init__(self, path):
        self.path = str(path)
        self.lock = threading.RLock()
        self.conn = self._connect()
        self.init_schema()

    def _connect(self):
        conn = sqlite3.connect(self.path, check_same_thread=False, isolation_level=None)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        if self.path != ":memory:":
            conn.execute("PRAGMA journal_mode = WAL")
        return conn

    def reopen(self):
        with self.lock:
            try:
                self.conn.close()
            except sqlite3.Error:
                pass
            self.conn = self._connect()
            self.init_schema()

    def close(self):
        with self.lock:
            self.conn.close()

    def init_schema(self):
        with self.lock:
            self.conn.executescript(SCHEMA)
            row = self.conn.execute("SELECT value FROM meta WHERE key='schema_version'").fetchone()
            if row is None:
                self.conn.execute("INSERT INTO meta(key, value) VALUES ('schema_version', ?)", (str(SCHEMA_VERSION),))
            self._seed_syllabus()

    def _seed_syllabus(self):
        rows = syllabus.build_nodes()
        cur = self.conn.execute("SELECT COUNT(*) FROM syllabus_nodes").fetchone()[0]
        ver = self.conn.execute("SELECT value FROM meta WHERE key='syllabus_version'").fetchone()
        if cur == len(rows) and ver and ver[0] == syllabus.SYLLABUS_VERSION:
            return
        self.conn.execute("BEGIN")
        try:
            for r in rows:
                self.conn.execute(
                    "INSERT INTO syllabus_nodes(id, parent_id, level, code, name, sort_order) VALUES (?,?,?,?,?,?) "
                    "ON CONFLICT(id) DO UPDATE SET parent_id=excluded.parent_id, level=excluded.level, "
                    "code=excluded.code, name=excluded.name, sort_order=excluded.sort_order",
                    (r["id"], r["parent_id"], r["level"], r["code"], r["name"], r["sort_order"]))
            self.conn.execute("INSERT INTO meta(key, value) VALUES ('syllabus_version', ?) "
                              "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (syllabus.SYLLABUS_VERSION,))
            self.conn.execute("COMMIT")
        except Exception:
            self.conn.execute("ROLLBACK")
            raise

    # --- helpers -------------------------------------------------------
    def query(self, sql, params=()):
        with self.lock:
            return [dict(r) for r in self.conn.execute(sql, params).fetchall()]

    def one(self, sql, params=()):
        with self.lock:
            r = self.conn.execute(sql, params).fetchone()
            return dict(r) if r else None

    def scalar(self, sql, params=()):
        with self.lock:
            r = self.conn.execute(sql, params).fetchone()
            return r[0] if r else None

    def execute(self, sql, params=()):
        with self.lock:
            return self.conn.execute(sql, params)

    def transaction(self):
        return _Tx(self)


class _Tx:
    def __init__(self, db):
        self.db = db

    """再入可能なトランザクション。最外側でのみ BEGIN/COMMIT/ROLLBACK する。"""

    def __enter__(self):
        self.db.lock.acquire()
        depth = getattr(self.db, "_tx_depth", 0)
        if depth == 0:
            self.db.conn.execute("BEGIN")
        self.db._tx_depth = depth + 1
        return self.db

    def __exit__(self, exc_type, exc, tb):
        try:
            self.db._tx_depth -= 1
            if self.db._tx_depth == 0:
                if exc_type is None:
                    self.db.conn.execute("COMMIT")
                else:
                    self.db.conn.execute("ROLLBACK")
        finally:
            self.db.lock.release()
        return False
