"""分析: 分野別・期間別の学習状況、誤答原因、苦手分野。

評価の軸は「理解と再現性」とし、学習時間・問題数は補助指標として扱う。
- 再現率      : 演習済み問題のうち段階3(自力正解)以上の割合
- 説明可能率  : 演習済み問題のうち段階4(自力説明可能)の割合
- 概念説明率  : 登録概念のうち理解度3(自力説明)以上の割合
- 復習定着率  : 直近30日の復習で「できた」「余裕」と評価した割合
"""
from datetime import date, timedelta

from . import constants as C
from . import services as S
from . import validation as V
from .syllabus import B_FIELDS, EXAM_FORMAT

RESULT_WEIGHT = {"incorrect": 1.0, "partial": 0.5, "correct": 0.0}


def _rate(n, d):
    return round(n / d, 3) if d else None


def overview(db, sample="include"):
    sc = S.sample_clause(sample)
    today = V.today()
    t = today.isoformat()
    concepts = db.query(f"SELECT understanding FROM concepts WHERE 1=1{sc}")
    questions = db.query(f"SELECT stage, exam_part FROM questions WHERE 1=1{sc}")
    attempted = [q for q in questions if q["stage"] > 0]
    since30 = (today - timedelta(days=29)).isoformat()
    since7 = (today - timedelta(days=6)).isoformat()
    rlogs = db.query(f"SELECT rating FROM review_logs WHERE reviewed_on >= ?{sc}", (since30,))
    settings = S.get_settings(db)
    days_to_exam = None
    if settings.get("exam_date"):
        try:
            days_to_exam = (date.fromisoformat(settings["exam_date"]) - today).days
        except ValueError:
            days_to_exam = None
    return {
        "today": t,
        "days_to_exam": days_to_exam,
        "exam_date": settings.get("exam_date") or "",
        "concepts_total": len(concepts),
        "concept_levels": [sum(1 for c in concepts if c["understanding"] == lv["value"]) for lv in C.UNDERSTANDING_LEVELS],
        "concept_explain_rate": _rate(sum(1 for c in concepts if c["understanding"] >= 3), len(concepts)),
        "questions_total": len(questions),
        "questions_by_part": {p: sum(1 for q in questions if q["exam_part"] == p) for p in ("A", "B")},
        "question_stages": [sum(1 for q in questions if q["stage"] == st["value"]) for st in C.QUESTION_STAGES],
        "reproduction_rate": _rate(sum(1 for q in attempted if q["stage"] >= 3), len(attempted)),
        "explain_rate": _rate(sum(1 for q in attempted if q["stage"] >= 4), len(attempted)),
        "review_due": db.scalar(f"SELECT COUNT(*) FROM review_items WHERE due_on <= ?{sc}", (t,)),
        "review_overdue": db.scalar(f"SELECT COUNT(*) FROM review_items WHERE due_on < ?{sc}", (t,)),
        "review_retention_30d": _rate(sum(1 for r in rlogs if r["rating"] >= 2), len(rlogs)),
        "reviews_30d": len(rlogs),
        "minutes_7d": db.scalar(f"SELECT COALESCE(SUM(minutes),0) FROM study_sessions WHERE studied_on >= ?{sc}", (since7,)),
        "attempts_7d": db.scalar(f"SELECT COUNT(*) FROM attempts WHERE attempted_on >= ?{sc}", (since7,)),
        "promotions_7d": db.scalar(f"SELECT COUNT(*) FROM attempts WHERE attempted_on >= ? AND stage_before < 3 "
                                   f"AND stage_after >= 3{sc}", (since7,)),
        "sample_rows": db.scalar("SELECT (SELECT COUNT(*) FROM concepts WHERE is_sample=1) + "
                                 "(SELECT COUNT(*) FROM questions WHERE is_sample=1) + "
                                 "(SELECT COUNT(*) FROM books WHERE is_sample=1)"),
        "exam_format": EXAM_FORMAT,
    }


