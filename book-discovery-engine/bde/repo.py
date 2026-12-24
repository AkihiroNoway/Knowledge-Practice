"""データの登録・更新・読み出し(リポジトリ層)。"""

import re
from dataclasses import dataclass, field

from .constants import (
    RELATION_TYPES,
    TOPIC_KINDS,
    normalize_category,
    normalize_status,
)


# ---------------------------------------------------------------- 補助

def _get_or_create(conn, table, name):
    name = name.strip()
    row = conn.execute(f"SELECT id FROM {table} WHERE name = ?", (name,)).fetchone()
    if row:
        return row["id"]
    return conn.execute(f"INSERT INTO {table}(name) VALUES (?)", (name,)).lastrowid


def get_or_create_topic(conn, name, kind=None):
    name = name.strip()
    row = conn.execute("SELECT id, kind FROM topics WHERE name = ?", (name,)).fetchone()
    if row:
        if kind and kind != row["kind"]:
            conn.execute("UPDATE topics SET kind = ? WHERE id = ?", (kind, row["id"]))
        return row["id"]
    if kind and kind not in TOPIC_KINDS:
        raise ValueError(f"トピック種別 '{kind}' は無効です(concept/principle)")
    return conn.execute(
        "INSERT INTO topics(name, kind) VALUES (?, ?)", (name, kind or "concept")
    ).lastrowid


def parse_topic_spec(spec, default_level=2):
    """'トピック名:レベル' を (名前, レベル) に分解する。レベル省略時は既定値。"""
    m = re.match(r"^(.*?)(?::([0-3]))?$", spec.strip())
    name, lv = m.group(1).strip(), m.group(2)
    if not name:
        raise ValueError(f"トピック指定 '{spec}' が空です")
    return name, int(lv) if lv is not None else default_level


def normalize_isbn(isbn):
    if not isbn:
        return None
    s = re.sub(r"[^0-9Xx]", "", isbn).upper()
    if len(s) == 10:
        if not _isbn10_ok(s):
            raise ValueError(f"ISBN-10 '{isbn}' のチェックディジットが一致しません")
        core = "978" + s[:9]
        s = core + str(_isbn13_check(core))
    if len(s) != 13 or not s.isdigit():
        raise ValueError(f"ISBN '{isbn}' は10桁または13桁で指定してください")
    if int(s[-1]) != _isbn13_check(s[:12]):
        raise ValueError(f"ISBN-13 '{isbn}' のチェックディジットが一致しません")
    return s


def _isbn13_check(core12):
    total = sum(int(c) * (1 if i % 2 == 0 else 3) for i, c in enumerate(core12))
    return (10 - total % 10) % 10


def _isbn10_ok(s):
    total = 0
    for i, c in enumerate(s):
        v = 10 if c == "X" else int(c)
        total += v * (10 - i)
    return total % 11 == 0


# ---------------------------------------------------------------- 書籍

BOOK_COLUMNS = {
    "title", "isbn", "published", "pages", "category", "difficulty", "owned",
    "status", "want", "purpose", "notes", "read_on", "bib_source",
    "bib_source_url", "bib_retrieved_at",
}


def add_book(conn, title, authors=(), publisher=None, fields=(), covers=(),
             prerequisites=(), principles=(), **attrs):
    cols = {"title": title}
    cols.update(_clean_attrs(attrs))
    if publisher:
        cols["publisher_id"] = _get_or_create(conn, "publishers", publisher)
    keys = ", ".join(cols)
    marks = ", ".join("?" for _ in cols)
    book_id = conn.execute(
        f"INSERT INTO books({keys}) VALUES ({marks})", tuple(cols.values())
    ).lastrowid
    set_authors(conn, book_id, authors)
    add_fields(conn, book_id, fields)
    for spec in covers:
        add_book_topic(conn, book_id, spec, "covers")
    for spec in prerequisites:
        add_book_topic(conn, book_id, spec, "prerequisite")
    for spec in principles:
        add_book_topic(conn, book_id, spec, "covers", kind="principle")
    conn.commit()
    return book_id


def _clean_attrs(attrs):
    out = {}
    for k, v in attrs.items():
        if v is None:
            continue
        if k not in BOOK_COLUMNS:
            raise ValueError(f"未知の項目: {k}")
        if k == "category":
            v = normalize_category(v)
        elif k == "status":
            v = normalize_status(v)
        elif k == "isbn":
            v = normalize_isbn(v)
        elif k in ("owned", "want"):
            v = 1 if v else 0
        elif k == "difficulty":
            v = int(v)
            if not 1 <= v <= 5:
                raise ValueError("難易度は1〜5で指定してください")
        out[k] = v
    return out


