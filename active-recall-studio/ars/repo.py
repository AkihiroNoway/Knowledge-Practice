"""データアクセス層. SQL はこのモジュールに集約する."""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from typing import Any

from . import srs
from .db import now_iso
from .evaluation import auto_evaluate
from .validation import ValidationError, normalize_question, validate_attempt, validate_domain_name, validate_self_eval

JSON_LIST_FIELDS = ("key_points", "misconceptions", "prerequisites", "tags")
QUESTION_FIELDS = (
    "qtype", "title", "prompt", "figure_text", "figure_image", "model_answer", "key_points",
    "misconceptions", "related", "concept", "prerequisites", "tags", "difficulty",
    "answer_value", "tolerance", "unit", "source",
)
ANSWER_FIELDS = ("model_answer", "key_points", "misconceptions", "related", "answer_value", "tolerance")


class NotFound(Exception):
    pass


# ---------------------------------------------------------------- 分野

def list_domains(conn: sqlite3.Connection, include_archived: bool = True) -> list[dict]:
    sql = """
    SELECT d.*, 
      (SELECT COUNT(*) FROM questions q WHERE q.domain_id=d.id AND q.archived=0) AS question_count,
      (SELECT COUNT(*) FROM questions q WHERE q.domain_id=d.id AND q.archived=0 AND q.is_sample=1) AS sample_count,
      (SELECT AVG(COALESCE(r.mastery,0)) FROM questions q LEFT JOIN review_state r ON r.question_id=q.id
         WHERE q.domain_id=d.id AND q.archived=0) AS avg_mastery
    FROM domains d
    """
    if not include_archived:
        sql += " WHERE d.archived=0"
    sql += " ORDER BY d.archived, d.sort_order, d.name"
    return [dict(r) for r in conn.execute(sql)]


def get_domain(conn, domain_id: int) -> dict:
    r = conn.execute("SELECT * FROM domains WHERE id=?", (domain_id,)).fetchone()
    if not r:
        raise NotFound("分野が見つかりません。")
    return dict(r)


def find_domain_by_name(conn, name: str) -> dict | None:
    r = conn.execute("SELECT * FROM domains WHERE name=? COLLATE NOCASE", (name,)).fetchone()
    return dict(r) if r else None


def create_domain(conn, name: Any, description: Any = "", is_sample: bool = False) -> dict:
    n = validate_domain_name(name)
    desc = (str(description or "")).strip()
    if len(desc) > 500:
        raise ValidationError(["説明は500文字以内で入力してください。"])
    if find_domain_by_name(conn, n):
        raise ValidationError([f"分野「{n}」は既に存在します。"])
    ts = now_iso()
    order = conn.execute("SELECT COALESCE(MAX(sort_order),0)+1 FROM domains").fetchone()[0]
    cur = conn.execute(
        "INSERT INTO domains(name, description, sort_order, is_sample, created_at, updated_at) VALUES (?,?,?,?,?,?)",
        (n, desc, order, 1 if is_sample else 0, ts, ts),
    )
    return get_domain(conn, cur.lastrowid)


def get_or_create_domain(conn, name: str, is_sample: bool = False) -> dict:
    d = find_domain_by_name(conn, name)
    if d:
        return d
    return create_domain(conn, name, "", is_sample)


def update_domain(conn, domain_id: int, data: dict) -> dict:
    d = get_domain(conn, domain_id)
    name = validate_domain_name(data.get("name", d["name"]))
    other = find_domain_by_name(conn, name)
    if other and other["id"] != domain_id:
        raise ValidationError([f"分野「{name}」は既に存在します。"])
    desc = str(data.get("description", d["description"]) or "").strip()
    if len(desc) > 500:
        raise ValidationError(["説明は500文字以内で入力してください。"])
    archived = 1 if data.get("archived", d["archived"]) in (1, True, "1", "true") else 0
    conn.execute(
        "UPDATE domains SET name=?, description=?, archived=?, updated_at=? WHERE id=?",
        (name, desc, archived, now_iso(), domain_id),
    )
    return get_domain(conn, domain_id)


# ---------------------------------------------------------------- 問題

def _row_to_question(r: sqlite3.Row) -> dict:
    q = dict(r)
    for f in JSON_LIST_FIELDS:
        q[f] = json.loads(q.get(f) or "[]")
    return q


