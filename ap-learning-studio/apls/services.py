"""業務ロジック: 知識体系・概念・参考書・問題・演習・復習・学習記録・設定。"""
from . import constants as C
from . import scheduler
from . import validation as V
from .validation import NotFound, ValidationError


# ---------------------------------------------------------------------------
# 共通
# ---------------------------------------------------------------------------
def sample_clause(sample, alias=""):
    col = f"{alias}.is_sample" if alias else "is_sample"
    if sample == "exclude":
        return f" AND {col} = 0"
    if sample == "only":
        return f" AND {col} = 1"
    return ""


def _require(row, what):
    if row is None:
        raise NotFound(f"{what}が見つかりません")
    return row


# ---------------------------------------------------------------------------
# 知識体系 (シラバス)
# ---------------------------------------------------------------------------
_node_cache = {}


def syllabus_nodes(db):
    key = id(db)
    if key not in _node_cache:
        rows = db.query("SELECT * FROM syllabus_nodes ORDER BY sort_order")
        _node_cache[key] = rows
    return _node_cache[key]


def node_map(db):
    return {n["id"]: n for n in syllabus_nodes(db)}


def descendants(db, node_id):
    """node_id 自身と全子孫の ID 集合。"""
    nodes = syllabus_nodes(db)
    children = {}
    for n in nodes:
        children.setdefault(n["parent_id"], []).append(n["id"])
    out, stack = set(), [node_id]
    while stack:
        cur = stack.pop()
        out.add(cur)
        stack.extend(children.get(cur, []))
    return out


def node_path(db, node_id):
    """ルートから node_id までのノード列。"""
    nm = node_map(db)
    path = []
    cur = nm.get(node_id)
    while cur:
        path.append(cur)
        cur = nm.get(cur["parent_id"])
    return list(reversed(path))


def middle_of(db, node_id):
    for n in node_path(db, node_id):
        if n["level"] == "middle":
            return n["id"]
    return None


def node_label(db, node_id):
    if not node_id:
        return ""
    nm = node_map(db)
    n = nm.get(node_id)
    if not n:
        return node_id
    if n["level"] == "minor":
        parent = nm.get(n["parent_id"])
        return f"{n['code']} {parent['name']} > {n['name']}" if parent else n["name"]
    if n["level"] == "middle":
        return f"中{n['code']} {n['name']}"
    if n["level"] == "major":
        return f"大{n['code']} {n['name']}"
    return n["name"]


def check_node(db, node_id, label="シラバス分類", required=False):
    if not node_id:
        if required:
            raise ValidationError(f"{label}を選択してください", "syllabus_id")
        return None
    if node_id not in node_map(db):
        raise ValidationError(f"{label}が存在しません: {node_id}", "syllabus_id")
    return node_id


def syllabus_tree(db, sample="include"):
    """各ノードに概念数・平均理解度・問題数・再現率などを集計したツリー。"""
    sc = sample_clause(sample)
    concepts = db.query(f"SELECT syllabus_id, understanding FROM concepts WHERE 1=1{sc}")
    questions = db.query(f"SELECT syllabus_id, stage FROM questions WHERE syllabus_id IS NOT NULL{sc}")
    sections = db.query(f"SELECT syllabus_id, status, page_start, page_end FROM book_sections "
                        f"WHERE syllabus_id IS NOT NULL AND in_scope = 1{sc}")
    nodes = [dict(n) for n in syllabus_nodes(db)]
    nm = {n["id"]: n for n in nodes}
    for n in nodes:
        n.update({"concepts": 0, "understanding_sum": 0, "explainable": 0, "questions": 0,
                  "attempted": 0, "reproducible": 0, "sections": 0, "sections_read": 0, "children": []})

    def bubble(node_id, fn):
        cur = nm.get(node_id)
        while cur:
            fn(cur)
            cur = nm.get(cur["parent_id"])

    for c in concepts:
        def f(n, c=c):
            n["concepts"] += 1
            n["understanding_sum"] += c["understanding"]
            n["explainable"] += 1 if c["understanding"] >= 3 else 0
        bubble(c["syllabus_id"], f)
    for q in questions:
        def f(n, q=q):
            n["questions"] += 1
            n["attempted"] += 1 if q["stage"] > 0 else 0
            n["reproducible"] += 1 if q["stage"] >= 3 else 0
        bubble(q["syllabus_id"], f)
    for s in sections:
        def f(n, s=s):
            n["sections"] += 1
            n["sections_read"] += 1 if s["status"] == "read" else 0
        bubble(s["syllabus_id"], f)

    roots = []
    for n in nodes:
        n["avg_understanding"] = round(n["understanding_sum"] / n["concepts"], 2) if n["concepts"] else None
        n["reproduction_rate"] = round(n["reproducible"] / n["questions"], 3) if n["questions"] else None
        if n["parent_id"]:
            nm[n["parent_id"]]["children"].append(n)
        else:
            roots.append(n)
    return roots


# ---------------------------------------------------------------------------
# 概念
# ---------------------------------------------------------------------------
def _prereq_map(db):
    m = {}
    for r in db.query("SELECT concept_id, prereq_id FROM concept_prereqs"):
        m.setdefault(r["concept_id"], []).append(r["prereq_id"])
    return m


