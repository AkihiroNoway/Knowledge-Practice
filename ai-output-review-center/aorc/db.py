"""SQLite データベースの接続・スキーマ管理。

- 標準ライブラリの sqlite3 のみを使用する。
- スキーマは CREATE TABLE IF NOT EXISTS で冪等に作成し、
  schema_meta.schema_version で将来のマイグレーションを管理する。
"""

import os
import sqlite3
from datetime import datetime, timezone

from . import constants as C

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS schema_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS artifacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    artifact_type TEXT NOT NULL,
    author TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    purpose TEXT NOT NULL DEFAULT '',
    audience TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '',
    confidentiality TEXT NOT NULL DEFAULT 'internal',
    status TEXT NOT NULL DEFAULT 'draft',
    is_sample INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    artifact_id INTEGER NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    version_no INTEGER NOT NULL,
    version_label TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL DEFAULT '',
    content_format TEXT NOT NULL DEFAULT 'text',
    ai_model TEXT NOT NULL DEFAULT '',
    prompt TEXT NOT NULL DEFAULT '',
    generated_at TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    change_note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    UNIQUE (artifact_id, version_no)
);

CREATE TABLE IF NOT EXISTS requirements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    artifact_id INTEGER NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL DEFAULT 'requirement',
    priority TEXT NOT NULL DEFAULT 'must',
    text TEXT NOT NULL,
    verification TEXT NOT NULL DEFAULT '',
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS criteria (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    key TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    is_builtin INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS artifact_criteria (
    artifact_id INTEGER NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    criterion_id INTEGER NOT NULL REFERENCES criteria(id),
    weight INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (artifact_id, criterion_id)
);

CREATE TABLE IF NOT EXISTS reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    artifact_id INTEGER NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    version_id INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
    round_no INTEGER NOT NULL DEFAULT 1,
    review_type TEXT NOT NULL DEFAULT 'independent',
    reviewer TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    verdict TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'in_progress',
    started_at TEXT NOT NULL,
    completed_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS review_scores (
    review_id INTEGER NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
    criterion_id INTEGER NOT NULL REFERENCES criteria(id),
    score INTEGER,
    comment TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (review_id, criterion_id)
);

CREATE TABLE IF NOT EXISTS requirement_checks (
    review_id INTEGER NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
    requirement_id INTEGER NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
    result TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (review_id, requirement_id)
);

CREATE TABLE IF NOT EXISTS findings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    artifact_id INTEGER NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    review_id INTEGER NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
    version_id INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
    finding_no INTEGER NOT NULL,
    criterion_id INTEGER REFERENCES criteria(id),
    source TEXT NOT NULL DEFAULT 'independent',
    location TEXT NOT NULL DEFAULT '',
    problem TEXT NOT NULL,
    evidence TEXT NOT NULL DEFAULT '',
    impact TEXT NOT NULL DEFAULT '',
    suggestion TEXT NOT NULL DEFAULT '',
    severity TEXT NOT NULL,
    priority TEXT NOT NULL DEFAULT '',
    defect_type TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open',
    fixed_in_version_id INTEGER REFERENCES versions(id) ON DELETE SET NULL,
    resolution_note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (artifact_id, finding_no)
);

CREATE TABLE IF NOT EXISTS finding_verifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    finding_id INTEGER NOT NULL REFERENCES findings(id) ON DELETE CASCADE,
    review_id INTEGER REFERENCES reviews(id) ON DELETE SET NULL,
    version_id INTEGER REFERENCES versions(id) ON DELETE SET NULL,
    result TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    verified_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS decisions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    artifact_id INTEGER NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    version_id INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
    decision TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    judged_by TEXT NOT NULL DEFAULT '',
    gate_snapshot TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS improvements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    target TEXT NOT NULL DEFAULT 'prompt',
    description TEXT NOT NULL DEFAULT '',
    criterion_key TEXT NOT NULL DEFAULT '',
    defect_type TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'proposed',
    effect_note TEXT NOT NULL DEFAULT '',
    is_sample INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    artifact_id INTEGER REFERENCES artifacts(id) ON DELETE CASCADE,
    entity_type TEXT NOT NULL,
    entity_id INTEGER,
    action TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    actor TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_versions_artifact ON versions(artifact_id);
CREATE INDEX IF NOT EXISTS idx_requirements_artifact ON requirements(artifact_id);
CREATE INDEX IF NOT EXISTS idx_reviews_artifact ON reviews(artifact_id);
CREATE INDEX IF NOT EXISTS idx_findings_artifact ON findings(artifact_id);
CREATE INDEX IF NOT EXISTS idx_findings_status ON findings(status);
CREATE INDEX IF NOT EXISTS idx_events_artifact ON events(artifact_id);
"""

REQUIRED_TABLES = {
    "artifacts", "versions", "requirements", "criteria", "artifact_criteria",
    "reviews", "review_scores", "requirement_checks", "findings",
    "finding_verifications", "decisions", "improvements", "events", "settings",
}


def now_iso():
    """秒精度のローカルタイムゾーン付きISO 8601文字列。"""
    return datetime.now(timezone.utc).astimezone().replace(microsecond=0).isoformat()


def default_data_dir():
    env = os.environ.get("AORC_DATA_DIR")
    if env:
        return os.path.abspath(env)
    base = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    return os.path.join(base, "data")


def connect(db_path):
    conn = sqlite3.connect(db_path, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA synchronous = NORMAL")
    return conn


def init_db(db_path):
    """スキーマを作成し、既定の評価基準を投入する。冪等。"""
    os.makedirs(os.path.dirname(os.path.abspath(db_path)), exist_ok=True)
    conn = connect(db_path)
    try:
        conn.executescript(SCHEMA_SQL)
        conn.execute(
            "INSERT OR IGNORE INTO schema_meta(key, value) VALUES('schema_version', ?)",
            (str(C.SCHEMA_VERSION),),
        )
        ts = now_iso()
        for i, (key, name, desc) in enumerate(C.BUILTIN_CRITERIA):
            conn.execute(
                "INSERT OR IGNORE INTO criteria(key, name, description, is_builtin, active, sort_order, created_at)"
                " VALUES(?,?,?,1,1,?,?)",
                (key, name, desc, i, ts),
            )
        conn.commit()
    finally:
        conn.close()


def verify_database_file(path):
    """バックアップ・復元対象のファイルが本アプリのDBとして妥当か検査する。

    戻り値: (ok: bool, message: str)
    """
    if not os.path.isfile(path):
        return False, "ファイルが存在しません"
    with open(path, "rb") as f:
        header = f.read(16)
    if header != b"SQLite format 3\x00":
        return False, "SQLiteデータベースではありません"
    try:
        conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
        try:
            row = conn.execute("PRAGMA integrity_check").fetchone()
            if not row or row[0] != "ok":
                return False, "整合性検査に失敗しました"
            tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        finally:
            conn.close()
    except sqlite3.DatabaseError as e:
        return False, f"読み込みに失敗しました: {e}"
    missing = REQUIRED_TABLES - tables
    if missing:
        return False, "必要なテーブルがありません: " + ", ".join(sorted(missing))
    return True, "ok"