def _base_select() -> str:
    return """
    SELECT q.*, d.name AS domain_name, d.archived AS domain_archived,
      r.mastery, r.due_at, r.last_score, r.reps, r.lapses, r.last_attempt_at, r.interval_days,
      (SELECT COUNT(*) FROM attempts a WHERE a.question_id=q.id) AS attempt_count
    FROM questions q
    JOIN domains d ON d.id=q.domain_id
    LEFT JOIN review_state r ON r.question_id=q.id
    """


def get_question(conn, qid: int, hide_answer: bool = False) -> dict:
    r = conn.execute(_base_select() + " WHERE q.id=?", (qid,)).fetchone()
    if not r:
        raise NotFound("問題が見つかりません。")
    q = _row_to_question(r)
    if hide_answer:
        for f in ANSWER_FIELDS:
            q.pop(f, None)
        q["key_point_count"] = len(_row_to_question(r)["key_points"])
    return q


def _resolve_domain_id(conn, q: dict, is_sample: bool) -> int:
    if q.get("domain_id"):
        get_domain(conn, q["domain_id"])
        return q["domain_id"]
    return get_or_create_domain(conn, q["domain"], is_sample)["id"]


def create_question(conn, raw: dict, is_sample: bool = False) -> dict:
    q, errors, _ = normalize_question(raw)
    if errors:
        raise ValidationError(errors)
    domain_id = _resolve_domain_id(conn, q, is_sample)
    ts = now_iso()
    values = [json.dumps(q[f], ensure_ascii=False) if f in JSON_LIST_FIELDS else q[f] for f in QUESTION_FIELDS]
    cur = conn.execute(
        f"INSERT INTO questions(domain_id, {', '.join(QUESTION_FIELDS)}, is_sample, created_at, updated_at) "
        f"VALUES (?, {', '.join('?' * len(QUESTION_FIELDS))}, ?, ?, ?)",
        [domain_id, *values, 1 if is_sample else 0, ts, ts],
    )
    return get_question(conn, cur.lastrowid)


def update_question(conn, qid: int, raw: dict) -> dict:
    get_question(conn, qid)
    q, errors, _ = normalize_question(raw)
    if errors:
        raise ValidationError(errors)
    domain_id = _resolve_domain_id(conn, q, False)
    values = [json.dumps(q[f], ensure_ascii=False) if f in JSON_LIST_FIELDS else q[f] for f in QUESTION_FIELDS]
    conn.execute(
        f"UPDATE questions SET domain_id=?, {', '.join(f + '=?' for f in QUESTION_FIELDS)}, updated_at=? WHERE id=?",
        [domain_id, *values, now_iso(), qid],
    )
    return get_question(conn, qid)


def set_question_archived(conn, qid: int, archived: bool) -> dict:
    get_question(conn, qid)
    conn.execute("UPDATE questions SET archived=?, updated_at=? WHERE id=?", (1 if archived else 0, now_iso(), qid))
    return get_question(conn, qid)


SORTS = {
    "updated": "q.updated_at",
    "created": "q.created_at",
    "title": "q.title",
    "difficulty": "q.difficulty",
    "mastery": "COALESCE(r.mastery, -1)",
    "due": "COALESCE(r.due_at, '0000')",
    "domain": "d.name",
    "type": "q.qtype",
}


def search_questions(conn, params: dict) -> dict:
    where = ["1=1"]
    args: list[Any] = []
    archived = str(params.get("archived", "0"))
    if archived in ("0", "1"):
        where.append("q.archived=?")
        args.append(int(archived))
    if archived == "0":
        where.append("d.archived=0")
    if params.get("domain"):
        where.append("q.domain_id=?")
        args.append(int(params["domain"]))
    if params.get("type"):
        where.append("q.qtype=?")
        args.append(params["type"])
    if params.get("difficulty"):
        where.append("q.difficulty=?")
        args.append(int(params["difficulty"]))
    sample = params.get("sample", "all")
    if sample == "real":
        where.append("q.is_sample=0")
    elif sample == "sample":
        where.append("q.is_sample=1")
    status = params.get("status")
    now = now_iso()
    if status == "new":
        where.append("r.question_id IS NULL")
    elif status == "due":
        where.append("r.due_at IS NOT NULL AND r.due_at<=?")
        args.append(now)
    elif status == "weak":
        where.append("r.mastery IS NOT NULL AND r.mastery<0.5")
    elif status == "mastered":
        where.append("r.mastery>=0.8")
    if params.get("tag"):
        where.append("EXISTS (SELECT 1 FROM json_each(q.tags) WHERE json_each.value=?)")
        args.append(params["tag"])
    if params.get("concept"):
        where.append("q.concept=?")
        args.append(params["concept"])
    text = (params.get("q") or "").strip()
    if text:
        for term in text.split()[:5]:
            like = "%" + term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
            where.append(
                "(q.title LIKE ? ESCAPE '\\' OR q.prompt LIKE ? ESCAPE '\\' OR q.concept LIKE ? ESCAPE '\\' "
                "OR q.tags LIKE ? ESCAPE '\\' OR q.model_answer LIKE ? ESCAPE '\\')"
            )
            args.extend([like] * 5)
    sort = SORTS.get(params.get("sort") or "updated", "q.updated_at")
    order = "ASC" if (params.get("order") or "desc").lower() == "asc" else "DESC"
    try:
        limit = max(1, min(int(params.get("limit") or 200), 1000))
        offset = max(0, int(params.get("offset") or 0))
    except ValueError:
        limit, offset = 200, 0
    wsql = " WHERE " + " AND ".join(where)
    total = conn.execute(
        "SELECT COUNT(*) FROM questions q JOIN domains d ON d.id=q.domain_id LEFT JOIN review_state r ON r.question_id=q.id" + wsql,
        args,
    ).fetchone()[0]
    rows = conn.execute(_base_select() + wsql + f" ORDER BY {sort} {order}, q.id {order} LIMIT ? OFFSET ?", [*args, limit, offset])
    items = []
    for r in rows:
        q = _row_to_question(r)
        q.pop("figure_image", None)
        items.append(q)
    return {"total": total, "items": items}