def update_book(conn, book_id, publisher=None, authors=None, add_fields_=(), **attrs):
    _require_book(conn, book_id)
    cols = _clean_attrs(attrs)
    if publisher is not None:
        cols["publisher_id"] = _get_or_create(conn, "publishers", publisher) if publisher else None
    if cols:
        sets = ", ".join(f"{k} = ?" for k in cols)
        conn.execute(
            f"UPDATE books SET {sets}, updated_at = datetime('now','localtime') WHERE id = ?",
            (*cols.values(), book_id),
        )
    if authors is not None:
        set_authors(conn, book_id, authors)
    add_fields(conn, book_id, add_fields_)
    conn.commit()


def delete_book(conn, book_id):
    _require_book(conn, book_id)
    conn.execute("DELETE FROM books WHERE id = ?", (book_id,))
    conn.commit()


def _require_book(conn, book_id):
    if not conn.execute("SELECT 1 FROM books WHERE id = ?", (book_id,)).fetchone():
        raise ValueError(f"書籍ID {book_id} は存在しません")


def set_authors(conn, book_id, authors):
    conn.execute("DELETE FROM book_authors WHERE book_id = ?", (book_id,))
    for i, name in enumerate(a for a in authors if a and a.strip()):
        aid = _get_or_create(conn, "authors", name)
        conn.execute(
            "INSERT OR IGNORE INTO book_authors(book_id, author_id, position) VALUES (?,?,?)",
            (book_id, aid, i),
        )


def add_fields(conn, book_id, fields):
    for name in fields:
        if name and name.strip():
            fid = _get_or_create(conn, "fields", name)
            conn.execute(
                "INSERT OR IGNORE INTO book_fields(book_id, field_id) VALUES (?,?)", (book_id, fid)
            )


def add_book_topic(conn, book_id, spec, relation, kind=None, note=None):
    _require_book(conn, book_id)
    name, level = parse_topic_spec(spec)
    level = max(level, 1)
    tid = get_or_create_topic(conn, name, kind)
    conn.execute(
        "INSERT INTO book_topics(book_id, topic_id, relation, level, note) VALUES (?,?,?,?,?) "
        "ON CONFLICT(book_id, topic_id, relation) DO UPDATE SET level = excluded.level, "
        "note = COALESCE(excluded.note, book_topics.note)",
        (book_id, tid, relation, level, note),
    )


def mark_read(conn, book_id, read_on=None, gained=(), note=None):
    """既読にし、得られた知識を記録する。gained 省略時は covers を得られた知識とみなさず、
    推論側で covers を「読んだ範囲の知識」として扱う(knowledge.py 参照)。"""
    update_book(conn, book_id, status="read", read_on=read_on)
    for spec in gained:
        add_book_topic(conn, book_id, spec, "gained", note=note)
    conn.commit()


def set_user_knowledge(conn, topic, level, note=None, kind=None):
    tid = get_or_create_topic(conn, topic, kind)
    conn.execute(
        "INSERT INTO user_knowledge(topic_id, level, note) VALUES (?,?,?) "
        "ON CONFLICT(topic_id) DO UPDATE SET level = excluded.level, note = excluded.note",
        (tid, level, note),
    )
    conn.commit()


def set_interest(conn, target_type, name, weight=3):
    if target_type == "field":
        tid = _get_or_create(conn, "fields", name)
    elif target_type == "topic":
        tid = get_or_create_topic(conn, name)
    else:
        raise ValueError("target_type は field か topic")
    conn.execute(
        "INSERT INTO interests(target_type, target_id, weight) VALUES (?,?,?) "
        "ON CONFLICT(target_type, target_id) DO UPDATE SET weight = excluded.weight",
        (target_type, tid, weight),
    )
    conn.commit()


def add_relation(conn, from_book, to_book, rtype, note=None):
    if rtype not in RELATION_TYPES:
        raise ValueError(f"関係種別 '{rtype}' は無効です。使用可能: {', '.join(RELATION_TYPES)}")
    _require_book(conn, from_book)
    _require_book(conn, to_book)
    conn.execute(
        "INSERT INTO book_relations(from_book, to_book, type, note) VALUES (?,?,?,?) "
        "ON CONFLICT(from_book, to_book, type) DO UPDATE SET note = excluded.note",
        (from_book, to_book, rtype, note),
    )
    conn.commit()


def add_theme(conn, name, purpose=None):
    row = conn.execute("SELECT id FROM themes WHERE name = ?", (name,)).fetchone()
    if row:
        if purpose:
            conn.execute("UPDATE themes SET purpose = ? WHERE id = ?", (purpose, row["id"]))
            conn.commit()
        return row["id"]
    tid = conn.execute("INSERT INTO themes(name, purpose) VALUES (?,?)", (name, purpose)).lastrowid
    conn.commit()
    return tid


def add_theme_book(conn, theme, book_id, note=None):
    _require_book(conn, book_id)
    tid = add_theme(conn, theme)
    conn.execute(
        "INSERT OR REPLACE INTO theme_books(theme_id, book_id, note) VALUES (?,?,?)",
        (tid, book_id, note),
    )
    conn.commit()