def list_concepts(db, q=None, syllabus_id=None, level=None, sample="include", sort="syllabus"):
    sql = "SELECT * FROM concepts WHERE 1=1" + sample_clause(sample)
    params = []
    if syllabus_id:
        ids = sorted(descendants(db, syllabus_id))
        sql += f" AND syllabus_id IN ({','.join('?' * len(ids))})"
        params += ids
    if level not in (None, ""):
        sql += " AND understanding = ?"
        params.append(int(level))
    if q:
        sql += " AND (name LIKE ? OR keywords LIKE ? OR summary LIKE ?)"
        like = f"%{q}%"
        params += [like, like, like]
    rows = db.query(sql, params)
    pm = _prereq_map(db)
    dependents = {}
    for cid, plist in pm.items():
        for p in plist:
            dependents.setdefault(p, []).append(cid)
    nm = node_map(db)
    reviews = {r["item_id"]: r for r in db.query("SELECT * FROM review_items WHERE item_type='concept'")}
    by_id = {r["id"]: r for r in db.query("SELECT id, understanding FROM concepts")}
    for r in rows:
        r["prereq_ids"] = pm.get(r["id"], [])
        r["dependent_ids"] = dependents.get(r["id"], [])
        r["unmet_prereqs"] = sum(1 for p in r["prereq_ids"] if by_id.get(p, {}).get("understanding", 0) < 2)
        r["syllabus_label"] = node_label(db, r["syllabus_id"])
        r["middle_id"] = middle_of(db, r["syllabus_id"])
        r["sort_order"] = nm.get(r["syllabus_id"], {}).get("sort_order", 0)
        rv = reviews.get(r["id"])
        r["due_on"] = rv["due_on"] if rv else None
    if sort == "name":
        rows.sort(key=lambda r: r["name"])
    elif sort == "understanding":
        rows.sort(key=lambda r: (r["understanding"], r["sort_order"]))
    else:
        rows.sort(key=lambda r: (r["sort_order"], r["id"]))
    return rows


def ancestors_chain(db, concept_id):
    """前提概念を再帰的にたどり、[{id, depth}] を返す (depth=1 が直接の前提)。"""
    pm = _prereq_map(db)
    depth = {}
    frontier = [(p, 1) for p in pm.get(concept_id, [])]
    while frontier:
        cid, d = frontier.pop(0)
        if cid in depth and depth[cid] <= d:
            continue
        depth[cid] = d
        frontier.extend((p, d + 1) for p in pm.get(cid, []))
    return depth


def _would_cycle(db, concept_id, prereq_ids):
    pm = _prereq_map(db)
    pm[concept_id] = list(prereq_ids)
    seen, stack = set(), list(prereq_ids)
    while stack:
        cur = stack.pop()
        if cur == concept_id:
            return True
        if cur in seen:
            continue
        seen.add(cur)
        stack.extend(pm.get(cur, []))
    return False


def get_concept(db, cid):
    c = _require(db.one("SELECT * FROM concepts WHERE id=?", (cid,)), "概念")
    c["syllabus_label"] = node_label(db, c["syllabus_id"])
    c["syllabus_path"] = [{"id": n["id"], "name": n["name"], "level": n["level"]} for n in node_path(db, c["syllabus_id"])]
    c["prereqs"] = db.query("SELECT c.id, c.name, c.understanding FROM concept_prereqs p JOIN concepts c ON c.id=p.prereq_id "
                            "WHERE p.concept_id=? ORDER BY c.name", (cid,))
    c["dependents"] = db.query("SELECT c.id, c.name, c.understanding FROM concept_prereqs p JOIN concepts c ON c.id=p.concept_id "
                               "WHERE p.prereq_id=? ORDER BY c.name", (cid,))
    chain = ancestors_chain(db, cid)
    if chain:
        ids = list(chain.keys())
        rows = db.query(f"SELECT id, name, understanding FROM concepts WHERE id IN ({','.join('?' * len(ids))})", ids)
        for r in rows:
            r["depth"] = chain[r["id"]]
        rows.sort(key=lambda r: (-r["depth"], r["name"]))
        c["prereq_chain"] = rows
    else:
        c["prereq_chain"] = []
    c["unmet_prereqs"] = [r for r in c["prereq_chain"] if r["understanding"] < 2]
    c["logs"] = db.query("SELECT * FROM understanding_logs WHERE concept_id=? ORDER BY id DESC LIMIT 50", (cid,))
    c["questions"] = db.query("SELECT q.id, q.title, q.exam_part, q.stage, q.source FROM question_concepts qc "
                              "JOIN questions q ON q.id=qc.question_id WHERE qc.concept_id=? ORDER BY q.id", (cid,))
    c["sections"] = db.query("SELECT s.id, s.title, s.page_start, s.page_end, s.status, b.title AS book_title, b.id AS book_id "
                             "FROM section_concepts sc JOIN book_sections s ON s.id=sc.section_id "
                             "JOIN books b ON b.id=s.book_id WHERE sc.concept_id=? ORDER BY b.id, s.page_start", (cid,))
    c["review"] = db.one("SELECT * FROM review_items WHERE item_type='concept' AND item_id=?", (cid,))
    return c


def _concept_fields(db, data, partial=False):
    out = {}
    if not partial or "name" in data:
        out["name"] = V.text(data, "name", "概念名", required=True, max_len=100)
    if not partial or "syllabus_id" in data:
        out["syllabus_id"] = check_node(db, data.get("syllabus_id"), required=True)
    for key, label, mx in (("summary", "要約", 500), ("detail", "詳細解説", 10000),
                           ("keywords", "キーワード", 300), ("my_explanation", "自分の言葉での説明", 3000)):
        if not partial or key in data:
            out[key] = V.text(data, key, label, max_len=mx)
    return out


