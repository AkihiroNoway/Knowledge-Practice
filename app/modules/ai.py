"""AI依頼・生成成果物管理モジュール。"""
from __future__ import annotations

from ..db import COMMON_DDL
from ..resource import Field, Resource, today_iso

MODULE = {
    "id": "ai", "label": "AI依頼・成果物", "order": 50,
    "description": "AIへの依頼(プロンプト)、生成結果、成果物の保存先、評価を記録する。",
}

PURPOSES = ["教材作成", "調査", "文章作成", "コード", "企画・アイデア", "要約", "翻訳", "その他"]

ai_requests = Resource(
    name="ai_requests", table="ai_requests", label="AI依頼", module="ai",
    fields=[
        Field("title", "件名", required=True, max_len=200, search=True, sort=True, list=True),
        Field("purpose", "目的", "enum", options=PURPOSES, default="教材作成", filter=True, sort=True, list=True),
        Field("ai_tool", "使用AI", max_len=50, default="Claude", search=True, sort=True, list=True),
        Field("status", "状態", "enum", options=["下書き", "依頼済み", "レビュー中", "採用", "不採用"],
              default="下書き", filter=True, sort=True, list=True),
        Field("requested_on", "依頼日", "date", default=today_iso, sort=True, list=True),
        Field("prompt", "プロンプト(依頼内容)", "longtext", search=True),
        Field("output", "生成結果", "longtext", search=True),
        Field("artifact_location", "成果物の保存先", max_len=500, search=True,
              help="ファイルパス、URL、リポジトリ等"),
        Field("evaluation", "評価(1-5)", "int", min=1, max=5, sort=True, list=True),
        Field("review_notes", "検証・修正メモ", "longtext", search=True,
              help="事実確認、修正点、再利用時の注意"),
        Field("project_id", "関連プロジェクト", "ref", ref="projects", filter=True, list=True),
        Field("tags", "タグ", "tags", filter=True, search=True),
    ],
    default_sort="requested_on", default_order="desc",
)

RESOURCES = [ai_requests]

MIGRATIONS = [
    ("ai", 1, f"""
        CREATE TABLE ai_requests ({COMMON_DDL},
            title TEXT NOT NULL,
            purpose TEXT,
            ai_tool TEXT,
            status TEXT,
            requested_on TEXT,
            prompt TEXT,
            output TEXT,
            artifact_location TEXT,
            evaluation INTEGER CHECK (evaluation IS NULL OR evaluation BETWEEN 1 AND 5),
            review_notes TEXT,
            project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
            tags TEXT NOT NULL DEFAULT '[]'
        )
    """),
]
