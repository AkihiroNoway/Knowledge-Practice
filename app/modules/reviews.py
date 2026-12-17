"""日次・週次・月次レビューモジュール。"""
from __future__ import annotations

from datetime import date

from ..db import COMMON_DDL
from ..resource import Field, Resource, today_iso

MODULE = {
    "id": "reviews", "label": "レビュー", "order": 60,
    "description": "日次・週次・月次で活動を振り返り、次の行動を決める。活動実績は自動集計できる。",
}

PERIODS = ["日次", "週次", "月次"]


def normalize_start(period: str, start: str) -> str:
    d = date.fromisoformat(start)
    if period == "週次":
        d = date.fromordinal(d.toordinal() - d.weekday())  # 月曜始まり
    elif period == "月次":
        d = d.replace(day=1)
    return d.isoformat()


def _validate(conn, data, rid):
    errors = {}
    period, start = data.get("period"), data.get("period_start")
    if period and start:
        normalized = normalize_start(period, start)
        if normalized != start:
            label = "月曜日" if period == "週次" else "1日"
            errors["period_start"] = f"{period}レビューの開始日は{label}にしてください(例: {normalized})。"
        else:
            dup = conn.execute(
                "SELECT id FROM reviews WHERE period = ? AND period_start = ? AND deleted_at IS NULL AND id <> ?",
                (period, start, rid or -1),
            ).fetchone()
            if dup:
                errors["period_start"] = f"同じ期間の{period}レビューが既に存在します(ID: {dup['id']})。"
    return errors


reviews = Resource(
    name="reviews", table="reviews", label="レビュー", module="reviews",
    fields=[
        Field("title", "タイトル", required=True, max_len=200, search=True, sort=True, list=True),
        Field("period", "周期", "enum", options=PERIODS, required=True, default="日次", filter=True, sort=True,
              list=True),
        Field("period_start", "対象期間の開始日", "date", required=True, default=today_iso, sort=True, list=True,
              help="週次は月曜日、月次は1日を指定します。"),
        Field("energy", "心身の余力(1-5)", "int", min=1, max=5, sort=True, list=True),
        Field("good", "できたこと・良かったこと", "longtext", search=True),
        Field("problems", "課題・うまくいかなかったこと", "longtext", search=True),
        Field("learnings", "学び・気づき", "longtext", search=True),
        Field("next_actions", "次の行動", "longtext", search=True),
        Field("metrics", "活動実績(自動集計)", "longtext", search=False,
              help="「自動集計を挿入」で期間中の実績を記録します。"),
        Field("tags", "タグ", "tags", filter=True, search=True),
    ],
    default_sort="period_start", default_order="desc",
    validate_hook=_validate,
)

RESOURCES = [reviews]

MIGRATIONS = [
    ("reviews", 1, f"""
        CREATE TABLE reviews ({COMMON_DDL},
            title TEXT NOT NULL,
            period TEXT NOT NULL,
            period_start TEXT NOT NULL,
            energy INTEGER CHECK (energy IS NULL OR energy BETWEEN 1 AND 5),
            good TEXT,
            problems TEXT,
            learnings TEXT,
            next_actions TEXT,
            metrics TEXT,
            tags TEXT NOT NULL DEFAULT '[]'
        );
        CREATE INDEX idx_reviews_period ON reviews(period, period_start)
    """),
]