def _set_prereqs(db, cid, prereq_ids):
    if prereq_ids is None:
        return
    if cid in prereq_ids:
        raise ValidationError("自分自身を前提概念にはできません", "prereq_ids")
    if prereq_ids:
        found = db.query(f"SELECT id FROM concepts WHERE id IN ({','.join('?' * len(prereq_ids))})", prereq_ids)
        if len(found) != len(prereq_ids):
            raise ValidationError("存在しない前提概念が指定されています", "prereq_ids")
    if _would_cycle(db, cid, prereq_ids):
        raise ValidationError("前提関係が循環します(AがBの前提で、BがAの前提になる等)。関係を見直してください", "prereq_ids")
    db.execute("DELETE FROM concept_prereqs WHERE concept_id=?", (cid,))
    for p in prereq_ids:
        db.execute("INSERT INTO concept_prereqs(concept_id, prereq_id) VALUES (?,?)", (cid, p))


def create_concept(db, data, is_sample=0):
    f = _concept_fields(db, data)
    prereqs = V.id_list(data, "prereq_ids", "前提概念") or []
    now = V.now_iso()
    with db.transaction():
        cur = db.execute("INSERT INTO concepts(name, syllabus_id, summary, detail, keywords, my_explanation, is_sample, "
                         "created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
                         (f["name"], f["syllabus_id"], f["summary"], f["detail"], f["keywords"], f["my_explanation"],
                          is_sample, now, now))
        cid = cur.lastrowid
        _set_prereqs(db, cid, prereqs)
    return get_concept(db, cid)


def update_concept(db, cid, data):
    _require(db.one("SELECT id FROM concepts WHERE id=?", (cid,)), "概念")
    f = _concept_fields(db, data, partial=True)
    prereqs = V.id_list(data, "prereq_ids", "前提概念")
    with db.transaction():
        if f:
            f["updated_at"] = V.now_iso()
            sets = ", ".join(f"{k}=?" for k in f)
            db.execute(f"UPDATE concepts SET {sets} WHERE id=?", (*f.values(), cid))
        _set_prereqs(db, cid, prereqs)
        cur = db.one("SELECT understanding, my_explanation FROM concepts WHERE id=?", (cid,))
        if cur["understanding"] >= C.EXPLANATION_REQUIRED_LEVEL and len(cur["my_explanation"]) < 10:
            raise ValidationError("理解度「自力説明」以上の概念は、自分の言葉での説明(10文字以上)を残してください", "my_explanation")
    return get_concept(db, cid)


def delete_concept(db, cid):
    _require(db.one("SELECT id FROM concepts WHERE id=?", (cid,)), "概念")
    with db.transaction():
        db.execute("DELETE FROM review_items WHERE item_type='concept' AND item_id=?", (cid,))
        db.execute("DELETE FROM concepts WHERE id=?", (cid,))
    return {"deleted": cid}


def set_understanding(db, cid, data):
    c = _require(db.one("SELECT * FROM concepts WHERE id=?", (cid,)), "概念")
    level = V.integer(data, "level", "理解度", required=True, min_value=0, max_value=4)
    note = V.text(data, "note", "メモ", max_len=1000)
    explanation = data.get("my_explanation")
    if explanation is not None:
        explanation = V.text(data, "my_explanation", "自分の言葉での説明", max_len=3000)
    else:
        explanation = c["my_explanation"]
    if level >= C.EXPLANATION_REQUIRED_LEVEL and len(explanation) < 10:
        raise ValidationError("「自力説明」以上にするには、何も見ずに書いた自分の言葉での説明(10文字以上)が必要です",
                              "my_explanation")
    on = V.iso_date(data, "date", "日付", default=V.today().isoformat())
    with db.transaction():
        db.execute("UPDATE concepts SET understanding=?, my_explanation=?, updated_at=? WHERE id=?",
                   (level, explanation, V.now_iso(), cid))
        db.execute("INSERT INTO understanding_logs(concept_id, level, prev_level, note, logged_on, is_sample) "
                   "VALUES (?,?,?,?,?,?)", (cid, level, c["understanding"], note, on, c["is_sample"]))
        if level >= 1:
            rating = scheduler.rating_from_understanding(c["understanding"], level)
            apply_review(db, "concept", cid, rating, on, c["is_sample"], log=False)
    return get_concept(db, cid)


# ---------------------------------------------------------------------------
# 参考書・節
# ---------------------------------------------------------------------------
def _merge_ranges(ranges):
    ranges = sorted(ranges)
    merged = []
    for s, e in ranges:
        if merged and s <= merged[-1][1] + 1:
            merged[-1][1] = max(merged[-1][1], e)
        else:
            merged.append([s, e])
    return sum(e - s + 1 for s, e in merged)


def list_books(db, sample="include", q=None):
    sql = "SELECT * FROM books WHERE 1=1" + sample_clause(sample)
    params = []
    if q:
        sql += " AND (title LIKE ? OR author LIKE ? OR publisher LIKE ?)"
        params += [f"%{q}%"] * 3
    books = db.query(sql + " ORDER BY id", params)
    for b in books:
        secs = db.query("SELECT * FROM book_sections WHERE book_id=?", (b["id"],))
        scope = [(s["page_start"], s["page_end"]) for s in secs if s["in_scope"]]
        read = [(s["page_start"], s["page_end"]) for s in secs if s["in_scope"] and s["status"] == "read"]
        b["section_count"] = len(secs)
        b["scope_pages"] = _merge_ranges(scope)
        b["read_pages"] = _merge_ranges(read)
        b["progress"] = round(b["read_pages"] / b["scope_pages"], 3) if b["scope_pages"] else None
    return books


def get_book(db, bid):
    b = _require(db.one("SELECT * FROM books WHERE id=?", (bid,)), "参考書")
    b["sections"] = list_sections(db, bid)
    return b


