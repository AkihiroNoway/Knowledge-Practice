"""JSON(バックアップ)と CSV(一括登録)の取り込み。"""

import csv
import json

from . import repo


def import_json(conn, text):
    data = json.loads(text)
    if data.get("format") != "book-discovery-engine/v1":
        raise ValueError("対応していない形式です(format: book-discovery-engine/v1 が必要)")
    for t in data.get("topics", []):
        repo.get_or_create_topic(conn, t["name"], t.get("kind"))
    idmap = {}
    for b in data["books"]:
        new = repo.add_book(
            conn, b["title"], authors=b.get("authors") or (), publisher=b.get("publisher"),
            fields=b.get("fields") or (),
            covers=[f"{t}:{lv}" for t, lv in (b.get("covers") or {}).items()],
            prerequisites=[f"{t}:{lv}" for t, lv in (b.get("prerequisites") or {}).items()],
            **{k: b.get(k) for k in (
                "isbn", "published", "pages", "category", "difficulty", "owned", "status", "want",
                "purpose", "notes", "read_on", "bib_source", "bib_source_url", "bib_retrieved_at")},
        )
        for t, lv in (b.get("gained") or {}).items():
            repo.add_book_topic(conn, new, f"{t}:{lv}", "gained", note=(b.get("gained_notes") or {}).get(t))
        idmap[b["id"]] = new
    for r in data.get("relations", []):
        repo.add_relation(conn, idmap[r["from"]], idmap[r["to"]], r["type"], r.get("note"))
    for k in data.get("user_knowledge", []):
        repo.set_user_knowledge(conn, k["topic"], k["level"])
    for i in data.get("interests", []):
        repo.set_interest(conn, i["type"], i["name"], i["weight"])
    for th in data.get("themes", []):
        repo.add_theme(conn, th["name"], th.get("purpose"))
        for tb in th.get("books", []):
            repo.add_theme_book(conn, th["name"], idmap[tb["book"]], tb.get("note"))
    conn.commit()
    return idmap


CSV_COLUMNS = [
    "title", "authors", "publisher", "published", "isbn", "pages", "category", "difficulty",
    "fields", "owned", "status", "want", "purpose", "covers", "prerequisites", "principles", "notes",
]


def _split(v):
    return [x.strip() for x in (v or "").replace("、", ";").split(";") if x.strip()]


def _bool(v):
    return (v or "").strip().lower() in ("1", "true", "yes", "y", "○", "はい")


def import_csv(conn, path):
    """CSV 一括登録。複数値(著者・分野・トピック)は ; 区切り。トピックは 名前:レベル。"""
    ids = []
    with open(path, encoding="utf-8-sig", newline="") as f:
        for n, row in enumerate(csv.DictReader(f), 2):
            if not (row.get("title") or "").strip():
                continue
            try:
                ids.append(repo.add_book(
                    conn, row["title"].strip(), authors=_split(row.get("authors")),
                    publisher=(row.get("publisher") or "").strip() or None, fields=_split(row.get("fields")),
                    covers=_split(row.get("covers")), prerequisites=_split(row.get("prerequisites")),
                    principles=_split(row.get("principles")),
                    published=(row.get("published") or "").strip() or None,
                    isbn=(row.get("isbn") or "").strip() or None,
                    pages=int(row["pages"]) if (row.get("pages") or "").strip() else None,
                    category=(row.get("category") or "").strip() or None,
                    difficulty=int(row["difficulty"]) if (row.get("difficulty") or "").strip() else None,
                    owned=_bool(row.get("owned")), want=_bool(row.get("want")),
                    status=(row.get("status") or "").strip() or None,
                    purpose=(row.get("purpose") or "").strip() or None,
                    notes=(row.get("notes") or "").strip() or None,
                ))
            except ValueError as e:
                raise ValueError(f"{path} {n}行目: {e}") from e
    return ids
