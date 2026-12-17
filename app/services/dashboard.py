"""ダッシュボード・横断検索・期間集計(レビュー用)。"""
from __future__ import annotations

from datetime import date, timedelta

from ..resource import Registry, today_iso

PRIORITY_ORDER = "CASE t.priority WHEN '高' THEN 0 WHEN '中' THEN 1 WHEN '低' THEN 2 ELSE 3 END"


def _rows(conn, sql, args=()):
    return [dict(r) for r in conn.execute(sql, args).fetchall()]


def dashboard(conn, registry: Registry) -> dict:
    today = today_iso()
    week_start = (date.today() - timedelta(days=date.today().weekday())).isoformat()
    since7 = (date.today() - timedelta(days=6)).isoformat()

    today_tasks = _rows(conn, f"""
        SELECT t.id, t.title, t.status, t.priority, t.planned_date, t.due_date, t.estimate_min, t.is_sample,
               t.project_id, p.title AS project_title,
               CASE WHEN t.due_date IS NOT NULL AND t.due_date < ? THEN 1 ELSE 0 END AS overdue
        FROM tasks t LEFT JOIN projects p ON p.id = t.project_id
        WHERE t.deleted_at IS NULL AND t.status NOT IN ('完了')
          AND ((t.planned_date IS NOT NULL AND t.planned_date <= ?) OR (t.due_date IS NOT NULL AND t.due_date <= ?))
        ORDER BY overdue DESC, {PRIORITY_ORDER}, t.due_date IS NULL, t.due_date, t.id
        LIMIT 50""", (today, today, today))
    done_today = conn.execute(
        "SELECT COUNT(*) FROM tasks WHERE deleted_at IS NULL AND status = '完了' AND substr(completed_at, 1, 10) = ?",
        (today,)).fetchone()[0]

    active_projects = _rows(conn, f"""
        SELECT t.id, t.title, t.category, t.status, t.priority, t.due_date, t.progress, t.next_action, t.is_sample,
               (SELECT COUNT(*) FROM tasks x WHERE x.project_id = t.id AND x.deleted_at IS NULL AND x.status <> '完了') AS task_open,
               (SELECT COUNT(*) FROM tasks x WHERE x.project_id = t.id AND x.deleted_at IS NULL) AS task_total
        FROM projects t WHERE t.deleted_at IS NULL AND t.status = '進行中'
        ORDER BY {PRIORITY_ORDER}, t.due_date IS NULL, t.due_date LIMIT 30""")

    recent_outputs = _rows(conn, """
        SELECT 'ai_requests' AS resource, id, title, status, purpose AS sub, requested_on AS date, is_sample,
               updated_at FROM ai_requests
        WHERE deleted_at IS NULL AND status IN ('採用', 'レビュー中')
        UNION ALL
        SELECT 'notes', id, title, status, kind, substr(updated_at, 1, 10), is_sample, updated_at FROM notes
        WHERE deleted_at IS NULL AND kind IN ('ナレッジ', '手順') AND status IN ('整理済み', '採用')
        UNION ALL
        SELECT 'projects', id, title, status, category, substr(updated_at, 1, 10), is_sample, updated_at FROM projects
        WHERE deleted_at IS NULL AND status = '完了'
        ORDER BY updated_at DESC LIMIT 20""")

    studying = _rows(conn, """
        SELECT t.id, t.title, t.area, t.status, t.target_hours, t.target_date, t.next_step, t.is_sample,
               (SELECT COALESCE(SUM(l.minutes), 0) FROM learning_logs l WHERE l.plan_id = t.id AND l.deleted_at IS NULL) AS total_minutes,
               (SELECT MAX(l.date) FROM learning_logs l WHERE l.plan_id = t.id AND l.deleted_at IS NULL) AS last_studied
        FROM learning_plans t WHERE t.deleted_at IS NULL AND t.status = '学習中'
        ORDER BY last_studied IS NULL, last_studied DESC LIMIT 20""")
    daily = {r["date"]: r["m"] for r in conn.execute(
        "SELECT date, SUM(minutes) AS m FROM learning_logs WHERE deleted_at IS NULL AND date >= ? GROUP BY date",
        (since7,))}
    last7 = []
    for i in range(6, -1, -1):
        d = (date.today() - timedelta(days=i)).isoformat()
        last7.append({"date": d, "minutes": daily.get(d, 0)})
    week_minutes = conn.execute(
        "SELECT COALESCE(SUM(minutes), 0) FROM learning_logs WHERE deleted_at IS NULL AND date >= ?",
        (week_start,)).fetchone()[0]

    ideas = _rows(conn, """
        SELECT id, title, kind, status, tags, is_sample, created_at FROM notes
        WHERE deleted_at IS NULL AND status = '未処理'
        ORDER BY kind <> 'アイデア', created_at DESC LIMIT 30""")
    idea_total = conn.execute(
        "SELECT COUNT(*) FROM notes WHERE deleted_at IS NULL AND status = '未処理'").fetchone()[0]

    reading = _rows(conn, """
        SELECT id, title, author, total_pages, current_page, is_sample FROM books
        WHERE deleted_at IS NULL AND status = '読書中' ORDER BY updated_at DESC LIMIT 5""")

    sample_count = sum(
        conn.execute(f"SELECT COUNT(*) FROM {r.table} WHERE is_sample = 1").fetchone()[0]
        for r in registry.resources.values())

    return {
        "date": today,
        "today": {"tasks": today_tasks, "done_today": done_today},
        "projects": active_projects,
        "outputs": recent_outputs,
        "learning": {"plans": studying, "last7": last7, "week_minutes": week_minutes},
        "ideas": {"items": ideas, "total": idea_total},
        "reading": reading,
        "sample_count": sample_count,
    }