def list_sections(db, bid):
    secs = db.query("SELECT * FROM book_sections WHERE book_id=? ORDER BY sort_order, page_start, id", (bid,))
    links = {}
    for r in db.query("SELECT sc.section_id, c.id, c.name, c.understanding FROM section_concepts sc "
                      "JOIN concepts c ON c.id=sc.concept_id"):
        links.setdefault(r["section_id"], []).append({"id": r["id"], "name": r["name"], "understanding": r["understanding"]})
    for s in secs:
        s["concepts"] = links.get(s["id"], [])
        s["concept_ids"] = [c["id"] for c in s["concepts"]]
        s["syllabus_label"] = node_label(db, s["syllabus_id"])
    return secs


def _book_fields(data, partial=False):
    out = {}
    if not partial or "title" in data:
        out["title"] = V.text(data, "title", "書名", required=True, max_len=200)
    for key, label, mx in (("author", "著者", 200), ("publisher", "出版社", 100), ("edition", "版・年度", 50),
                           ("note", "メモ", 2000)):
        if not partial or key in data:
            out[key] = V.text(data, key, label, max_len=mx)
    if not partial or "total_pages" in data:
        out["total_pages"] = V.integer(data, "total_pages", "総ページ数", min_value=1, max_value=5000)
    if not partial or "owned" in data:
        owned = data.get("owned", True)
        out["owned"] = 1 if owned in (True, 1, "1", "true") else 0
    return out


def create_book(db, data, is_sample=0):
    f = _book_fields(data)
    now = V.now_iso()
    cur = db.execute("INSERT INTO books(title, author, publisher, edition, total_pages, owned, note, is_sample, created_at, updated_at) "
                     "VALUES (?,?,?,?,?,?,?,?,?,?)",
                     (f["title"], f["author"], f["publisher"], f["edition"], f["total_pages"], f["owned"], f["note"],
                      is_sample, now, now))
    return get_book(db, cur.lastrowid)


def update_book(db, bid, data):
    _require(db.one("SELECT id FROM books WHERE id=?", (bid,)), "参考書")
    f = _book_fields(data, partial=True)
    if "total_pages" in f and f["total_pages"]:
        mx = db.scalar("SELECT MAX(page_end) FROM book_sections WHERE book_id=?", (bid,))
        if mx and mx > f["total_pages"]:
            raise ValidationError(f"登録済みの節が{mx}ページまであるため、総ページ数を{f['total_pages']}にはできません", "total_pages")
    if f:
        f["updated_at"] = V.now_iso()
        db.execute(f"UPDATE books SET {', '.join(k + '=?' for k in f)} WHERE id=?", (*f.values(), bid))
    return get_book(db, bid)


def delete_book(db, bid):
    _require(db.one("SELECT id FROM books WHERE id=?", (bid,)), "参考書")
    db.execute("DELETE FROM books WHERE id=?", (bid,))
    return {"deleted": bid}


def _section_fields(db, book, data, partial=False, current=None):
    out = {}
    if not partial or "title" in data:
        out["title"] = V.text(data, "title", "章・節の名前", required=True, max_len=200)
    if not partial or "page_start" in data:
        out["page_start"] = V.integer(data, "page_start", "開始ページ", required=True, min_value=1, max_value=5000)
    if not partial or "page_end" in data:
        out["page_end"] = V.integer(data, "page_end", "終了ページ", required=True, min_value=1, max_value=5000)
    ps = out.get("page_start", current["page_start"] if current else None)
    pe = out.get("page_end", current["page_end"] if current else None)
    if ps is not None and pe is not None and pe < ps:
        raise ValidationError("終了ページは開始ページ以上にしてください", "page_end")
    if book["total_pages"] and pe and pe > book["total_pages"]:
        raise ValidationError(f"終了ページが総ページ数({book['total_pages']})を超えています", "page_end")
    if not partial or "syllabus_id" in data:
        out["syllabus_id"] = check_node(db, data.get("syllabus_id"))
    if not partial or "status" in data:
        out["status"] = V.choice(data, "status", "読書状況", C.values(C.SECTION_STATUSES), default="unread")
        if out["status"] == "read" and not (current and current.get("read_on")):
            out["read_on"] = V.today().isoformat()
    if not partial or "in_scope" in data:
        v = data.get("in_scope", True)
        out["in_scope"] = 1 if v in (True, 1, "1", "true") else 0
    if not partial or "note" in data:
        out["note"] = V.text(data, "note", "メモ", max_len=2000)
    if not partial or "sort_order" in data:
        out["sort_order"] = V.integer(data, "sort_order", "並び順", min_value=0, max_value=100000) or 0
    return out


def _set_section_concepts(db, sid, ids):
    if ids is None:
        return
    if ids:
        found = db.query(f"SELECT id FROM concepts WHERE id IN ({','.join('?' * len(ids))})", ids)
        if len(found) != len(ids):
            raise ValidationError("存在しない概念が指定されています", "concept_ids")
    db.execute("DELETE FROM section_concepts WHERE section_id=?", (sid,))
    for c in ids:
        db.execute("INSERT INTO section_concepts(section_id, concept_id) VALUES (?,?)", (sid, c))


def create_section(db, bid, data, is_sample=0):
    book = _require(db.one("SELECT * FROM books WHERE id=?", (bid,)), "参考書")
    f = _section_fields(db, book, data)
    ids = V.id_list(data, "concept_ids", "関連概念")
    with db.transaction():
        cur = db.execute("INSERT INTO book_sections(book_id, title, page_start, page_end, syllabus_id, status, in_scope, "
                         "read_on, note, sort_order, is_sample) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                         (bid, f["title"], f["page_start"], f["page_end"], f["syllabus_id"], f["status"], f["in_scope"],
                          f.get("read_on"), f["note"], f["sort_order"], is_sample or book["is_sample"]))
        _set_section_concepts(db, cur.lastrowid, ids)
    return db.one("SELECT * FROM book_sections WHERE id=?", (cur.lastrowid,))


