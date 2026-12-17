"""学習プログラム生成 (ルールベース。外部AIを使わない)。

各日の計画は次の要素を持つ:
  学習目標 / 使用教材 / 対象範囲 / 時間配分 / 確認問題 / 成果物
対象の選び方:
  1. 復習期限が来た項目を最優先 (忘却対策)
  2. 苦手度の高い中分類を日ごとにローテーション (未着手分野は後順位で補完)
  3. その分野で理解度3未満の概念を、前提概念が先に来る順 (トポロジカル順) で選ぶ
  4. 選んだ概念・分野に紐づく未読の参考書の節、段階4未満の問題を割り当てる
"""
import json
from datetime import date, timedelta

from . import analytics as A
from . import constants as C
from . import services as S
from . import validation as V
from .syllabus import B_FIELDS

# 時間配分テンプレート (分)。key は画面上のブロック種別。
TEMPLATES = {
    "full": [
        ("warmup", "導入", 10, "前回の振り返りを読み、今日の学習目標を声に出して確認する"),
        ("review", "復習", 25, "期限が来た概念・問題を、見ずに説明・解答してから評価する"),
        ("input", "インプット", 40, "参考書の指定範囲を読み、定義・仕組み・具体例を抜き出す"),
        ("concept", "概念整理", 20, "前提概念との関係を図にし、各概念を3行(定義・必要性・例)で説明する"),
        ("break", "休憩", 10, "画面から離れて休む"),
        ("practiceA", "科目A演習", 30, "確認問題を時間を計って解き、全選択肢の正誤理由を確認する"),
        ("practiceB", "科目B演習", 35, "記述問題を1問、本番同様に時間を計って解き、採点する"),
        ("reflect", "振り返り", 10, "誤答原因を分類して記録し、段階と理解度を更新する"),
    ],
    "short": [
        ("review", "復習", 10, "期限が来た項目を、見ずに説明・解答してから評価する"),
        ("input", "インプット", 20, "参考書の指定範囲を読み、要点を抜き出す"),
        ("concept", "概念整理", 10, "対象概念を前提との関係を含めて3行で説明する"),
        ("practiceA", "科目A演習", 15, "確認問題を解き、正誤の根拠を確認する"),
        ("reflect", "振り返り", 5, "誤答原因と段階を記録する"),
    ],
    "min": [
        ("review", "復習", 7, "期限が来た項目を見ずに想起し、評価する"),
        ("explain", "1概念の説明", 5, "対象概念を何も見ずに説明し、詰まった点をメモする"),
        ("reflect", "記録", 3, "理解度を更新し、明日の最初に見る項目を1つ決める"),
    ],
}
# 試験30日前以内は演習比率を上げる
NEAR_EXAM_SHIFT = {"full": ("input", "practiceA", 20), "short": ("input", "practiceA", 10)}

LIMITS = {
    "full": {"reviews": 15, "concepts": 4, "sections": 3, "questionsA": 6, "questionsB": 1},
    "short": {"reviews": 8, "concepts": 2, "sections": 1, "questionsA": 3, "questionsB": 0},
    "min": {"reviews": 5, "concepts": 1, "sections": 0, "questionsA": 0, "questionsB": 0},
}


def template_blocks(mode, near_exam=False):
    blocks = [{"key": k, "label": lb, "minutes": m, "how": how} for k, lb, m, how in TEMPLATES[mode]]
    if near_exam and mode in NEAR_EXAM_SHIFT:
        src, dst, amount = NEAR_EXAM_SHIFT[mode]
        for b in blocks:
            if b["key"] == src:
                b["minutes"] -= amount
            if b["key"] == dst:
                b["minutes"] += amount
    return blocks


