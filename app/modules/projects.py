"""プロジェクト管理モジュール(プロジェクト + タスク)。"""
from __future__ import annotations

from ..db import COMMON_DDL
from ..resource import Field, Resource, now_iso, today_iso

PRIORITY = ["高", "中", "低"]

MODULE = {
    "id": "projects", "label": "プロジェクト管理", "order": 10,
    "description": "業務・研修・教材制作・個人プロジェクトとタスクを管理する。",
}


def _project_validate(conn, data, rid):
    errors = {}
    if data.get("start_date") and data.get("due_date") and data["start_date"] > data["due_date"]:
        errors["due_date"] = "期限は開始日以降の日付にしてください。"
    return errors


def _project_before_save(cleaned, existing):
    if cleaned.get("status") == "完了" and (existing is None or existing.get("status") != "完了"):
        cleaned["progress"] = 100


projects = Resource(
    name="projects", table="projects", label="プロジェクト", module="projects",
    description="業務・個人プロジェクト",
    fields=[
        Field("title", "名称", required=True, max_len=200, search=True, sort=True, list=True),
        Field("category", "区分", "enum", options=["業務", "研修・教材", "個人", "研究", "その他"],
              default="業務", filter=True, sort=True, list=True),
        Field("status", "状態", "enum", options=["構想", "計画中", "進行中", "保留", "完了", "中止"],
              default="計画中", filter=True, sort=True, list=True),
        Field("priority", "優先度", "enum", options=PRIORITY, default="中", filter=True, sort=True, list=True),
        Field("start_date", "開始日", "date", sort=True),
        Field("due_date", "期限", "date", sort=True, list=True),
        Field("progress", "進捗(%)", "int", min=0, max=100, default=0, sort=True, list=True),
        Field("next_action", "次の一手", max_len=200, search=True),
        Field("description", "概要・目的", "longtext", search=True),
        Field("tags", "タグ", "tags", filter=True, search=True),
    ],
    default_sort="due_date", default_order="asc",
    extra_select={
        "task_total": "SELECT COUNT(*) FROM tasks x WHERE x.project_id = t.id AND x.deleted_at IS NULL",
        "task_open": "SELECT COUNT(*) FROM tasks x WHERE x.project_id = t.id AND x.deleted_at IS NULL AND x.status <> '完了'",
    },
    extra_labels={"task_total": "タスク数", "task_open": "未完了タスク"},
    validate_hook=_project_validate, before_save=_project_before_save,
)


def _task_before_save(cleaned, existing):
    new_status = cleaned.get("status", existing.get("status") if existing else None)
    old_status = existing.get("status") if existing else None
    if new_status == "完了" and old_status != "完了":
        cleaned["completed_at"] = now_iso()
    elif new_status != "完了" and old_status == "完了":
        cleaned["completed_at"] = None


def _today_filter(value):
    t = today_iso()
    return ("(t.status <> '完了' AND ((t.planned_date IS NOT NULL AND t.planned_date <= ?) OR "
            "(t.due_date IS NOT NULL AND t.due_date <= ?)))", [t, t])


tasks = Resource(
    name="tasks", table="tasks", label="タスク", module="projects",
    description="プロジェクトに属する(または単独の)作業単位",
    fields=[
        Field("title", "タスク名", required=True, max_len=200, search=True, sort=True, list=True),
        Field("project_id", "プロジェクト", "ref", ref="projects", filter=True, list=True),
        Field("status", "状態", "enum", options=["未着手", "進行中", "完了", "保留"], default="未着手",
              filter=True, sort=True, list=True),
        Field("priority", "優先度", "enum", options=PRIORITY, default="中", filter=True, sort=True, list=True),
        Field("planned_date", "実施予定日", "date", sort=True, list=True,
              help="今日取り組む場合は今日の日付を設定します。"),
        Field("due_date", "期限", "date", sort=True, list=True),
        Field("estimate_min", "見積(分)", "int", min=0, max=1440, sort=True),
        Field("notes", "メモ", "longtext", search=True),
        Field("tags", "タグ", "tags", filter=True, search=True),
        Field("completed_at", "完了日時", "text", readonly=True, sort=True),
    ],
    default_sort="due_date", default_order="asc",
    before_save=_task_before_save,
    custom_filters={"today": _today_filter},
)

RESOURCES = [projects, tasks]

MIGRATIONS = [
    ("projects", 1, f"""
        CREATE TABLE projects ({COMMON_DDL},
            title TEXT NOT NULL,
            category TEXT,
            status TEXT,
            priority TEXT,
            start_date TEXT,
            due_date TEXT,
            progress INTEGER NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
            next_action TEXT,
            description TEXT,
            tags TEXT NOT NULL DEFAULT '[]'
        );
        CREATE INDEX idx_projects_status ON projects(status, deleted_at);
        CREATE TABLE tasks ({COMMON_DDL},
            title TEXT NOT NULL,
            project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
            status TEXT,
            priority TEXT,
            planned_date TEXT,
            due_date TEXT,
            estimate_min INTEGER,
            notes TEXT,
            tags TEXT NOT NULL DEFAULT '[]',
            completed_at TEXT
        );
        CREATE INDEX idx_tasks_project ON tasks(project_id);
        CREATE INDEX idx_tasks_status ON tasks(status, deleted_at)
    """),
]