def update_section(db, sid, data):
    cur = _require(db.one("SELECT * FROM book_sections WHERE id=?", (sid,)), "章・節")
    book = db.one("SELECT * FROM books WHERE id=?", (cur["book_id"],))
    f = _section_fields(db, book, data, partial=True, current=cur)
    ids = V.id_list(data, "concept_ids", "関連概念")
    with db.transaction():
        if f:
            db.execute(f"UPDATE book_sections SET {', '.join(k + '=?' for k in f)} WHERE id=?", (*f.values(), sid))
        _set_section_concepts(db, sid, ids)
    return db.one("SELECT * FROM book_sections WHERE id=?", (sid,))


def delete_section(db, sid):
    _require(db.one("SELECT id FROM book_sections WHERE id=?", (sid,)), "章・節")
    db.execute("DELETE FROM book_sections WHERE id=?", (sid,))
    return {"deleted": sid}


# ---------------------------------------------------------------------------
# 問題・演習
# ---------------------------------------------------------------------------
B_FIELD_IDS = None


def _b_field_ids():
    from .syllabus import B_FIELDS
    return [b["id"] for b in B_FIELDS]


def list_questions(db, q=None, exam_part=None, stage=None, syllabus_id=None, b_field=None, sample="include",
                   sort="id", due_only=False):
    sql = "SELECT * FROM questions WHERE 1=1" + sample_clause(sample)
    params = []
    if exam_part:
        sql += " AND exam_part=?"
        params.append(exam_part)
    if stage not in (None, ""):
        sql += " AND stage=?"
        params.append(int(stage))
    if b_field:
        sql += " AND b_field=?"
        params.append(b_field)
    if syllabus_id:
        ids = sorted(descendants(db, syllabus_id))
        sql += f" AND syllabus_id IN ({','.join('?' * len(ids))})"
        params += ids
    if q:
        sql += " AND (title LIKE ? OR source LIKE ? OR memo LIKE ?)"
        params += [f"%{q}%"] * 3
    rows = db.query(sql, params)
    stats = {r["question_id"]: r for r in db.query(
        "SELECT question_id, COUNT(*) AS attempts, SUM(result='correct') AS corrects, MAX(attempted_on) AS last_on "
        "FROM attempts GROUP BY question_id")}
    reviews = {r["item_id"]: r["due_on"] for r in db.query("SELECT item_id, due_on FROM review_items WHERE item_type='question'")}
    concept_links = {}
    for r in db.query("SELECT question_id, concept_id FROM question_concepts"):
        concept_links.setdefault(r["question_id"], []).append(r["concept_id"])
    last_cause = {}
    # 直近の演習の誤答原因 (最新が正解なら None)
    for r in db.query("SELECT question_id, error_cause FROM attempts ORDER BY attempted_on, id"):
        last_cause[r["question_id"]] = r["error_cause"]
    nm = node_map(db)
    for r in rows:
        s = stats.get(r["id"], {})
        r["attempts"] = s.get("attempts", 0) or 0
        r["corrects"] = s.get("corrects", 0) or 0
        r["last_on"] = s.get("last_on")
        r["due_on"] = reviews.get(r["id"])
        r["concept_ids"] = concept_links.get(r["id"], [])
        r["last_error_cause"] = last_cause.get(r["id"])
        r["syllabus_label"] = node_label(db, r["syllabus_id"])
        r["middle_id"] = middle_of(db, r["syllabus_id"]) if r["syllabus_id"] else None
        r["sort_order"] = nm.get(r["syllabus_id"], {}).get("sort_order", 9999)
    if due_only:
        t = V.today().isoformat()
        rows = [r for r in rows if r["due_on"] and r["due_on"] <= t]
    keyf = {
        "stage": lambda r: (r["stage"], r["id"]),
        "syllabus": lambda r: (r["sort_order"], r["id"]),
        "last": lambda r: (r["last_on"] or "", r["id"]),
        "source": lambda r: (r["source"], r["id"]),
    }.get(sort, lambda r: r["id"])
    rows.sort(key=keyf)
    return rows


def get_question(db, qid):
    qn = _require(db.one("SELECT * FROM questions WHERE id=?", (qid,)), "問題")
    qn["syllabus_label"] = node_label(db, qn["syllabus_id"])
    qn["concepts"] = db.query("SELECT c.id, c.name, c.understanding FROM question_concepts qc JOIN concepts c "
                              "ON c.id=qc.concept_id WHERE qc.question_id=? ORDER BY c.name", (qid,))
    qn["concept_ids"] = [c["id"] for c in qn["concepts"]]
    qn["attempt_list"] = db.query("SELECT * FROM attempts WHERE question_id=? ORDER BY attempted_on DESC, id DESC", (qid,))
    qn["review"] = db.one("SELECT * FROM review_items WHERE item_type='question' AND item_id=?", (qid,))
    # 前提概念のうち未習得のもの (誤答時の学び直し候補)
    unmet = {}
    for c in qn["concepts"]:
        for pid, depth in ancestors_chain(db, c["id"]).items():
            unmet[pid] = min(depth, unmet.get(pid, 99))
        if c["understanding"] < 2:
            unmet[c["id"]] = 0
    if unmet:
        ids = list(unmet)
        rows = db.query(f"SELECT id, name, understanding FROM concepts WHERE id IN ({','.join('?' * len(ids))}) "
                        "AND understanding < 2", ids)
        for r in rows:
            r["depth"] = unmet[r["id"]]
        qn["unmet_concepts"] = sorted(rows, key=lambda r: (-r["depth"], r["name"]))
    else:
        qn["unmet_concepts"] = []
    return qn