def _focus_order(db, focus_id, sample):
    """計画で扱う中分類の順序。苦手度順 → 未着手 (シラバス順)。"""
    if focus_id:
        node = S.node_map(db).get(focus_id)
        if not node:
            raise V.ValidationError("重点分野が存在しません", "focus_id")
        mids = [n["id"] for n in S.syllabus_nodes(db) if n["level"] == "middle" and n["id"] in S.descendants(db, focus_id)]
        if node["level"] == "minor":
            mids = [S.middle_of(db, focus_id)]
        return mids
    fields = A.by_field(db, sample)
    studied = sorted([f for f in fields if f["weakness"] is not None], key=lambda f: -f["weakness"])
    # 苦手度が低い (=習熟済み) 分野は後回しにし、未着手分野を間に挟む
    weak = [f["id"] for f in studied if f["weakness"] >= 0.25]
    strong = [f["id"] for f in studied if f["weakness"] < 0.25]
    untouched = [f["id"] for f in fields if f["weakness"] is None]
    # 参考書の節が登録されている未着手分野を優先
    untouched.sort(key=lambda m: -next(f["sections"] for f in fields if f["id"] == m))
    return weak + untouched + strong


def _topo_concepts(db, middle_id, used, sample):
    """中分類内の理解度3未満の概念を、前提から順に返す。外部の未習得前提も先頭に含める。"""
    concepts = S.list_concepts(db, syllabus_id=middle_id, sample=sample)
    allc = {c["id"]: c for c in S.list_concepts(db, sample=sample)}
    targets = [c for c in concepts if c["understanding"] < 3 and c["id"] not in used]
    order, seen = [], set()

    def visit(cid, depth=0):
        if cid in seen or depth > 30:
            return
        seen.add(cid)
        c = allc.get(cid)
        if not c:
            return
        for p in c["prereq_ids"]:
            pc = allc.get(p)
            if pc and pc["understanding"] < 2 and p not in used:
                visit(p, depth + 1)
        order.append(c)

    for c in sorted(targets, key=lambda c: (len(S.ancestors_chain(db, c["id"])), c["understanding"], c["sort_order"])):
        visit(c["id"])
    return [c for c in order if c["understanding"] < 3]


def _pick_sections(db, concept_ids, middle_id, used, limit, sample):
    if limit <= 0:
        return []
    mids = S.descendants(db, middle_id) if middle_id else set()
    out = []
    for b in S.list_books(db, sample=sample):
        for s in S.list_sections(db, b["id"]):
            if s["id"] in used or not s["in_scope"] or s["status"] == "read":
                continue
            linked = bool(set(s["concept_ids"]) & set(concept_ids))
            in_field = s["syllabus_id"] in mids
            if linked or in_field:
                out.append((0 if linked else 1, 0 if s["status"] in ("reread", "reading") else 1, s["sort_order"],
                            s["page_start"], {"section_id": s["id"], "book_id": b["id"], "book": b["title"],
                                              "title": s["title"], "pages": f"p.{s['page_start']}-{s['page_end']}",
                                              "page_count": s["page_end"] - s["page_start"] + 1,
                                              "status": s["status"]}))
    out.sort(key=lambda x: x[:4])
    return [x[4] for x in out[:limit]]


def _pick_questions(db, concept_ids, middle_id, used, limit, part, sample, b_field_ids=None):
    if limit <= 0:
        return []
    qs = S.list_questions(db, exam_part=part, sample=sample)
    mids = S.descendants(db, middle_id) if middle_id else set()
    cand = []
    stage_priority = {1: 0, 2: 1, 0: 2, 3: 3, 4: 9}
    for q in qs:
        if q["id"] in used or q["stage"] >= 4:
            continue
        linked = bool(set(q["concept_ids"]) & set(concept_ids))
        in_field = q["syllabus_id"] in mids
        in_b = b_field_ids is not None and q["b_field"] in b_field_ids
        if not (linked or in_field or in_b):
            continue
        cand.append(((0 if linked else 1, stage_priority[q["stage"]], q["id"]), q))
    cand.sort(key=lambda x: x[0])
    return [{"question_id": q["id"], "title": q["title"], "source": q["source"], "exam_part": q["exam_part"],
             "stage": q["stage"], "stage_label": C.label(C.QUESTION_STAGES, q["stage"]),
             "b_field": q["b_field"]} for _, q in cand[:limit]]


def _b_fields_for(middle_id, selected):
    rel = [f["id"] for f in B_FIELDS if middle_id in f["related"] and f["id"] in selected]
    return rel or selected


