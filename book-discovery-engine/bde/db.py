"""SQLite スキーマと接続管理。標準ライブラリのみで動作する。"""

import os
import sqlite3

DEFAULT_DB = os.environ.get("BDE_DB", "bde.sqlite3")

SCHEMA = """
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS publishers (
    id   INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS authors (
    id   INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS fields (
    id   INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS books (
    id               INTEGER PRIMARY KEY,
    title            TEXT NOT NULL,
    isbn             TEXT,
    publisher_id     INTEGER REFERENCES publishers(id) ON DELETE SET NULL,
    published        TEXT,                -- 出版年(書誌情報。出典を bib_source に記録)
    pages            INTEGER,
    category         TEXT CHECK (category IN ('入門','体系的教科書','専門書','原典','実務書','歴史・思想')),
    difficulty       INTEGER CHECK (difficulty BETWEEN 1 AND 5),
    owned            INTEGER NOT NULL DEFAULT 0 CHECK (owned IN (0,1)),
    status           TEXT NOT NULL DEFAULT 'unread' CHECK (status IN ('unread','reading','read')),
    want             INTEGER NOT NULL DEFAULT 0 CHECK (want IN (0,1)),
    purpose          TEXT,                -- 読書目的
    notes            TEXT,
    read_on          TEXT,                -- 読了日 YYYY-MM-DD
    bib_source       TEXT NOT NULL DEFAULT 'manual',  -- 'manual' or 'ndlsearch'
    bib_source_url   TEXT,
    bib_retrieved_at TEXT,
    created_at       TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    updated_at       TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_books_isbn ON books(isbn) WHERE isbn IS NOT NULL;

CREATE TABLE IF NOT EXISTS book_authors (
    book_id   INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    author_id INTEGER NOT NULL REFERENCES authors(id) ON DELETE CASCADE,
    position  INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (book_id, author_id)
);

CREATE TABLE IF NOT EXISTS book_fields (
    book_id  INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    field_id INTEGER NOT NULL REFERENCES fields(id) ON DELETE CASCADE,
    PRIMARY KEY (book_id, field_id)
);

CREATE TABLE IF NOT EXISTS topics (
    id          INTEGER PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE,
    kind        TEXT NOT NULL DEFAULT 'concept' CHECK (kind IN ('concept','principle')),
    description TEXT
);

-- covers: 書籍が扱う内容 / prerequisite: 前提知識 / gained: 読んで得られた知識
CREATE TABLE IF NOT EXISTS book_topics (
    book_id  INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
    relation TEXT NOT NULL CHECK (relation IN ('covers','prerequisite','gained')),
    level    INTEGER NOT NULL DEFAULT 2 CHECK (level BETWEEN 1 AND 3),
    note     TEXT,
    PRIMARY KEY (book_id, topic_id, relation)
);

-- 読書以外で得た知識(自己申告)
CREATE TABLE IF NOT EXISTS user_knowledge (
    topic_id INTEGER PRIMARY KEY REFERENCES topics(id) ON DELETE CASCADE,
    level    INTEGER NOT NULL CHECK (level BETWEEN 0 AND 3),
    note     TEXT
);

CREATE TABLE IF NOT EXISTS interests (
    id          INTEGER PRIMARY KEY,
    target_type TEXT NOT NULL CHECK (target_type IN ('field','topic')),
    target_id   INTEGER NOT NULL,
    weight      INTEGER NOT NULL DEFAULT 3 CHECK (weight BETWEEN 1 AND 5),
    UNIQUE (target_type, target_id)
);

CREATE TABLE IF NOT EXISTS book_relations (
    id        INTEGER PRIMARY KEY,
    from_book INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    to_book   INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    type      TEXT NOT NULL CHECK (type IN ('prerequisite_of','sequel','advanced','compare','overlap','shared_principle','reference')),
    note      TEXT,
    UNIQUE (from_book, to_book, type),
    CHECK (from_book <> to_book)
);

CREATE TABLE IF NOT EXISTS themes (
    id      INTEGER PRIMARY KEY,
    name    TEXT NOT NULL UNIQUE,
    purpose TEXT
);

CREATE TABLE IF NOT EXISTS theme_books (
    theme_id INTEGER NOT NULL REFERENCES themes(id) ON DELETE CASCADE,
    book_id  INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    note     TEXT,
    PRIMARY KEY (theme_id, book_id)
);
"""


def connect(path=None):
    path = path or DEFAULT_DB
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.executescript(SCHEMA)
    return conn