def by_field(db, sample="include", window_days=60):
    """中分類ごとの理解・再現性・誤答率と苦手度。"""
    sc = S.sample_clause(sample)
    since = (V.today() - timedelta(days=window_days - 1)).isoformat()
    t = V.today().isoformat()
    nodes = [n for n in S.syllabus_nodes(db) if n["level"] == "middle"]
    stats = {n["id"]: {"id": n["id"], "code": n["code"], "name": n["name"], "concepts": 0, "u_sum": 0,
                       "explainable": 0, "unmet": 0, "questions": 0, "attempted": 0, "st_sum": 0, "reproducible": 0,
                       "recent_attempts": 0, "err_sum": 0.0, "overdue": 0, "sections": 0, "sections_read": 0,
                       "causes": {}} for n in nodes}
    concept_rows = db.query(f"SELECT id, syllabus_id, understanding FROM concepts WHERE 1=1{sc}")
    cu = {c["id"]: c["understanding"] for c in db.query("SELECT id, understanding FROM concepts")}
    pm = S._prereq_map(db)
    concept_mid = {}
    for c in concept_rows:
        m = S.middle_of(db, c["syllabus_id"])
        concept_mid[c["id"]] = m
        if m not in stats:
            continue
        s = stats[m]
        s["concepts"] += 1
        if c["understanding"] >= 1:
            # 苦手度は「学習済みなのに定着していない」度合いで評価するため、未学習(0)は別集計
            s["studied"] = s.get("studied", 0) + 1
            s["u_sum"] += c["understanding"]
        s["explainable"] += 1 if c["understanding"] >= 3 else 0
        if c["understanding"] < 3 and any(cu.get(p, 0) < 2 for p in pm.get(c["id"], [])):
            s["unmet"] += 1
    q_rows = db.query(f"SELECT id, syllabus_id, stage FROM questions WHERE syllabus_id IS NOT NULL{sc}")
    q_mid = {}
    for q in q_rows:
        m = S.middle_of(db, q["syllabus_id"])
        q_mid[q["id"]] = m
        if m not in stats:
            continue
        s = stats[m]
        s["questions"] += 1
        if q["stage"] > 0:
            s["attempted"] += 1
            s["st_sum"] += q["stage"]
            s["reproducible"] += 1 if q["stage"] >= 3 else 0
    for a in db.query(f"SELECT question_id, result, error_cause FROM attempts WHERE attempted_on >= ?{sc}", (since,)):
        m = q_mid.get(a["question_id"])
        if m not in stats:
            continue
        s = stats[m]
        s["recent_attempts"] += 1
        s["err_sum"] += RESULT_WEIGHT[a["result"]]
        if a["error_cause"]:
            s["causes"][a["error_cause"]] = s["causes"].get(a["error_cause"], 0) + 1
    for r in db.query(f"SELECT item_type, item_id FROM review_items WHERE due_on < ?{sc}", (t,)):
        m = concept_mid.get(r["item_id"]) if r["item_type"] == "concept" else q_mid.get(r["item_id"])
        if m in stats:
            stats[m]["overdue"] += 1
    for s in db.query(f"SELECT syllabus_id, status FROM book_sections WHERE syllabus_id IS NOT NULL AND in_scope=1{sc}"):
        m = S.middle_of(db, s["syllabus_id"])
        if m in stats:
            stats[m]["sections"] += 1
            stats[m]["sections_read"] += 1 if s["status"] == "read" else 0

    out = []
    for n in nodes:
        s = stats[n["id"]]
        studied = s.get("studied", 0)
        cm = s["u_sum"] / (4 * studied) if studied else None
        qr = s["st_sum"] / (4 * s["attempted"]) if s["attempted"] else None
        er = s["err_sum"] / s["recent_attempts"] if s["recent_attempts"] else None
        parts = [(cm, 0.4), (qr, 0.4), (None if er is None else 1 - er, 0.2)]
        avail = [(v, w) for v, w in parts if v is not None]
        mastery = sum(v * w for v, w in avail) / sum(w for _, w in avail) if avail else None
        has_data = studied > 0 or s["attempted"] > 0
        reasons = []
        if er is not None and er >= 0.4:
            reasons.append(f"直近{window_days}日の誤答率 {round(er * 100)}%")
        if s["unmet"]:
            reasons.append(f"前提が未習得の概念 {s['unmet']}件")
        if s["overdue"]:
            reasons.append(f"復習の期限切れ {s['overdue']}件")
        if s["attempted"] and qr is not None and s["reproducible"] / s["attempted"] < 0.5:
            reasons.append(f"再現率 {round(s['reproducible'] / s['attempted'] * 100)}%")
        if cm is not None and cm < 0.5:
            reasons.append(f"学習済み概念の平均理解度 {round(cm * 4, 1)}/4")
        top_cause = max(s["causes"].items(), key=lambda kv: kv[1])[0] if s["causes"] else None
        out.append({
            "id": s["id"], "code": s["code"], "name": s["name"],
            "concepts": s["concepts"], "studied_concepts": studied,
            "coverage": _rate(studied, s["concepts"]),
            "avg_understanding": round(cm * 4, 2) if cm is not None else None,
            "concept_explain_rate": _rate(s["explainable"], s["concepts"]),
            "unmet_prereq_concepts": s["unmet"],
            "questions": s["questions"], "attempted": s["attempted"],
            "reproduction_rate": _rate(s["reproducible"], s["attempted"]),
            "recent_attempts": s["recent_attempts"], "error_rate": round(er, 3) if er is not None else None,
            "overdue_reviews": s["overdue"],
            "sections": s["sections"], "sections_read": s["sections_read"],
            "mastery": round(mastery, 3) if mastery is not None else None,
            "weakness": round(1 - mastery, 3) if mastery is not None else None,
            "status": "学習中" if has_data else "未着手",
            "reasons": reasons,
            "top_error_cause": top_cause,
            "top_error_cause_label": C.label(C.ERROR_CAUSES, top_cause) if top_cause else None,
        })
    return out


