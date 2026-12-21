"""学習管理モジュール(学習テーマ・計画 + 学習記録)。"""
from __future__ import annotations

from ..db import COMMON_DDL
from ..resource import Field, Resource, today_iso
from .projects import PRIORITY

MODULE = {
    "id": "learning", "label": "学習管理", "order": 20,
    "description": "学習テーマごとの計画と、日々の学習記録(時間・内容・理解度)を管理する。",
}


def _plan_validate(conn, data, rid):
    errors = {}
    if data.get("start_date") and data.get("target_date") and data["start_date"] > data["target_date"]:
        errors["target_date"] = "目標日は開始日以降の日付にしてください。"
    return errors


plans = Resource(
    name="learning_plans", table="learning_plans", label="学習テーマ", module="learning",
    description="学習の目標・期間・目標時間",
    fields=[
        Field("title", "学習テーマ", required=True, max_len=200, search=True, sort=True, list=True),
        Field("area", "分野", "enum",
              options=["IT・プログラミング", "生成AI", "教育・研修設計", "科学・数学", "資格試験", "語学",
                       "読書・教養", "その他"],
              default="IT・プログラミング", filter=True, sort=True, list=True),
        Field("status", "状態", "enum", options=["計画中", "学習中", "完了", "保留"], default="計画中",
              filter=True, sort=True, list=True),
        Field("priority", "優先度", "enum", options=PRIORITY, default="中", filter=True, sort=True, list=True),
        Field("start_date", "開始日", "date", sort=True),
        Field("target_date", "目標日", "date", sort=True, list=True),
        Field("target_hours", "目標時間(h)", "int", min=0, max=10000, sort=True),
        Field("goal", "到達目標", "longtext", search=True,
              help="何ができるようになれば完了か(観察可能な行動で書く)"),
        Field("resources", "教材・リソース", "longtext", search=True),
        Field("next_step", "次にやること", max_len=200, search=True),
        Field("tags", "タグ", "tags", filter=True, search=True),
    ],
    default_sort="updated_at", default_order="desc",
    extra_select={
        "total_minutes": "SELECT COALESCE(SUM(l.minutes), 0) FROM learning_logs l WHERE l.plan_id = t.id AND l.deleted_at IS NULL",
        "log_count": "SELECT COUNT(*) FROM learning_logs l WHERE l.plan_id = t.id AND l.deleted_at IS NULL",
        "last_studied": "SELECT MAX(l.date) FROM learning_logs l WHERE l.plan_id = t.id AND l.deleted_at IS NULL",
    },
    extra_labels={"total_minutes": "累計学習時間(分)", "log_count": "記録数", "last_studied": "最終学習日"},
    validate_hook=_plan_validate,
)


def _log_validate(conn, data, rid):
    errors = {}
    if data.get("date") and data["date"] > today_iso():
        errors["date"] = "学習日に未来の日付は指定できません。"
    return errors


logs = Resource(
    name="learning_logs", table="learning_logs", label="学習記録", module="learning",
    description="学習した日・時間・内容・理解度",
    title_field="content",
    fields=[
        Field("plan_id", "学習テーマ", "ref", ref="learning_plans", required=True, filter=True, list=True),
        Field("date", "学習日", "date", required=True, default=today_iso, sort=True, list=True),
        Field("minutes", "学習時間(分)", "int", required=True, min=1, max=1440, default=30, sort=True, list=True),
        Field("content", "学習内容", required=True, max_len=200, search=True, sort=True, list=True),
        Field("understanding", "理解度(1-5)", "int", min=1, max=5, sort=True, list=True),
        Field("reflection", "気づき・疑問", "longtext", search=True),
        Field("next_step", "次回やること", max_len=200, search=True),
        Field("tags", "タグ", "tags", filter=True, search=True),
    ],
    default_sort="date", default_order="desc",
    validate_hook=_log_validate,
)

RESOURCES = [plans, logs]

MIGRATIONS = [
    ("learning", 1, f"""
        CREATE TABLE learning_plans ({COMMON_DDL},
            title TEXT NOT NULL,
            area TEXT,
            status TEXT,
            priority TEXT,
            start_date TEXT,
            target_date TEXT,
            target_hours INTEGER,
            goal TEXT,
            resources TEXT,
            next_step TEXT,
            tags TEXT NOT NULL DEFAULT '[]'
        );
        CREATE TABLE learning_logs ({COMMON_DDL},
            plan_id INTEGER REFERENCES learning_plans(id) ON DELETE SET NULL,
            date TEXT NOT NULL,
            minutes INTEGER NOT NULL CHECK (minutes BETWEEN 1 AND 1440),
            content TEXT NOT NULL,
            understanding INTEGER CHECK (understanding IS NULL OR understanding BETWEEN 1 AND 5),
            reflection TEXT,
            next_step TEXT,
            tags TEXT NOT NULL DEFAULT '[]'
        );
        CREATE INDEX idx_logs_plan ON learning_logs(plan_id);
        CREATE INDEX idx_logs_date ON learning_logs(date)
    """),
]