def _review_items(db, day, limit, sample, used):
    # 前の日に割り当てた復習は実施済みとみなし、同じ項目を重複して割り当てない
    rows = [r for r in S.list_reviews(db, until=day, sample=sample) if r["id"] not in used]
    rows.sort(key=lambda r: (r["due_on"], r["level"]))
    return [{"review_id": r["id"], "item_type": r["item_type"], "item_id": r["item_id"], "name": r["name"],
             "due_on": r["due_on"]} for r in rows[:limit]], len(rows)


def _goals(mode, concepts, questions_a, questions_b, review_count, middle_name):
    goals = []
    if concepts:
        names = "」「".join(c["name"] for c in concepts)
        if mode == "min":
            goals.append(f"「{names}」を何も見ずに1分で説明できる")
        else:
            goals.append(f"「{names}」を、前提概念との関係を含めて自分の言葉で説明できる(理解度3)")
    elif middle_name:
        goals.append(f"{middle_name}の主要な用語を3つ挙げ、それぞれの関係を説明できる")
    if questions_a:
        target = max(1, round(len(questions_a) * 0.7))
        goals.append(f"確認問題{len(questions_a)}問のうち{target}問以上を自力正解(段階3)し、誤答は原因を分類する")
    if questions_b:
        goals.append("科目B演習で、解答の根拠を問題文中の記述と対応付けて書ける")
    if review_count:
        goals.append(f"期限が来た復習{review_count}件を消化し、「忘れた」項目は理解度を正直に下げる")
    return goals


def _deliverables(mode, concepts, questions_b):
    if mode == "min":
        return ["概念説明メモ(何も見ずに書いた1〜3行)", "明日の最初に見る項目1つ"]
    d = ["概念ごとの3行説明(定義・なぜ必要か・具体例)を各概念の「自分の言葉での説明」に記録",
         "前提関係の確認結果(前提マップで未習得の前提がない状態)",
         "誤答ノート(誤答原因の分類と、次に同じ誤りをしないための一文)"]
    if questions_b:
        d.append("科目B答案の再現(模範解答との差分と、不足した要素)")
    if mode == "full" and len(concepts) >= 2:
        d.append("対象概念同士の関係図(手書き可。矢印に関係の種類を書く)")
    return d


