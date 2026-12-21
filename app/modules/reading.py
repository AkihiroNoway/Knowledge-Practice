"""読書・電子書籍管理モジュール。"""
from __future__ import annotations

from ..db import COMMON_DDL
from ..resource import Field, Resource

MODULE = {
    "id": "reading", "label": "読書管理", "order": 40,
    "description": "紙の本・電子書籍・資料の読書状況、評価、要約を管理する。",
}


def _validate(conn, data, rid):
    errors = {}
    if data.get("started_on") and data.get("finished_on") and data["started_on"] > data["finished_on"]:
        errors["finished_on"] = "読了日は読み始めた日以降の日付にしてください。"
    total, current = data.get("total_pages"), data.get("current_page")
    if total is not None and current is not None and current > total:
        errors["current_page"] = "現在のページは総ページ数以下にしてください。"
    return errors


def _before_save(cleaned, existing):
    status = cleaned.get("status", existing.get("status") if existing else None)
    total = cleaned.get("total_pages", existing.get("total_pages") if existing else None)
    if status == "読了" and total and (existing is None or existing.get("status") != "読了"):
        cleaned["current_page"] = total


books = Resource(
    name="books", table="books", label="書籍", module="reading",
    fields=[
        Field("title", "書名", required=True, max_len=200, search=True, sort=True, list=True),
        Field("author", "著者", max_len=200, search=True, sort=True, list=True),
        Field("publisher", "出版社", max_len=100, search=True),
        Field("format", "形態", "enum", options=["紙", "電子書籍", "オーディオブック", "PDF・資料"], default="紙",
              filter=True, sort=True, list=True),
        Field("status", "状態", "enum", options=["欲しい", "積読", "読書中", "読了", "中断"], default="積読",
              filter=True, sort=True, list=True),
        Field("started_on", "読み始めた日", "date", sort=True),
        Field("finished_on", "読了日", "date", sort=True, list=True),
        Field("rating", "評価(1-5)", "int", min=1, max=5, sort=True, list=True),
        Field("total_pages", "総ページ数", "int", min=0, max=100000),
        Field("current_page", "現在のページ", "int", min=0, max=100000),
        Field("isbn", "ISBN", max_len=20, search=True),
        Field("location", "保管場所・電子書籍の所在", max_len=500, help="書棚、電子書籍ストア名、ファイルパス等"),
        Field("summary", "要約・抜き書き・感想", "longtext", search=True),
        Field("tags", "タグ", "tags", filter=True, search=True),
    ],
    default_sort="updated_at", default_order="desc",
    validate_hook=_validate, before_save=_before_save,
)

RESOURCES = [books]

MIGRATIONS = [
    ("reading", 1, f"""
        CREATE TABLE books ({COMMON_DDL},
            title TEXT NOT NULL,
            author TEXT,
            publisher TEXT,
            format TEXT,
            status TEXT,
            started_on TEXT,
            finished_on TEXT,
            rating INTEGER CHECK (rating IS NULL OR rating BETWEEN 1 AND 5),
            total_pages INTEGER,
            current_page INTEGER,
            isbn TEXT,
            location TEXT,
            summary TEXT,
            tags TEXT NOT NULL DEFAULT '[]'
        )
    """),
]