def all_tags(conn) -> list[str]:
    rows = conn.execute("SELECT DISTINCT json_each.value AS t FROM questions, json_each(questions.tags) WHERE questions.archived=0 ORDER BY t")
    return [r["t"] for r in rows]


def all_concepts(conn) -> list[str]:
    rows = conn.execute("SELECT DISTINCT concept FROM questions WHERE concept<>'' AND archived=0 ORDER BY concept")
    return [r["concept"] for r in rows]


def find_duplicate(conn, domain_name: str, title: str, prompt: str) -> int | None:
    r = conn.execute(
        "SELECT q.id FROM questions q JOIN domains d ON d.id=q.domain_id WHERE d.name=? COLLATE NOCASE AND q.title=? AND q.prompt=?",
        (domain_name, title, prompt),
    ).fetchone()
    return r["id"] if r else None


# ---------------------------------------------------------------- 学習キュー

def study_queue(conn, mode: str, domain: Any = None, qtype: Any = None, limit: int = 20, sample: str = "all") -> list[int]:
    where = ["q.archived=0", "d.archived=0"]
    args: list[Any] = []
    if domain:
        where.append("q.domain_id=?")
        args.append(int(domain))
    if qtype:
        where.append("q.qtype=?")
        args.append(qtype)
    if sample == "real":
        where.append("q.is_sample=0")
    elif sample == "sample":
        where.append("q.is_sample=1")
    now = now_iso()
    order = "RANDOM()"
    args_order: list[Any] = []
    if mode == "due":
        where.append("r.due_at IS NOT NULL AND r.due_at<=?")
        args.append(now)
        order = "r.due_at ASC"
    elif mode == "new":
        where.append("r.question_id IS NULL")
        order = "q.difficulty ASC, q.id ASC"
    elif mode == "weak":
        where.append("r.mastery IS NOT NULL AND r.mastery<0.5")
        order = "r.mastery ASC, r.due_at ASC"
    elif mode == "mixed":
        order = "CASE WHEN r.due_at IS NOT NULL AND r.due_at<=? THEN 0 WHEN r.question_id IS NULL THEN 1 ELSE 2 END, COALESCE(r.mastery,0) ASC, RANDOM()"
        args_order = [now]
    sql = "SELECT q.id FROM questions q JOIN domains d ON d.id=q.domain_id LEFT JOIN review_state r ON r.question_id=q.id WHERE " + " AND ".join(where) + f" ORDER BY {order} LIMIT ?"
    full_args = args + args_order + [max(1, min(int(limit), 200))]
    return [r["id"] for r in conn.execute(sql, full_args)]


# ---------------------------------------------------------------- 解答・自己評価

def _row_to_attempt(r) -> dict:
    a = dict(r)
    a["checked_points"] = json.loads(a.get("checked_points") or "[]")
    for f in ("auto_eval", "ai_eval", "review_before"):
        a[f] = json.loads(a[f]) if a.get(f) else None
    a.pop("review_before", None)
    return a