def generate_day(db, mode, day, focus_mid, used, sample, near_exam, selected_b):
    lim = LIMITS[mode]
    blocks = template_blocks(mode, near_exam)
    nm = S.node_map(db)
    middle = nm.get(focus_mid) if focus_mid else None
    concepts = _topo_concepts(db, focus_mid, used["concepts"], sample)[:lim["concepts"]] if focus_mid else []
    for c in concepts:
        used["concepts"].add(c["id"])
    cids = [c["id"] for c in concepts]
    sections = _pick_sections(db, cids, focus_mid, used["sections"], lim["sections"], sample)
    for s in sections:
        used["sections"].add(s["section_id"])
    qa = _pick_questions(db, cids, focus_mid, used["questions"], lim["questionsA"], "A", sample)
    for q in qa:
        used["questions"].add(q["question_id"])
    qb = []
    if lim["questionsB"]:
        bf = _b_fields_for(focus_mid, selected_b)
        qb = _pick_questions(db, cids, focus_mid, used["questions"], lim["questionsB"], "B", sample, bf)
        if not qb:
            qb = _pick_questions(db, [], None, used["questions"], lim["questionsB"], "B", sample, selected_b)
        for q in qb:
            used["questions"].add(q["question_id"])
    reviews, review_total = _review_items(db, day, lim["reviews"], sample, used["reviews"])
    for r in reviews:
        used["reviews"].add(r["review_id"])

    # 最小版: 説明対象の概念がない場合は復習項目から1つ選ぶ
    if mode == "min" and not concepts and reviews:
        first = next((r for r in reviews if r["item_type"] == "concept"), None)
        if first:
            c = db.one("SELECT id, name, understanding FROM concepts WHERE id=?", (first["item_id"],))
            if c:
                concepts = [{"id": c["id"], "name": c["name"], "understanding": c["understanding"], "prereq_ids": []}]

    scope = []
    if middle:
        scope.append({"syllabus_id": middle["id"], "label": S.node_label(db, middle["id"])})
    for c in concepts:
        scope.append({"concept_id": c["id"], "label": c["name"],
                      "understanding": c["understanding"],
                      "understanding_label": C.label(C.UNDERSTANDING_LEVELS, c["understanding"])})

    materials = list(sections)
    if not materials and mode != "min" and middle:
        materials.append({"section_id": None, "book": "所有参考書", "title": f"{middle['name']}の該当章",
                          "pages": "(参考書管理で章・節を登録すると、ページ範囲が自動で入ります)", "status": None})

    # ブロックに具体的な対象を割り当てる
    for b in blocks:
        b["items"] = []
        if b["key"] == "review":
            b["items"] = [f"{'概念' if r['item_type'] == 'concept' else '問題'}: {r['name']}" for r in reviews] or \
                         ["期限が来た復習はありません。前日の誤答を見ずに解き直す"]
        elif b["key"] == "input":
            b["items"] = [f"{m['book']} {m['title']} {m['pages']}" for m in materials]
        elif b["key"] in ("concept", "explain"):
            b["items"] = [c["name"] for c in concepts] or ["対象分野の主要用語を1つ選んで説明する"]
        elif b["key"] == "practiceA":
            b["items"] = [f"{q['source'] or '問題'} {q['title']} [{q['stage_label']}]" for q in qa] or \
                         ["対象分野の過去問を数問選んで解く(問題管理に登録すると自動で割り当てられます)"]
        elif b["key"] == "practiceB":
            b["items"] = [f"{q['source'] or '問題'} {q['title']} [{q['stage_label']}]" for q in qb] or \
                         ["選択予定分野の科目B過去問を1問(問題管理に登録すると自動で割り当てられます)"]
        b["done"] = False

    total = sum(b["minutes"] for b in blocks)
    mode_label = C.label(C.PLAN_MODES, mode)
    title = f"{day} {mode_label}({total}分)" + (f" {S.node_label(db, middle['id'])}" if middle else "")
    content = {
        "mode": mode, "mode_label": mode_label, "total_minutes": total, "near_exam": near_exam,
        "focus": {"id": middle["id"], "label": S.node_label(db, middle["id"])} if middle else None,
        "goals": _goals(mode, concepts, qa, qb, min(len(reviews), review_total), middle["name"] if middle else None),
        "materials": materials,
        "scope": scope,
        "blocks": blocks,
        "questions": qa + qb,
        "reviews": reviews,
        "review_total": review_total,
        "deliverables": _deliverables(mode, concepts, qb),
        "evaluation": "時間や問題数ではなく、目標の各項目を「何も見ずに説明・再現できたか」で自己評価する",
    }
    return title, content


def generate(db, data):
    mode = V.choice(data, "mode", "学習プログラム", C.values(C.PLAN_MODES), required=True)
    start = V.iso_date(data, "start_date", "開始日", default=V.today().isoformat())
    days = V.integer(data, "days", "日数", min_value=1, max_value=31) or 1
    focus_id = data.get("focus_id") or None
    if focus_id:
        S.check_node(db, focus_id, "重点分野")
    sample = data.get("sample", "include")
    if sample not in ("include", "exclude", "only"):
        sample = "include"
    replace = bool(data.get("replace_existing", False))
    settings = S.get_settings(db)
    selected_b = [x for x in settings.get("b_fields", "").split(",") if x] or ["B-SEC"]
    exam_date = settings.get("exam_date") or ""

    order = _focus_order(db, focus_id, sample)
    used = {"concepts": set(), "sections": set(), "questions": set(), "reviews": set()}
    created = []
    with db.transaction():
        for i in range(days):
            d = (date.fromisoformat(start) + timedelta(days=i)).isoformat()
            near = bool(exam_date) and 0 <= (date.fromisoformat(exam_date) - date.fromisoformat(d)).days <= 30
            focus_mid = order[i % len(order)] if order else None
            title, content = generate_day(db, mode, d, focus_mid, used, sample, near, selected_b)
            if replace:
                db.execute("DELETE FROM plans WHERE plan_date=? AND mode=? AND status='planned'", (d, mode))
            cur = db.execute("INSERT INTO plans(plan_date, mode, title, content, status, created_at) VALUES (?,?,?,?,?,?)",
                             (d, mode, title, json.dumps(content, ensure_ascii=False), "planned", V.now_iso()))
            created.append(cur.lastrowid)
    return [get_plan(db, pid) for pid in created]