def _question_fields(db, data, partial=False):
    out = {}
    if not partial or "exam_part" in data:
        out["exam_part"] = V.choice(data, "exam_part", "科目", ["A", "B"], required=True)
    if not partial or "title" in data:
        out["title"] = V.text(data, "title", "問題名・テーマ", required=True, max_len=200)
    for key, label, mx in (("source", "出典(年度・期・問番号)", 100), ("memo", "メモ", 3000),
                           ("explanation", "自分の言葉での解説", 5000), ("book_ref", "参考書の該当箇所", 200)):
        if not partial or key in data:
            out[key] = V.text(data, key, label, max_len=mx)
    if not partial or "syllabus_id" in data:
        out["syllabus_id"] = check_node(db, data.get("syllabus_id"))
    if not partial or "b_field" in data:
        out["b_field"] = V.choice(data, "b_field", "科目Bの分野", _b_field_ids())
    return out


def _set_question_concepts(db, qid, ids):
    if ids is None:
        return
    if ids:
        found = db.query(f"SELECT id FROM concepts WHERE id IN ({','.join('?' * len(ids))})", ids)
        if len(found) != len(ids):
            raise ValidationError("存在しない概念が指定されています", "concept_ids")
    db.execute("DELETE FROM question_concepts WHERE question_id=?", (qid,))
    for c in ids:
        db.execute("INSERT INTO question_concepts(question_id, concept_id) VALUES (?,?)", (qid, c))


def create_question(db, data, is_sample=0):
    f = _question_fields(db, data)
    if f["exam_part"] == "A":
        f["b_field"] = None
    ids = V.id_list(data, "concept_ids", "関連概念")
    now = V.now_iso()
    with db.transaction():
        cur = db.execute("INSERT INTO questions(exam_part, source, title, syllabus_id, b_field, memo, explanation, book_ref, "
                         "is_sample, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                         (f["exam_part"], f["source"], f["title"], f["syllabus_id"], f["b_field"], f["memo"],
                          f["explanation"], f["book_ref"], is_sample, now, now))
        _set_question_concepts(db, cur.lastrowid, ids)
    return get_question(db, cur.lastrowid)


def update_question(db, qid, data):
    cur = _require(db.one("SELECT * FROM questions WHERE id=?", (qid,)), "問題")
    f = _question_fields(db, data, partial=True)
    if f.get("exam_part", cur["exam_part"]) == "A":
        f["b_field"] = None
    if "explanation" in f and cur["stage"] >= C.EXPLAIN_REQUIRED_STAGE and len(f["explanation"]) < 10:
        raise ValidationError("「自力説明可能」の問題は、自分の言葉での解説(10文字以上)を残してください", "explanation")
    ids = V.id_list(data, "concept_ids", "関連概念")
    with db.transaction():
        if f:
            f["updated_at"] = V.now_iso()
            db.execute(f"UPDATE questions SET {', '.join(k + '=?' for k in f)} WHERE id=?", (*f.values(), qid))
        _set_question_concepts(db, qid, ids)
    return get_question(db, qid)


def delete_question(db, qid):
    _require(db.one("SELECT id FROM questions WHERE id=?", (qid,)), "問題")
    with db.transaction():
        db.execute("DELETE FROM review_items WHERE item_type='question' AND item_id=?", (qid,))
        db.execute("DELETE FROM questions WHERE id=?", (qid,))
    return {"deleted": qid}


def suggest_stage(result, current_stage):
    """結果から段階の初期値を提案する (利用者が変更可能)。"""
    if result == "correct":
        return max(3, current_stage) if current_stage >= 3 else 3
    if result == "partial":
        return 2
    return 1


def record_attempt(db, qid, data):
    qn = _require(db.one("SELECT * FROM questions WHERE id=?", (qid,)), "問題")
    result = V.choice(data, "result", "結果", C.values(C.RESULTS), required=True)
    stage_after = V.integer(data, "stage_after", "演習後の段階", min_value=1, max_value=4)
    if stage_after is None:
        stage_after = suggest_stage(result, qn["stage"])
    if result == "incorrect" and stage_after >= 3:
        raise ValidationError("不正解の場合、段階は「解説理解」以下を選んでください(自力正解・自力説明可能は正解時のみ)", "stage_after")
    if result == "partial" and stage_after >= 4:
        raise ValidationError("部分正解の場合、「自力説明可能」は選べません", "stage_after")
    error_cause = V.choice(data, "error_cause", "誤答原因", C.values(C.ERROR_CAUSES))
    if result != "correct" and not error_cause:
        raise ValidationError("不正解・部分正解の場合は誤答原因を選んでください", "error_cause")
    if result == "correct":
        error_cause = error_cause if error_cause in ("careless", "time_shortage", "other") else None
    minutes = V.integer(data, "minutes", "所要時間(分)", min_value=0, max_value=600)
    max_score = 100
    score = V.integer(data, "score", "得点(%)", min_value=0, max_value=max_score)
    note = V.text(data, "note", "メモ", max_len=3000)
    on = V.iso_date(data, "attempted_on", "演習日", default=V.today().isoformat())
    if on > V.today().isoformat():
        raise ValidationError("演習日に未来の日付は指定できません", "attempted_on")
    explanation = data.get("explanation")
    if explanation is not None:
        explanation = V.text(data, "explanation", "自分の言葉での解説", max_len=5000)
    else:
        explanation = qn["explanation"]
    if stage_after >= C.EXPLAIN_REQUIRED_STAGE and len(explanation) < 10:
        raise ValidationError("「自力説明可能」にするには、正解の根拠を自分の言葉で書いた解説(10文字以上)が必要です", "explanation")
    with db.transaction():
        cur = db.execute("INSERT INTO attempts(question_id, attempted_on, result, stage_before, stage_after, minutes, score, "
                         "error_cause, note, is_sample) VALUES (?,?,?,?,?,?,?,?,?,?)",
                         (qid, on, result, qn["stage"], stage_after, minutes, score, error_cause, note, qn["is_sample"]))
        db.execute("UPDATE questions SET stage=?, explanation=?, updated_at=? WHERE id=?",
                   (stage_after, explanation, V.now_iso(), qid))
        rating = scheduler.rating_from_attempt(result, stage_after)
        apply_review(db, "question", qid, rating, on, qn["is_sample"], log=True)
    out = get_question(db, qid)
    out["attempt_id"] = cur.lastrowid
    return out