def weakness(db, sample="include", limit=5):
    rows = [r for r in by_field(db, sample) if r["weakness"] is not None]
    rows.sort(key=lambda r: (-r["weakness"], -r["overdue_reviews"], r["code"]))
    remedies = {e["value"]: e["remedy"] for e in C.ERROR_CAUSES}
    for r in rows:
        if r["unmet_prereq_concepts"]:
            r["action"] = "前提マップで未習得の前提概念から学び直す"
        elif r["top_error_cause"]:
            r["action"] = remedies[r["top_error_cause"]]
        elif r["overdue_reviews"]:
            r["action"] = "期限切れの復習を先に消化する"
        else:
            r["action"] = "理解度2以下の概念を自分の言葉で説明し直す"
    return rows[:limit]


def _bucket_key(d, granularity):
    if granularity == "month":
        return d[:7]
    if granularity == "day":
        return d
    dd = date.fromisoformat(d)
    monday = dd - timedelta(days=dd.weekday())
    return monday.isoformat()


def by_period(db, granularity="week", date_from=None, date_to=None, sample="include"):
    if granularity not in ("day", "week", "month"):
        raise V.ValidationError("集計単位は day / week / month のいずれかです", "granularity")
    date_to = date_to or V.today().isoformat()
    if not date_from:
        span = {"day": 13, "week": 7 * 11, "month": 365}[granularity]
        date_from = (date.fromisoformat(date_to) - timedelta(days=span)).isoformat()
    if date_from > date_to:
        raise V.ValidationError("開始日は終了日以前にしてください", "from")
    sc = S.sample_clause(sample)
    # バケットを連続で用意する (空の期間も表示するため)
    keys = []
    d = date.fromisoformat(date_from)
    end = date.fromisoformat(date_to)
    while d <= end:
        k = _bucket_key(d.isoformat(), granularity)
        if k not in keys:
            keys.append(k)
        d += timedelta(days=1)
    b = {k: {"period": k, "minutes": 0, "attempts": 0, "correct": 0, "promotions": 0, "regressions": 0,
             "explained": 0, "concepts_mastered": 0, "reviews": 0, "reviews_ok": 0} for k in keys}
    p = (date_from, date_to)
    for r in db.query(f"SELECT studied_on, minutes FROM study_sessions WHERE studied_on BETWEEN ? AND ?{sc}", p):
        b[_bucket_key(r["studied_on"], granularity)]["minutes"] += r["minutes"]
    for r in db.query(f"SELECT attempted_on, result, stage_before, stage_after FROM attempts "
                      f"WHERE attempted_on BETWEEN ? AND ?{sc}", p):
        x = b[_bucket_key(r["attempted_on"], granularity)]
        x["attempts"] += 1
        x["correct"] += 1 if r["result"] == "correct" else 0
        x["promotions"] += 1 if r["stage_before"] < 3 <= r["stage_after"] else 0
        x["regressions"] += 1 if r["stage_after"] < r["stage_before"] else 0
        x["explained"] += 1 if r["stage_after"] == 4 and r["stage_before"] < 4 else 0
    for r in db.query(f"SELECT logged_on, level, prev_level FROM understanding_logs WHERE logged_on BETWEEN ? AND ?{sc}", p):
        if r["prev_level"] < 3 <= r["level"]:
            b[_bucket_key(r["logged_on"], granularity)]["concepts_mastered"] += 1
    for r in db.query(f"SELECT reviewed_on, rating FROM review_logs WHERE reviewed_on BETWEEN ? AND ?{sc}", p):
        x = b[_bucket_key(r["reviewed_on"], granularity)]
        x["reviews"] += 1
        x["reviews_ok"] += 1 if r["rating"] >= 2 else 0
    out = list(b.values())
    for x in out:
        x["correct_rate"] = _rate(x["correct"], x["attempts"])
        x["review_retention"] = _rate(x["reviews_ok"], x["reviews"])
    return {"granularity": granularity, "from": date_from, "to": date_to, "rows": out}