def global_search(conn, registry: Registry, q: str, per_resource: int = 6) -> list[dict]:
    q = (q or "").strip()
    if not q:
        return []
    results = []
    for res in registry.resources.values():
        data = res.list(conn, registry, {"q": q, "limit": str(per_resource), "sort": "updated_at", "order": "desc"})
        for item in data["items"]:
            results.append({
                "resource": res.name, "resource_label": res.label, "id": item["id"],
                "title": item.get(res.title_field) or "", "is_sample": item["is_sample"],
                "status": item.get("status"), "updated_at": item["updated_at"],
            })
    return results


def period_range(period: str, start: str) -> tuple[str, str]:
    d = date.fromisoformat(start)
    if period == "日次":
        end = d
    elif period == "週次":
        end = d + timedelta(days=6)
    elif period == "月次":
        nxt = (d.replace(day=28) + timedelta(days=4)).replace(day=1)
        end = nxt - timedelta(days=1)
    else:
        raise ValueError("周期は 日次 / 週次 / 月次 のいずれかです。")
    return d.isoformat(), end.isoformat()


def period_summary(conn, period: str, start: str) -> dict:
    s, e = period_range(period, start)
    one = lambda sql, args: conn.execute(sql, args).fetchone()[0]  # noqa: E731
    completed = _rows(conn, """SELECT id, title FROM tasks WHERE deleted_at IS NULL AND status = '完了'
        AND substr(completed_at, 1, 10) BETWEEN ? AND ? ORDER BY completed_at""", (s, e))
    minutes_by_plan = _rows(conn, """SELECT p.title, SUM(l.minutes) AS minutes FROM learning_logs l
        JOIN learning_plans p ON p.id = l.plan_id
        WHERE l.deleted_at IS NULL AND l.date BETWEEN ? AND ? GROUP BY p.id ORDER BY minutes DESC""", (s, e))
    total_minutes = sum(r["minutes"] for r in minutes_by_plan)
    notes_created = one("SELECT COUNT(*) FROM notes WHERE deleted_at IS NULL AND substr(created_at,1,10) BETWEEN ? AND ?", (s, e))
    ideas_created = one("SELECT COUNT(*) FROM notes WHERE deleted_at IS NULL AND kind='アイデア' AND substr(created_at,1,10) BETWEEN ? AND ?", (s, e))
    books_finished = _rows(conn, "SELECT id, title FROM books WHERE deleted_at IS NULL AND status='読了' AND finished_on BETWEEN ? AND ?", (s, e))
    ai_adopted = _rows(conn, "SELECT id, title FROM ai_requests WHERE deleted_at IS NULL AND status='採用' AND requested_on BETWEEN ? AND ?", (s, e))

    lines = [f"対象期間: {s} 〜 {e}",
             f"完了タスク: {len(completed)}件" + ("(" + "、".join(r["title"] for r in completed[:10]) + ")" if completed else ""),
             f"学習時間: {total_minutes}分(約{total_minutes / 60:.1f}時間)"]
    for r in minutes_by_plan[:10]:
        lines.append(f"  - {r['title']}: {r['minutes']}分")
    lines.append(f"作成したノート: {notes_created}件(うちアイデア {ideas_created}件)")
    lines.append(f"読了した本: {len(books_finished)}冊" + ("(" + "、".join(b["title"] for b in books_finished) + ")" if books_finished else ""))
    lines.append(f"採用したAI成果物: {len(ai_adopted)}件" + ("(" + "、".join(a["title"] for a in ai_adopted[:10]) + ")" if ai_adopted else ""))
    return {
        "period": period, "start": s, "end": e,
        "tasks_completed": completed, "learning_minutes": total_minutes, "learning_by_plan": minutes_by_plan,
        "notes_created": notes_created, "ideas_created": ideas_created,
        "books_finished": books_finished, "ai_adopted": ai_adopted,
        "text": "\n".join(lines),
    }
