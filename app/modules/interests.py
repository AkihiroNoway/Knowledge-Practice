"""趣味・研究テーマ管理モジュール。"""
from __future__ import annotations

from ..db import COMMON_DDL
from ..resource import Field, Resource

MODULE = {
    "id": "interests", "label": "趣味・研究テーマ", "order": 70,
    "description": "趣味や探究したい研究テーマ、問い、次の一歩、活動記録を管理する。",
}

interests = Resource(
    name="interests", table="interests", label="テーマ", module="interests",
    fields=[
        Field("title", "テーマ", required=True, max_len=200, search=True, sort=True, list=True),
        Field("category", "分類", "enum",
              options=["研究", "科学・技術", "音楽・DJ", "登山・アウトドア", "ランニング", "読書", "その他"],
              default="研究", filter=True, sort=True, list=True),
        Field("status", "状態", "enum", options=["関心あり", "探究中", "休止", "完了"], default="関心あり",
              filter=True, sort=True, list=True),
        Field("last_activity", "最終活動日", "date", sort=True, list=True),
        Field("questions", "問い・仮説", "longtext", search=True),
        Field("description", "概要・背景", "longtext", search=True),
        Field("activity_log", "活動記録", "longtext", search=True,
              help="日付と内容を1行ずつ記録します(例: 2026-12-01 比良山系 縦走)。"),
        Field("next_step", "次の一歩", max_len=200, search=True),
        Field("tags", "タグ", "tags", filter=True, search=True),
    ],
    default_sort="updated_at", default_order="desc",
)

RESOURCES = [interests]

MIGRATIONS = [
    ("interests", 1, f"""
        CREATE TABLE interests ({COMMON_DDL},
            title TEXT NOT NULL,
            category TEXT,
            status TEXT,
            last_activity TEXT,
            questions TEXT,
            description TEXT,
            activity_log TEXT,
            next_step TEXT,
            tags TEXT NOT NULL DEFAULT '[]'
        )
    """),
]