def _decode(row):
    row["content"] = json.loads(row["content"])
    return row


def list_plans(db, date_from=None, date_to=None, status=None):
    sql = "SELECT * FROM plans WHERE 1=1"
    params = []
    if date_from:
        sql += " AND plan_date >= ?"
        params.append(date_from)
    if date_to:
        sql += " AND plan_date <= ?"
        params.append(date_to)
    if status:
        sql += " AND status = ?"
        params.append(status)
    rows = [_decode(r) for r in db.query(sql + " ORDER BY plan_date DESC, id DESC", params)]
    for r in rows:
        blocks = r["content"].get("blocks", [])
        r["progress"] = round(sum(1 for b in blocks if b.get("done")) / len(blocks), 3) if blocks else 0
    return rows


def get_plan(db, pid):
    row = db.one("SELECT * FROM plans WHERE id=?", (pid,))
    if not row:
        raise V.NotFound("学習計画が見つかりません")
    return _decode(row)


def update_plan(db, pid, data):
    plan = get_plan(db, pid)
    content = plan["content"]
    status = V.choice(data, "status", "状態", ["planned", "done", "skipped"], default=plan["status"])
    reflection = V.text(data, "reflection", "振り返り", max_len=3000, default=plan["reflection"]) \
        if "reflection" in data else plan["reflection"]
    done = data.get("done_blocks")
    if done is not None:
        if not isinstance(done, list) or any(not isinstance(i, int) or isinstance(i, bool) for i in done):
            raise V.ValidationError("完了ブロックは番号の配列で指定してください", "done_blocks")
        n = len(content.get("blocks", []))
        if any(i < 0 or i >= n for i in done):
            raise V.ValidationError("完了ブロックの番号が範囲外です", "done_blocks")
        for i, b in enumerate(content["blocks"]):
            b["done"] = i in done
    db.execute("UPDATE plans SET status=?, reflection=?, content=? WHERE id=?",
               (status, reflection, json.dumps(content, ensure_ascii=False), pid))
    return get_plan(db, pid)


def delete_plan(db, pid):
    get_plan(db, pid)
    db.execute("DELETE FROM plans WHERE id=?", (pid,))
    return {"deleted": pid}


def to_markdown(plan):
    """計画を印刷・共有用の Markdown に変換する。"""
    c = plan["content"]
    lines = [f"# {plan['title']}", ""]
    lines += ["## 学習目標"] + [f"- {g}" for g in c["goals"]] + [""]
    lines += ["## 使用教材"] + ([f"- {m['book']} {m['title']} {m['pages']}" for m in c["materials"]] or ["- (なし)"]) + [""]
    lines += ["## 対象範囲"] + ([f"- {s['label']}" for s in c["scope"]] or ["- (なし)"]) + [""]
    lines += ["## 時間配分", "", "| 区分 | 分 | 内容 | 対象 |", "|---|---:|---|---|"]
    for b in c["blocks"]:
        lines.append(f"| {b['label']} | {b['minutes']} | {b['how']} | {' / '.join(b['items'])} |")
    lines += ["", f"合計 {c['total_minutes']}分", ""]
    lines += ["## 確認問題"] + ([f"- [{q['exam_part']}] {q['source']} {q['title']} (現在: {q['stage_label']})"
                                 for q in c["questions"]] or ["- (登録問題なし)"]) + [""]
    lines += ["## 成果物"] + [f"- {d}" for d in c["deliverables"]] + [""]
    lines += ["## 評価の観点", c["evaluation"], ""]
    return "\n".join(lines)
