"""ナレッジ管理モジュール(メモ・ナレッジ・アイデア)。"""
from __future__ import annotations

from ..db import COMMON_DDL
from ..resource import Field, Resource

MODULE = {
    "id": "knowledge", "label": "ナレッジ管理", "order": 30,
    "description": "メモ・ナレッジ・アイデア・手順・引用を蓄積し、未処理のものを整理する。",
}

NOTE_KINDS = ["メモ", "ナレッジ", "アイデア", "手順", "引用・抜粋", "振り返り"]
NOTE_STATUS = ["未処理", "検討中", "整理済み", "採用", "保留", "却下"]

notes = Resource(
    name="notes", table="notes", label="ノート", module="knowledge",
    description="メモ・ナレッジ・アイデア",
    fields=[
        Field("title", "タイトル", required=True, max_len=200, search=True, sort=True, list=True),
        Field("kind", "種別", "enum", options=NOTE_KINDS, default="メモ", filter=True, sort=True, list=True),
        Field("status", "整理状態", "enum", options=NOTE_STATUS, default="未処理", filter=True, sort=True, list=True,
              help="思いついたものは「未処理」で素早く記録し、後で整理します。"),
        Field("pinned", "ピン留め", "bool", default=False, filter=True, sort=True, list=True),
        Field("body", "本文", "longtext", search=True),
        Field("source", "出典・参照先", max_len=500, search=True),
        Field("project_id", "関連プロジェクト", "ref", ref="projects", filter=True),
        Field("plan_id", "関連学習テーマ", "ref", ref="learning_plans", filter=True),
        Field("tags", "タグ", "tags", filter=True, search=True, list=True),
    ],
    default_sort="updated_at", default_order="desc",
)

RESOURCES = [notes]

MIGRATIONS = [
    ("knowledge", 1, f"""
        CREATE TABLE notes ({COMMON_DDL},
            title TEXT NOT NULL,
            kind TEXT,
            status TEXT,
            pinned INTEGER NOT NULL DEFAULT 0,
            body TEXT,
            source TEXT,
            project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
            plan_id INTEGER REFERENCES learning_plans(id) ON DELETE SET NULL,
            tags TEXT NOT NULL DEFAULT '[]'
        );
        CREATE INDEX idx_notes_kind ON notes(kind, status, deleted_at)
    """),
]