def delete_attempt(db, aid):
    a = _require(db.one("SELECT * FROM attempts WHERE id=?", (aid,)), "演習記録")
    latest = db.scalar("SELECT id FROM attempts WHERE question_id=? ORDER BY attempted_on DESC, id DESC LIMIT 1",
                       (a["question_id"],))
    if latest != aid:
        raise ValidationError("削除できるのは最新の演習記録のみです(段階の整合性を保つため)")
    with db.transaction():
        db.execute("DELETE FROM attempts WHERE id=?", (aid,))
        db.execute("UPDATE questions SET stage=?, updated_at=? WHERE id=?", (a["stage_before"], V.now_iso(), a["question_id"]))
    return {"deleted": aid}


def list_attempts(db, date_from=None, date_to=None, sample="include", limit=500):
    sql = ("SELECT a.*, q.title, q.exam_part, q.syllabus_id, q.source FROM attempts a JOIN questions q ON q.id=a.question_id "
           "WHERE 1=1" + sample_clause(sample, "a"))
    params = []
    if date_from:
        sql += " AND a.attempted_on >= ?"
        params.append(date_from)
    if date_to:
        sql += " AND a.attempted_on <= ?"
        params.append(date_to)
    sql += " ORDER BY a.attempted_on DESC, a.id DESC LIMIT ?"
    params.append(int(limit))
    return db.query(sql, params)


# ---------------------------------------------------------------------------
# 復習
# ---------------------------------------------------------------------------
def apply_review(db, item_type, item_id, rating, on, is_sample=0, log=True):
    cur = db.one("SELECT * FROM review_items WHERE item_type=? AND item_id=?", (item_type, item_id))
    state = cur or {"interval_days": 0, "ease": scheduler.DEFAULT_EASE, "reps": 0, "lapses": 0}
    ns = scheduler.next_state(state, rating, on)
    if cur:
        db.execute("UPDATE review_items SET due_on=?, interval_days=?, ease=?, reps=?, lapses=?, last_reviewed_on=?, "
                   "last_rating=? WHERE id=?",
                   (ns["due_on"], ns["interval_days"], ns["ease"], ns["reps"], ns["lapses"], on, rating, cur["id"]))
        rid = cur["id"]
    else:
        rid = db.execute("INSERT INTO review_items(item_type, item_id, due_on, interval_days, ease, reps, lapses, "
                         "last_reviewed_on, last_rating, is_sample) VALUES (?,?,?,?,?,?,?,?,?,?)",
                         (item_type, item_id, ns["due_on"], ns["interval_days"], ns["ease"], ns["reps"], ns["lapses"],
                          on, rating, is_sample)).lastrowid
    if log:
        db.execute("INSERT INTO review_logs(review_item_id, reviewed_on, rating, interval_days, is_sample) VALUES (?,?,?,?,?)",
                   (rid, on, rating, ns["interval_days"], is_sample))
    return ns


def list_reviews(db, until=None, sample="include"):
    until = until or V.today().isoformat()
    rows = db.query("SELECT * FROM review_items WHERE due_on <= ?" + sample_clause(sample) + " ORDER BY due_on, id", (until,))
    concepts = {r["id"]: r for r in db.query("SELECT id, name, understanding, syllabus_id, summary FROM concepts")}
    questions = {r["id"]: r for r in db.query("SELECT id, title, stage, exam_part, source, syllabus_id FROM questions")}
    today = V.today().isoformat()
    out = []
    for r in rows:
        if r["item_type"] == "concept":
            c = concepts.get(r["item_id"])
            if not c:
                continue
            r.update({"name": c["name"], "level": c["understanding"], "summary": c["summary"],
                      "syllabus_label": node_label(db, c["syllabus_id"])})
        else:
            q = questions.get(r["item_id"])
            if not q:
                continue
            r.update({"name": q["title"], "level": q["stage"], "summary": q["source"], "exam_part": q["exam_part"],
                      "syllabus_label": node_label(db, q["syllabus_id"])})
        r["overdue_days"] = (_d(today) - _d(r["due_on"])).days
        out.append(r)
    return out


def _d(s):
    from datetime import date
    return date.fromisoformat(s)