def get_attempt(conn, attempt_id: int) -> dict:
    r = conn.execute(
        "SELECT a.*, q.title AS question_title, q.qtype, d.name AS domain_name FROM attempts a "
        "JOIN questions q ON q.id=a.question_id JOIN domains d ON d.id=q.domain_id WHERE a.id=?",
        (attempt_id,),
    ).fetchone()
    if not r:
        raise NotFound("解答記録が見つかりません。")
    return _row_to_attempt(r)


def create_attempt(conn, raw: dict) -> dict:
    data = validate_attempt(raw)
    q = get_question(conn, data["question_id"])
    auto = auto_evaluate(q, data["answer"], data["explanation"])
    cur = conn.execute(
        "INSERT INTO attempts(question_id, answer, explanation, duration_sec, auto_eval, created_at) VALUES (?,?,?,?,?,?)",
        (q["id"], data["answer"], data["explanation"], data["duration_sec"], json.dumps(auto, ensure_ascii=False), now_iso()),
    )
    return {"attempt": get_attempt(conn, cur.lastrowid), "question": q}


def _get_review_state(conn, qid: int) -> dict | None:
    r = conn.execute("SELECT * FROM review_state WHERE question_id=?", (qid,)).fetchone()
    if not r:
        return None
    d = dict(r)
    d.pop("question_id", None)
    return d


def _save_review_state(conn, qid: int, state: dict | None) -> None:
    if state is None:
        conn.execute("DELETE FROM review_state WHERE question_id=?", (qid,))
        return
    conn.execute(
        """INSERT INTO review_state(question_id, ease, interval_days, reps, lapses, mastery, last_score, due_at, last_attempt_at)
        VALUES (?,?,?,?,?,?,?,?,?)
        ON CONFLICT(question_id) DO UPDATE SET ease=excluded.ease, interval_days=excluded.interval_days, reps=excluded.reps,
          lapses=excluded.lapses, mastery=excluded.mastery, last_score=excluded.last_score, due_at=excluded.due_at,
          last_attempt_at=excluded.last_attempt_at""",
        (qid, state["ease"], state["interval_days"], state["reps"], state["lapses"], state["mastery"],
         state["last_score"], state["due_at"], state["last_attempt_at"]),
    )


def rate_attempt(conn, attempt_id: int, raw: dict, now: datetime | None = None) -> dict:
    """自己評価を記録し、復習スケジュールを更新する.

    同じ解答への再評価では、最初の評価前の状態から計算し直す(二重カウントを防ぐ)。
    再評価できるのはその問題の最新の解答のみ。
    """
    row = conn.execute("SELECT * FROM attempts WHERE id=?", (attempt_id,)).fetchone()
    if not row:
        raise NotFound("解答記録が見つかりません。")
    q = get_question(conn, row["question_id"])
    data = validate_self_eval(raw, len(q["key_points"]))
    latest = conn.execute("SELECT MAX(id) FROM attempts WHERE question_id=?", (q["id"],)).fetchone()[0]
    if row["self_score"] is not None and latest != attempt_id:
        raise ValidationError(["より新しい解答があるため、この解答の自己評価は変更できません。"])
    if row["review_before"] is not None or row["self_score"] is not None:
        before = json.loads(row["review_before"]) if row["review_before"] else None
    else:
        before = _get_review_state(conn, q["id"])
    new_state = srs.next_state(before, data["self_score"], now)
    _save_review_state(conn, q["id"], new_state)
    conn.execute(
        "UPDATE attempts SET self_score=?, checked_points=?, confidence=?, reflection=?, review_before=?, rated_at=? WHERE id=?",
        (data["self_score"], json.dumps(data["checked_points"]), data["confidence"], data["reflection"],
         json.dumps(before) if before else None, now_iso(), attempt_id),
    )
    return {"attempt": get_attempt(conn, attempt_id), "review": new_state}


def save_ai_eval(conn, attempt_id: int, result: dict) -> dict:
    get_attempt(conn, attempt_id)
    conn.execute("UPDATE attempts SET ai_eval=? WHERE id=?", (json.dumps(result, ensure_ascii=False), attempt_id))
    return get_attempt(conn, attempt_id)