def error_causes(db, date_from=None, date_to=None, sample="include"):
    sc = S.sample_clause(sample, "a")
    sql = ("SELECT a.error_cause, a.result, q.syllabus_id, q.exam_part FROM attempts a JOIN questions q ON q.id=a.question_id "
           "WHERE a.error_cause IS NOT NULL" + sc)
    params = []
    if date_from:
        sql += " AND a.attempted_on >= ?"
        params.append(date_from)
    if date_to:
        sql += " AND a.attempted_on <= ?"
        params.append(date_to)
    rows = db.query(sql, params)
    total = len(rows)
    causes = []
    for e in C.ERROR_CAUSES:
        sub = [r for r in rows if r["error_cause"] == e["value"]]
        by_mid = {}
        for r in sub:
            m = S.middle_of(db, r["syllabus_id"]) if r["syllabus_id"] else None
            by_mid[m or "未分類"] = by_mid.get(m or "未分類", 0) + 1
        causes.append({"value": e["value"], "label": e["label"], "group": e["group"], "remedy": e["remedy"],
                       "count": len(sub), "share": _rate(len(sub), total),
                       "A": sum(1 for r in sub if r["exam_part"] == "A"),
                       "B": sum(1 for r in sub if r["exam_part"] == "B"),
                       "by_middle": by_mid})
    groups = {}
    for c in causes:
        groups[c["group"]] = groups.get(c["group"], 0) + c["count"]
    return {"total": total, "causes": causes, "groups": groups}


def b_fields(db, sample="include"):
    sc = S.sample_clause(sample)
    settings = S.get_settings(db)
    selected = settings.get("b_fields", "").split(",")
    out = []
    for f in B_FIELDS:
        qs = db.query(f"SELECT id, stage FROM questions WHERE exam_part='B' AND b_field=?{sc}", (f["id"],))
        ids = [q["id"] for q in qs]
        scores = []
        if ids:
            scores = [r["score"] for r in db.query(
                f"SELECT score FROM attempts WHERE score IS NOT NULL AND question_id IN ({','.join('?' * len(ids))})", ids)]
        attempted = [q for q in qs if q["stage"] > 0]
        out.append({"id": f["id"], "name": f["name"], "required": f["required"], "selected": f["id"] in selected,
                    "questions": len(qs), "attempted": len(attempted),
                    "reproduction_rate": _rate(sum(1 for q in attempted if q["stage"] >= 3), len(attempted)),
                    "avg_score": round(sum(scores) / len(scores), 1) if scores else None,
                    "related": f["related"]})
    return out