def complete_review(db, rid, data):
    r = _require(db.one("SELECT * FROM review_items WHERE id=?", (rid,)), "復習項目")
    rating = V.integer(data, "rating", "復習結果", required=True, min_value=0, max_value=3)
    on = V.today().isoformat()
    with db.transaction():
        ns = apply_review(db, r["item_type"], r["item_id"], rating, on, r["is_sample"], log=True)
        if r["item_type"] == "concept" and rating == 0:
            # 忘れていた概念は理解度を「読んで理解」以下に戻す (再現性を正直に記録する)
            c = db.one("SELECT understanding, is_sample FROM concepts WHERE id=?", (r["item_id"],))
            if c and c["understanding"] > 2:
                db.execute("UPDATE concepts SET understanding=2, updated_at=? WHERE id=?", (V.now_iso(), r["item_id"]))
                db.execute("INSERT INTO understanding_logs(concept_id, level, prev_level, note, logged_on, is_sample) "
                           "VALUES (?,?,?,?,?,?)", (r["item_id"], 2, c["understanding"], "復習で想起できず自動調整", on,
                                                    c["is_sample"]))
    return ns


def review_forecast(db, days=14, sample="include"):
    from datetime import timedelta
    start = V.today()
    rows = db.query("SELECT due_on FROM review_items WHERE 1=1" + sample_clause(sample))
    out = []
    for i in range(days):
        d = (start + timedelta(days=i)).isoformat()
        if i == 0:
            n = sum(1 for r in rows if r["due_on"] <= d)
        else:
            n = sum(1 for r in rows if r["due_on"] == d)
        out.append({"date": d, "count": n})
    return out


# ---------------------------------------------------------------------------
# 学習記録
# ---------------------------------------------------------------------------
def list_sessions(db, date_from=None, date_to=None, sample="include"):
    sql = "SELECT * FROM study_sessions WHERE 1=1" + sample_clause(sample)
    params = []
    if date_from:
        sql += " AND studied_on >= ?"
        params.append(date_from)
    if date_to:
        sql += " AND studied_on <= ?"
        params.append(date_to)
    rows = db.query(sql + " ORDER BY studied_on DESC, id DESC", params)
    books = {b["id"]: b["title"] for b in db.query("SELECT id, title FROM books")}
    for r in rows:
        r["syllabus_label"] = node_label(db, r["syllabus_id"])
        r["book_title"] = books.get(r["book_id"], "")
    return rows


def _session_fields(db, data):
    f = {
        "studied_on": V.iso_date(data, "studied_on", "学習日", default=V.today().isoformat()),
        "minutes": V.integer(data, "minutes", "学習時間(分)", required=True, min_value=1, max_value=1440),
        "exam_part": V.choice(data, "exam_part", "科目", C.values(C.EXAM_PARTS), default="A"),
        "activity": V.choice(data, "activity", "活動", C.values(C.ACTIVITIES), default="input"),
        "syllabus_id": check_node(db, data.get("syllabus_id")),
        "book_id": V.integer(data, "book_id", "参考書", min_value=1),
        "note": V.text(data, "note", "メモ", max_len=2000),
    }
    if f["studied_on"] > V.today().isoformat():
        raise ValidationError("学習日に未来の日付は指定できません", "studied_on")
    if f["book_id"] and not db.one("SELECT id FROM books WHERE id=?", (f["book_id"],)):
        raise ValidationError("参考書が存在しません", "book_id")
    return f


def create_session(db, data, is_sample=0):
    f = _session_fields(db, data)
    cur = db.execute("INSERT INTO study_sessions(studied_on, minutes, exam_part, activity, syllabus_id, book_id, note, is_sample) "
                     "VALUES (?,?,?,?,?,?,?,?)", (*f.values(), is_sample))
    return db.one("SELECT * FROM study_sessions WHERE id=?", (cur.lastrowid,))


def update_session(db, sid, data):
    _require(db.one("SELECT id FROM study_sessions WHERE id=?", (sid,)), "学習記録")
    f = _session_fields(db, data)
    db.execute(f"UPDATE study_sessions SET {', '.join(k + '=?' for k in f)} WHERE id=?", (*f.values(), sid))
    return db.one("SELECT * FROM study_sessions WHERE id=?", (sid,))


def delete_session(db, sid):
    _require(db.one("SELECT id FROM study_sessions WHERE id=?", (sid,)), "学習記録")
    db.execute("DELETE FROM study_sessions WHERE id=?", (sid,))
    return {"deleted": sid}


# ---------------------------------------------------------------------------
# 設定
# ---------------------------------------------------------------------------
def get_settings(db):
    s = dict(C.DEFAULT_SETTINGS)
    for r in db.query("SELECT key, value FROM settings"):
        s[r["key"]] = r["value"]
    return s


def update_settings(db, data):
    if not isinstance(data, dict):
        raise ValidationError("設定はオブジェクトで指定してください")
    allowed = set(C.DEFAULT_SETTINGS)
    clean = {}
    for k, v in data.items():
        if k not in allowed:
            raise ValidationError(f"未知の設定項目です: {k}", k)
        if k == "exam_date":
            clean[k] = V.iso_date(data, k, "試験日") or ""
        elif k == "theme":
            clean[k] = V.choice(data, k, "表示テーマ", ["light", "dark"], required=True)
        elif k == "density":
            clean[k] = V.choice(data, k, "表示密度", ["compact", "detail"], required=True)
        elif k == "daily_mode":
            clean[k] = V.choice(data, k, "既定の学習プログラム", C.values(C.PLAN_MODES), required=True)
        elif k == "b_fields":
            if not isinstance(v, str):
                raise ValidationError("科目Bの選択分野の形式が不正です", k)
            ids = [x for x in v.split(",") if x]
            valid = _b_field_ids()
            for x in ids:
                if x not in valid:
                    raise ValidationError(f"科目Bの分野が不正です: {x}", k)
            if "B-SEC" not in ids:
                ids.insert(0, "B-SEC")
            clean[k] = ",".join(ids)
    with db.transaction():
        for k, v in clean.items():
            db.execute("INSERT INTO settings(key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (k, v))
    return get_settings(db)