def list_attempts(conn, params: dict) -> dict:
    where = ["1=1"]
    args: list[Any] = []
    if params.get("question_id"):
        where.append("a.question_id=?")
        args.append(int(params["question_id"]))
    if params.get("domain"):
        where.append("q.domain_id=?")
        args.append(int(params["domain"]))
    if params.get("type"):
        where.append("q.qtype=?")
        args.append(params["type"])
    if params.get("rated") == "1":
        where.append("a.self_score IS NOT NULL")
    elif params.get("rated") == "0":
        where.append("a.self_score IS NULL")
    if params.get("ai") == "1":
        where.append("a.ai_eval IS NOT NULL")
    text = (params.get("q") or "").strip()
    if text:
        like = "%" + text.replace("%", "") + "%"
        where.append("(q.title LIKE ? OR a.answer LIKE ? OR a.reflection LIKE ?)")
        args.extend([like] * 3)
    try:
        limit = max(1, min(int(params.get("limit") or 100), 1000))
    except ValueError:
        limit = 100
    order = "ASC" if params.get("order") == "asc" else "DESC"
    rows = conn.execute(
        "SELECT a.*, q.title AS question_title, q.qtype, d.name AS domain_name FROM attempts a "
        "JOIN questions q ON q.id=a.question_id JOIN domains d ON d.id=q.domain_id WHERE "
        + " AND ".join(where) + f" ORDER BY a.id {order} LIMIT ?",
        [*args, limit],
    )
    return {"items": [_row_to_attempt(r) for r in rows]}


# ---------------------------------------------------------------- 統計

def stats(conn) -> dict:
    now = now_iso()
    one = lambda sql, *a: conn.execute(sql, a).fetchone()[0]  # noqa: E731
    active = "FROM questions q JOIN domains d ON d.id=q.domain_id LEFT JOIN review_state r ON r.question_id=q.id WHERE q.archived=0 AND d.archived=0"
    today = datetime.now(timezone.utc).date().isoformat()
    by_type = conn.execute(
        f"SELECT q.qtype, COUNT(*) AS n, AVG(COALESCE(r.mastery,0)) AS m {active} GROUP BY q.qtype"
    ).fetchall()
    recent = conn.execute(
        "SELECT substr(created_at,1,10) AS day, COUNT(*) AS n, AVG(self_score) AS s FROM attempts "
        "WHERE created_at>=date('now','-13 day') GROUP BY day ORDER BY day"
    ).fetchall()
    return {
        "questions": one(f"SELECT COUNT(*) {active}"),
        "real_questions": one(f"SELECT COUNT(*) {active} AND q.is_sample=0"),
        "sample_questions": one(f"SELECT COUNT(*) {active} AND q.is_sample=1"),
        "due": one(f"SELECT COUNT(*) {active} AND r.due_at<=?", now),
        "new": one(f"SELECT COUNT(*) {active} AND r.question_id IS NULL"),
        "weak": one(f"SELECT COUNT(*) {active} AND r.mastery<0.5"),
        "mastered": one(f"SELECT COUNT(*) {active} AND r.mastery>=0.8"),
        "attempts_total": one("SELECT COUNT(*) FROM attempts"),
        "attempts_today": one("SELECT COUNT(*) FROM attempts WHERE substr(created_at,1,10)=?", today),
        "unrated": one("SELECT COUNT(*) FROM attempts WHERE self_score IS NULL"),
        "by_type": [dict(r) for r in by_type],
        "recent": [dict(r) for r in recent],
        "domains": list_domains(conn, include_archived=False),
    }


# ---------------------------------------------------------------- 設定

DEFAULT_SETTINGS = {
    "theme": "system",
    "ai_enabled": False,
    "ai_model": "claude-opus-5-5",
    "ai_effort": "medium",
    "font_size": "normal",
    "sample_filter": "all",
}


def get_settings(conn) -> dict:
    s = dict(DEFAULT_SETTINGS)
    for r in conn.execute("SELECT key, value FROM settings"):
        if r["key"] in s:
            s[r["key"]] = json.loads(r["value"])
    return s


def update_settings(conn, data: dict) -> dict:
    errors = []
    allowed = {
        "theme": {"system", "light", "dark"},
        "ai_effort": {"low", "medium", "high"},
        "font_size": {"small", "normal", "large"},
        "sample_filter": {"all", "real", "sample"},
    }
    for k, v in data.items():
        if k not in DEFAULT_SETTINGS:
            continue
        if k in allowed and v not in allowed[k]:
            errors.append(f"設定値 {k} が不正です。")
            continue
        if k == "ai_enabled" and not isinstance(v, bool):
            errors.append("AI評価の有効・無効は true/false で指定してください。")
            continue
        if k == "ai_model":
            v = str(v).strip()
            if not v or len(v) > 100:
                errors.append("モデル名は1から100文字で指定してください。")
                continue
        conn.execute(
            "INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (k, json.dumps(v)),
        )
    if errors:
        raise ValidationError(errors)
    return get_settings(conn)