# ---------------------------------------------------------------- 読み出しモデル

@dataclass
class Book:
    id: int
    title: str
    isbn: str = None
    publisher: str = None
    published: str = None
    pages: int = None
    category: str = None
    difficulty: int = None
    owned: bool = False
    status: str = "unread"
    want: bool = False
    purpose: str = None
    notes: str = None
    read_on: str = None
    bib_source: str = "manual"
    bib_source_url: str = None
    bib_retrieved_at: str = None
    authors: list = field(default_factory=list)
    fields: list = field(default_factory=list)
    covers: dict = field(default_factory=dict)        # topic -> level
    prerequisites: dict = field(default_factory=dict)  # topic -> level
    gained: dict = field(default_factory=dict)         # topic -> level
    gained_notes: dict = field(default_factory=dict)   # topic -> note
    themes: list = field(default_factory=list)

    @property
    def is_read(self):
        return self.status == "read"

    def label(self):
        a = "・".join(self.authors) if self.authors else "著者未登録"
        return f"[{self.id}] {self.title}({a})"


@dataclass
class Library:
    books: dict                 # id -> Book
    topics: dict                # name -> kind
    relations: list             # (from, to, type, note)
    user_knowledge: dict        # topic -> level
    interests: dict             # ('field'|'topic', name) -> weight
    themes: dict                # name -> {'purpose':..., 'books': [(id, note)]}

    def principles(self):
        return {t for t, k in self.topics.items() if k == "principle"}


def load_library(conn):
    books = {}
    for r in conn.execute(
        "SELECT b.*, p.name AS publisher FROM books b "
        "LEFT JOIN publishers p ON p.id = b.publisher_id ORDER BY b.id"
    ):
        books[r["id"]] = Book(
            id=r["id"], title=r["title"], isbn=r["isbn"], publisher=r["publisher"],
            published=r["published"], pages=r["pages"], category=r["category"],
            difficulty=r["difficulty"], owned=bool(r["owned"]), status=r["status"],
            want=bool(r["want"]), purpose=r["purpose"], notes=r["notes"], read_on=r["read_on"],
            bib_source=r["bib_source"], bib_source_url=r["bib_source_url"],
            bib_retrieved_at=r["bib_retrieved_at"],
        )
    for r in conn.execute(
        "SELECT ba.book_id, a.name FROM book_authors ba JOIN authors a ON a.id = ba.author_id "
        "ORDER BY ba.book_id, ba.position"
    ):
        books[r["book_id"]].authors.append(r["name"])
    for r in conn.execute(
        "SELECT bf.book_id, f.name FROM book_fields bf JOIN fields f ON f.id = bf.field_id "
        "ORDER BY f.name"
    ):
        books[r["book_id"]].fields.append(r["name"])
    for r in conn.execute(
        "SELECT bt.book_id, t.name, bt.relation, bt.level, bt.note FROM book_topics bt "
        "JOIN topics t ON t.id = bt.topic_id"
    ):
        b = books[r["book_id"]]
        if r["relation"] == "covers":
            b.covers[r["name"]] = r["level"]
        elif r["relation"] == "prerequisite":
            b.prerequisites[r["name"]] = r["level"]
        else:
            b.gained[r["name"]] = r["level"]
            if r["note"]:
                b.gained_notes[r["name"]] = r["note"]
    topics = {r["name"]: r["kind"] for r in conn.execute("SELECT name, kind FROM topics")}
    relations = [
        (r["from_book"], r["to_book"], r["type"], r["note"])
        for r in conn.execute("SELECT * FROM book_relations ORDER BY id")
    ]
    uk = {
        r["name"]: r["level"]
        for r in conn.execute(
            "SELECT t.name, uk.level FROM user_knowledge uk JOIN topics t ON t.id = uk.topic_id"
        )
    }
    interests = {}
    for r in conn.execute(
        "SELECT i.target_type, i.weight, f.name AS fname, t.name AS tname FROM interests i "
        "LEFT JOIN fields f ON i.target_type='field' AND f.id = i.target_id "
        "LEFT JOIN topics t ON i.target_type='topic' AND t.id = i.target_id"
    ):
        name = r["fname"] if r["target_type"] == "field" else r["tname"]
        if name:
            interests[(r["target_type"], name)] = r["weight"]
    themes = {}
    for r in conn.execute("SELECT id, name, purpose FROM themes ORDER BY id"):
        themes[r["name"]] = {"purpose": r["purpose"], "books": []}
        for tb in conn.execute(
            "SELECT book_id, note FROM theme_books WHERE theme_id = ? ORDER BY book_id", (r["id"],)
        ):
            themes[r["name"]]["books"].append((tb["book_id"], tb["note"]))
            books[tb["book_id"]].themes.append(r["name"])
    return Library(books, topics, relations, uk, interests, themes)
