"""データアクセスと業務ルール。"""
from __future__ import annotations

import json
from datetime import datetime

from . import quality, stats

STATUSES = {
    "draft": "作成中",
    "in_review": "レビュー中",
    "needs_revision": "要修正",
    "approved": "承認済",
    "retired": "廃止",
}

IPA_LABELS = ["ア", "イ", "ウ", "エ", "オ", "カ", "キ", "ク", "ケ", "コ"]
LATIN_LABELS = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"]

# 内容変更とみなすフィールド(承認済の問題を変更したらレビュー中へ戻す)
CONTENT_FIELDS = ("stem", "choices", "explanation", "syllabus_item_id", "exam_code")

EDITABLE = ("exam_code", "syllabus_item_id", "syllabus_detail", "learning_objective", "stem", "choices",
            "explanation", "estimated_difficulty", "prerequisites", "author", "review_comment", "reviewer",
            "originality_basis", "originality_declared", "tags")

LIMITS = {"stem": 20000, "explanation": 20000, "learning_objective": 2000, "prerequisites": 4000,
          "syllabus_detail": 500, "author": 100, "reviewer": 100, "review_comment": 4000,
          "originality_basis": 4000, "tags": 500}


class ValidationError(ValueError):
    def __init__(self, errors: list[str]):
        super().__init__("; ".join(errors))
        self.errors = errors


class NotFound(LookupError):
    pass


def now() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def default_labels(exam_code: str) -> list[str]:
    return LATIN_LABELS if exam_code == "PYB" else IPA_LABELS


class Repository:
    def __init__(self, db):
        self.db = db

    # ------------------------------------------------------------ settings
    def settings(self) -> dict:
        return {r["key"]: r["value"] for r in self.db.query("SELECT key, value FROM settings")}

    def update_settings(self, values: dict) -> dict:
        allowed = {"min_sample_size", "p_thresholds", "similar_stem_threshold", "similar_choice_threshold",
                   "style_rules", "theme"}
        errors = []
        for k, v in values.items():
            if k not in allowed:
                errors.append(f"未知の設定項目: {k}")
        if "min_sample_size" in values:
            try:
                if not 1 <= int(values["min_sample_size"]) <= 100000:
                    raise ValueError
            except (TypeError, ValueError):
                errors.append("最小標本数は1以上の整数で指定してください。")
        for k in ("similar_stem_threshold", "similar_choice_threshold"):
            if k in values:
                try:
                    if not 0.3 <= float(values[k]) <= 1.0:
                        raise ValueError
                except (TypeError, ValueError):
                    errors.append(f"{k} は 0.3〜1.0 で指定してください。")
        if "p_thresholds" in values and stats.parse_thresholds(values["p_thresholds"]) != [
                float(x) for x in str(values["p_thresholds"]).split(",") if x.strip()]:
            errors.append("正答率しきい値は降順の4値(0〜1)をカンマ区切りで指定してください。")
        if "theme" in values and values["theme"] not in ("auto", "light", "dark"):
            errors.append("テーマは auto / light / dark のいずれかです。")
        if errors:
            raise ValidationError(errors)
        with self.db.tx() as c:
            for k, v in values.items():
                c.execute("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                          (k, str(v)))
        self.audit("settings.update", ",".join(values.keys()))
        return self.settings()

    def audit(self, action: str, detail: str = "") -> None:
        self.db.execute("INSERT INTO audit_log(action, detail, created_at) VALUES (?,?,?)", (action, detail, now()))

    # ------------------------------------------------------------ master
    def exams(self) -> list[dict]:
        exams = [dict(r) for r in self.db.query("SELECT * FROM exams ORDER BY sort_order")]
        secs = [dict(r) for r in self.db.query("SELECT * FROM exam_sections ORDER BY id")]
        for e in exams:
            e["sections"] = [s for s in secs if s["exam_code"] == e["code"]]
            e["labels"] = default_labels(e["code"])
        return exams

    def syllabus(self, exam_code: str | None = None) -> list[dict]:
        if exam_code:
            rows = self.db.query("SELECT * FROM syllabus_items WHERE exam_code=? ORDER BY sort_order, id", (exam_code,))
        else:
            rows = self.db.query("SELECT * FROM syllabus_items ORDER BY exam_code, sort_order, id")
        return [dict(r) for r in rows]

    def save_syllabus_item(self, data: dict, item_id: int | None = None) -> dict:
        errors = []
        for k in ("exam_code", "field", "code", "title"):
            if not str(data.get(k, "")).strip():
                errors.append(f"{k} は必須です。")
        if data.get("exam_code") and not self.db.one("SELECT 1 FROM exams WHERE code=?", (data["exam_code"],)):
            errors.append("試験コードが不正です。")
        if errors:
            raise ValidationError(errors)
        vals = (data["exam_code"], data["field"].strip(), data.get("major", "").strip(), str(data["code"]).strip(),
                data["title"].strip(), data.get("source", "").strip(), int(data.get("sort_order") or 0))
        try:
            with self.db.tx() as c:
                if item_id:
                    c.execute("UPDATE syllabus_items SET exam_code=?,field=?,major=?,code=?,title=?,source=?,sort_order=? "
                              "WHERE id=?", vals + (item_id,))
                    new_id = item_id
                else:
                    new_id = c.execute("INSERT INTO syllabus_items(exam_code,field,major,code,title,source,sort_order) "
                                       "VALUES (?,?,?,?,?,?,?)", vals).lastrowid
        except Exception as e:  # UNIQUE 制約
            if "UNIQUE" in str(e):
                raise ValidationError(["同じ試験に同じ項目番号が既に存在します。"])
            raise
        return dict(self.db.one("SELECT * FROM syllabus_items WHERE id=?", (new_id,)))

    def delete_syllabus_item(self, item_id: int) -> None:
        used = self.db.one("SELECT COUNT(*) FROM questions WHERE syllabus_item_id=?", (item_id,))[0]
        if used:
            raise ValidationError([f"この項目は {used} 問で使用中のため削除できません。"])
        self.db.execute("DELETE FROM syllabus_items WHERE id=?", (item_id,))

    # ------------------------------------------------------------ questions
    def _row_to_q(self, r) -> dict:
        q = dict(r)
        try:
            q["choices"] = json.loads(q.pop("choices_json") or "[]")
        except ValueError:
            q["choices"] = []
        q["originality_declared"] = bool(q["originality_declared"])
        q["is_sample"] = bool(q["is_sample"])
        return q

    def get_question(self, qid: int, include_deleted: bool = True) -> dict:
        r = self.db.one("SELECT * FROM questions WHERE id=?", (qid,))
        if not r or (r["deleted_at"] and not include_deleted):
            raise NotFound(f"問題 {qid} が見つかりません。")
        return self._row_to_q(r)

    def get_by_public_id(self, public_id: str) -> dict | None:
        r = self.db.one("SELECT * FROM questions WHERE public_id=?", (public_id,))
        return self._row_to_q(r) if r else None

    def all_questions(self, include_deleted=False) -> list[dict]:
        sql = "SELECT * FROM questions" + ("" if include_deleted else " WHERE deleted_at IS NULL") + " ORDER BY id"
        return [self._row_to_q(r) for r in self.db.query(sql)]

    def _validate(self, data: dict, partial: bool = False) -> list[str]:
        errors = []
        exam = data.get("exam_code")
        if not partial or "exam_code" in data:
            if not exam or not self.db.one("SELECT 1 FROM exams WHERE code=?", (exam,)):
                errors.append("試験を選択してください。")
        if data.get("syllabus_item_id"):
            row = self.db.one("SELECT exam_code FROM syllabus_items WHERE id=?", (data["syllabus_item_id"],))
            if not row:
                errors.append("シラバス項目が存在しません。")
            elif exam and row["exam_code"] != exam:
                errors.append("シラバス項目が選択した試験のものではありません。")
        d = data.get("estimated_difficulty")
        if d not in (None, ""):
            try:
                if not 1 <= int(d) <= 5:
                    raise ValueError
            except (TypeError, ValueError):
                errors.append("推定難易度は1〜5の整数です。")
        for k, lim in LIMITS.items():
            if k in data and data[k] is not None and len(str(data[k])) > lim:
                errors.append(f"{k} は {lim} 文字以内で入力してください。")
        if "choices" in data:
            ch = data["choices"]
            if not isinstance(ch, list):
                errors.append("選択肢の形式が不正です。")
            else:
                if len(ch) > 10:
                    errors.append("選択肢は10個までです。")
                for c in ch:
                    if not isinstance(c, dict):
                        errors.append("選択肢の形式が不正です。")
                        break
                    if len(str(c.get("label", ""))) > 4:
                        errors.append("選択肢ラベルは4文字以内です。")
                    if len(str(c.get("text", ""))) > 4000 or len(str(c.get("rationale", ""))) > 4000:
                        errors.append("選択肢本文・解説は各4000文字以内です。")
        return errors

    @staticmethod
    def _clean_choices(choices: list[dict]) -> list[dict]:
        return [{"label": str(c.get("label", "")).strip(), "text": str(c.get("text", "")),
                 "is_correct": bool(c.get("is_correct")), "rationale": str(c.get("rationale", ""))}
                for c in choices]

    def _next_public_id(self, c, exam_code: str, sample: bool) -> str:
        prefix = f"SMP-{exam_code}-" if sample else f"Q-{exam_code}-"
        rows = c.execute("SELECT public_id FROM questions WHERE public_id LIKE ?", (prefix + "%",)).fetchall()
        mx = 0
        for r in rows:
            try:
                mx = max(mx, int(r[0].rsplit("-", 1)[1]))
            except (ValueError, IndexError):
                pass
        return f"{prefix}{mx + 1:06d}"

    def create_question(self, data: dict, is_sample: bool = False, public_id: str | None = None) -> dict:
        errors = self._validate(data)
        if errors:
            raise ValidationError(errors)
        choices = self._clean_choices(data.get("choices") or [])
        ts = now()
        status = data.get("review_status") or "draft"
        if status not in STATUSES:
            raise ValidationError(["レビュー状態が不正です。"])
        with self.db.tx() as c:
            pid = public_id or self._next_public_id(c, data["exam_code"], is_sample)
            if c.execute("SELECT 1 FROM questions WHERE public_id=?", (pid,)).fetchone():
                raise ValidationError([f"問題ID {pid} は既に存在します。"])
            qid = c.execute(
                "INSERT INTO questions(public_id,exam_code,syllabus_item_id,syllabus_detail,learning_objective,stem,"
                "choices_json,explanation,estimated_difficulty,prerequisites,author,review_status,review_comment,reviewer,"
                "originality_basis,originality_declared,tags,is_sample,revision,created_at,updated_at) "
                "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)",
                (pid, data["exam_code"], data.get("syllabus_item_id") or None, data.get("syllabus_detail", ""),
                 data.get("learning_objective", ""), data.get("stem", ""), json.dumps(choices, ensure_ascii=False),
                 data.get("explanation", ""), _int_or_none(data.get("estimated_difficulty")),
                 data.get("prerequisites", ""), data.get("author", ""), "draft", data.get("review_comment", ""),
                 data.get("reviewer", ""), data.get("originality_basis", ""), 1 if data.get("originality_declared") else 0,
                 data.get("tags", ""), 1 if is_sample else 0, ts, ts)).lastrowid
        if status != "draft":
            self.set_status(qid, status, data.get("reviewer", ""), "作成時に指定", force=is_sample)
        self.audit("question.create", pid)
        return self.get_question(qid)

    def update_question(self, qid: int, data: dict, change_note: str = "") -> dict:
        cur = self.get_question(qid)
        if cur["deleted_at"]:
            raise ValidationError(["削除済みの問題は編集できません。先に復元してください。"])
        upd = {k: v for k, v in data.items() if k in EDITABLE}
        merged = {**cur, **upd}
        errors = self._validate({**upd, "exam_code": merged["exam_code"],
                                 "syllabus_item_id": merged.get("syllabus_item_id")}, partial=True)
        if errors:
            raise ValidationError(errors)
        if "choices" in upd:
            upd["choices"] = self._clean_choices(upd["choices"])
        changed = [k for k in upd if upd[k] != cur.get(k) and not (k == "estimated_difficulty" and
                                                                     _int_or_none(upd[k]) == cur.get(k))]
        if not changed:
            return cur
        content_changed = any(k in CONTENT_FIELDS for k in changed)
        ts = now()
        with self.db.tx() as c:
            c.execute("INSERT INTO question_revisions(question_id,revision,snapshot_json,changed_at,change_note) "
                      "VALUES (?,?,?,?,?)", (qid, cur["revision"], json.dumps(cur, ensure_ascii=False), ts,
                                             change_note or "更新前の状態"))
            sets, params = [], []
            for k in changed:
                v = upd[k]
                if k == "choices":
                    sets.append("choices_json=?")
                    v = json.dumps(v, ensure_ascii=False)
                else:
                    sets.append(f"{k}=?")
                    if k == "estimated_difficulty":
                        v = _int_or_none(v)
                    elif k == "originality_declared":
                        v = 1 if v else 0
                    elif k == "syllabus_item_id":
                        v = v or None
                params.append(v)
            sets += ["revision=revision+1", "updated_at=?"]
            params.append(ts)
            c.execute(f"UPDATE questions SET {', '.join(sets)} WHERE id=?", params + [qid])
            if content_changed and cur["review_status"] == "approved":
                c.execute("UPDATE questions SET review_status='in_review' WHERE id=?", (qid,))
                c.execute("INSERT INTO review_logs(question_id,from_status,to_status,reviewer,comment,created_at) "
                          "VALUES (?,?,?,?,?,?)", (qid, "approved", "in_review", "",
                                                    "承認済の問題の内容が変更されたため自動で再レビューへ", ts))
        self.audit("question.update", f"{cur['public_id']}:{','.join(changed)}")
        return self.get_question(qid)

    def question_issues(self, q: dict, settings=None, item_stats=None) -> list[dict]:
        settings = settings or self.settings()
        sec = self.db.one("SELECT choice_count FROM exam_sections WHERE exam_code=? ORDER BY id LIMIT 1", (q["exam_code"],))
        ml = (item_stats or {}).get("measured_level")
        return quality.check_question(q, settings, sec["choice_count"] if sec else None, ml)

    def set_status(self, qid: int, status: str, reviewer: str = "", comment: str = "", force: bool = False) -> dict:
        if status not in STATUSES:
            raise ValidationError(["レビュー状態が不正です。"])
        q = self.get_question(qid)
        if status == "approved" and not force:
            errs = [i for i in self.question_issues(q) if i["severity"] == quality.ERROR]
            dup = [i for i in self.bank_issues() if i["severity"] == quality.ERROR and
                   (i["question_id"] == qid or q["public_id"] in i["related"])]
            if errs or dup:
                raise ValidationError(["エラー判定の品質チェックが残っているため承認できません: " +
                                       " / ".join(sorted({i["title"] for i in errs + dup}))])
        if q["review_status"] == status:
            return q
        ts = now()
        with self.db.tx() as c:
            c.execute("UPDATE questions SET review_status=?, reviewer=COALESCE(NULLIF(?,''),reviewer), updated_at=? "
                      "WHERE id=?", (status, reviewer, ts, qid))
            c.execute("INSERT INTO review_logs(question_id,from_status,to_status,reviewer,comment,created_at) "
                      "VALUES (?,?,?,?,?,?)", (qid, q["review_status"], status, reviewer, comment, ts))
        self.audit("question.status", f"{q['public_id']}:{q['review_status']}->{status}")
        return self.get_question(qid)

    def soft_delete(self, qid: int) -> None:
        q = self.get_question(qid)
        self.db.execute("UPDATE questions SET deleted_at=? WHERE id=?", (now(), qid))
        self.audit("question.trash", q["public_id"])

    def restore(self, qid: int) -> dict:
        q = self.get_question(qid)
        self.db.execute("UPDATE questions SET deleted_at=NULL WHERE id=?", (qid,))
        self.audit("question.restore", q["public_id"])
        return self.get_question(qid)

    def purge(self, qid: int) -> None:
        """完全削除(ゴミ箱内のみ。出題履歴があるものは不可)。呼出側で事前バックアップする。"""
        q = self.get_question(qid)
        if not q["deleted_at"]:
            raise ValidationError(["完全削除はゴミ箱内の問題のみ可能です。"])
        used = self.db.one("SELECT (SELECT COUNT(*) FROM mock_exam_items WHERE question_id=?) + "
                           "(SELECT COUNT(*) FROM responses WHERE question_id=?) + "
                           "(SELECT COUNT(*) FROM result_imports WHERE question_id=?)", (qid, qid, qid))[0]
        if used:
            raise ValidationError(["出題履歴・回答データがある問題は完全削除できません(履歴保全のため)。"])
        with self.db.tx() as c:
            c.execute("DELETE FROM question_revisions WHERE question_id=?", (qid,))
            c.execute("DELETE FROM review_logs WHERE question_id=?", (qid,))
            c.execute("DELETE FROM questions WHERE id=?", (qid,))
        self.audit("question.purge", q["public_id"])

    def revisions(self, qid: int) -> list[dict]:
        rows = self.db.query("SELECT id, revision, changed_at, change_note, snapshot_json FROM question_revisions "
                             "WHERE question_id=? ORDER BY revision DESC", (qid,))
        return [{**dict(r), "snapshot": json.loads(r["snapshot_json"])} for r in rows]

    def revert(self, qid: int, revision_id: int) -> dict:
        r = self.db.one("SELECT * FROM question_revisions WHERE id=? AND question_id=?", (revision_id, qid))
        if not r:
            raise NotFound("指定の改訂履歴が見つかりません。")
        snap = json.loads(r["snapshot_json"])
        data = {k: snap.get(k) for k in EDITABLE if k in snap}
        return self.update_question(qid, data, f"改訂 {r['revision']} に戻す")

    def review_logs(self, qid: int) -> list[dict]:
        return [dict(r) for r in self.db.query("SELECT * FROM review_logs WHERE question_id=? ORDER BY id DESC", (qid,))]

    def usage_history(self, qid: int) -> list[dict]:
        rows = self.db.query(
            "SELECT m.id, m.title, m.created_at, i.position, i.revision, "
            "(SELECT COUNT(*) FROM attempts a WHERE a.mock_exam_id=m.id AND a.finished_at IS NOT NULL) AS attempts "
            "FROM mock_exam_items i JOIN mock_exams m ON m.id=i.mock_exam_id WHERE i.question_id=? ORDER BY m.created_at DESC",
            (qid,))
        hist = [{"kind": "模擬試験", **dict(r)} for r in rows]
        for r in self.db.query("SELECT * FROM result_imports WHERE question_id=? ORDER BY administered_on DESC", (qid,)):
            hist.append({"kind": "外部実施", "id": r["id"], "title": r["context"], "created_at": r["administered_on"] or r["created_at"],
                         "n_total": r["n_total"], "n_correct": r["n_correct"]})
        return hist

    def last_used(self) -> dict[int, str]:
        rows = self.db.query("SELECT i.question_id, MAX(m.created_at) AS t FROM mock_exam_items i "
                             "JOIN mock_exams m ON m.id=i.mock_exam_id WHERE m.deleted_at IS NULL GROUP BY i.question_id")
        return {r["question_id"]: r["t"] for r in rows}

    def use_counts(self) -> dict[int, int]:
        rows = self.db.query("SELECT i.question_id, COUNT(*) AS n FROM mock_exam_items i "
                             "JOIN mock_exams m ON m.id=i.mock_exam_id WHERE m.deleted_at IS NULL GROUP BY i.question_id")
        return {r["question_id"]: r["n"] for r in rows}

    def bank_issues(self) -> list[dict]:
        return quality.check_bank(self.all_questions(), self.settings())

    # ------------------------------------------------------------ listing
    def list_questions(self, f: dict) -> list[dict]:
        trash = f.get("trash") in ("1", "true", True)
        qs = self.all_questions(include_deleted=True)
        qs = [q for q in qs if bool(q["deleted_at"]) == trash]
        settings = self.settings()
        st = stats.compute_item_stats(self.db, settings, [q["id"] for q in qs])
        syl = {s["id"]: s for s in self.syllabus()}
        last = self.last_used()
        uses = self.use_counts()
        kw = (f.get("q") or "").strip().lower()
        out = []
        for q in qs:
            if f.get("exam") and q["exam_code"] != f["exam"]:
                continue
            if f.get("syllabus") and str(q["syllabus_item_id"]) != str(f["syllabus"]):
                continue
            s = syl.get(q["syllabus_item_id"]) or {}
            if f.get("field") and s.get("field") != f["field"]:
                continue
            if f.get("status") and q["review_status"] != f["status"]:
                continue
            if f.get("author") and f["author"].lower() not in (q["author"] or "").lower():
                continue
            sample = f.get("sample", "all")
            if sample == "only" and not q["is_sample"]:
                continue
            if sample == "exclude" and q["is_sample"]:
                continue
            if f.get("difficulty") and str(q["estimated_difficulty"] or "") != str(f["difficulty"]):
                continue
            if kw:
                hay = " ".join([q["public_id"], q["stem"], q["explanation"], q["tags"], q["learning_objective"],
                                q["author"], s.get("title", "")] + [c["text"] for c in q["choices"]]).lower()
                if not all(term in hay for term in kw.split()):
                    continue
            item = st.get(q["id"], {})
            out.append({
                "id": q["id"], "public_id": q["public_id"], "exam_code": q["exam_code"],
                "syllabus_item_id": q["syllabus_item_id"],
                "syllabus": f"{s.get('code', '')} {s.get('title', '')}".strip(), "field": s.get("field", ""),
                "stem_preview": q["stem"][:120], "estimated_difficulty": q["estimated_difficulty"],
                "measured_level": item.get("measured_level"), "p": item.get("p"), "n": item.get("n", 0),
                "review_status": q["review_status"], "author": q["author"], "is_sample": q["is_sample"],
                "updated_at": q["updated_at"], "revision": q["revision"], "tags": q["tags"],
                "last_used": last.get(q["id"]), "use_count": uses.get(q["id"], 0), "deleted_at": q["deleted_at"],
            })
        sort = f.get("sort") or "updated_at"
        desc = (f.get("order") or ("desc" if sort == "updated_at" else "asc")) == "desc"
        keyfn = {
            "public_id": lambda x: x["public_id"],
            "exam": lambda x: (x["exam_code"], x["public_id"]),
            "syllabus": lambda x: (x["exam_code"], _natkey(x["syllabus"])),
            "difficulty": lambda x: (x["estimated_difficulty"] is None, x["estimated_difficulty"] or 0),
            "measured": lambda x: (x["measured_level"] is None, x["measured_level"] or 0),
            "p": lambda x: (x["p"] is None, x["p"] or 0),
            "n": lambda x: x["n"],
            "status": lambda x: list(STATUSES).index(x["review_status"]),
            "author": lambda x: x["author"],
            "use_count": lambda x: x["use_count"],
        }.get(sort, lambda x: x["updated_at"])
        out.sort(key=keyfn, reverse=desc)
        return out

    # ------------------------------------------------------------ mock exams
    def save_mock_exam(self, title: str, exam_code: str, time_limit: int, question_ids: list[int],
                       conditions: dict, report: dict, is_sample: bool = False) -> dict:
        if not title.strip():
            raise ValidationError(["模擬試験名を入力してください。"])
        if not question_ids:
            raise ValidationError(["問題が1問もありません。"])
        if not 1 <= int(time_limit) <= 600:
            raise ValidationError(["制限時間は1〜600分です。"])
        ts = now()
        with self.db.tx() as c:
            mid = c.execute("INSERT INTO mock_exams(title,exam_code,time_limit_min,conditions_json,report_json,is_sample,created_at)"
                            " VALUES (?,?,?,?,?,?,?)", (title.strip(), exam_code, int(time_limit),
                                                         json.dumps(conditions, ensure_ascii=False),
                                                         json.dumps(report, ensure_ascii=False), 1 if is_sample else 0, ts)).lastrowid
            for pos, qid in enumerate(question_ids, 1):
                rev = c.execute("SELECT revision FROM questions WHERE id=?", (qid,)).fetchone()
                if not rev:
                    raise ValidationError([f"問題 {qid} が存在しません。"])
                c.execute("INSERT INTO mock_exam_items(mock_exam_id,position,question_id,revision) VALUES (?,?,?,?)",
                          (mid, pos, qid, rev[0]))
        self.audit("mock.create", title)
        return self.get_mock_exam(mid)

    def list_mock_exams(self) -> list[dict]:
        rows = self.db.query(
            "SELECT m.*, (SELECT COUNT(*) FROM mock_exam_items i WHERE i.mock_exam_id=m.id) AS n_questions, "
            "(SELECT COUNT(*) FROM attempts a WHERE a.mock_exam_id=m.id AND a.finished_at IS NOT NULL) AS n_attempts, "
            "(SELECT AVG(1.0*a.score/a.total) FROM attempts a WHERE a.mock_exam_id=m.id AND a.finished_at IS NOT NULL) AS avg_rate "
            "FROM mock_exams m WHERE m.deleted_at IS NULL ORDER BY m.created_at DESC, m.id DESC")
        return [_mock_row(r) for r in rows]

    def get_mock_exam(self, mid: int, with_questions: bool = True) -> dict:
        r = self.db.one("SELECT * FROM mock_exams WHERE id=?", (mid,))
        if not r or r["deleted_at"]:
            raise NotFound("模擬試験が見つかりません。")
        m = _mock_row(r)
        items = self.db.query("SELECT * FROM mock_exam_items WHERE mock_exam_id=? ORDER BY position", (mid,))
        m["items"] = [dict(i) for i in items]
        if with_questions:
            m["questions"] = [self.get_question(i["question_id"]) for i in items]
        m["attempts"] = [dict(a) for a in self.db.query(
            "SELECT * FROM attempts WHERE mock_exam_id=? ORDER BY id DESC", (mid,))]
        return m

    def delete_mock_exam(self, mid: int) -> None:
        self.get_mock_exam(mid, with_questions=False)
        self.db.execute("UPDATE mock_exams SET deleted_at=? WHERE id=?", (now(), mid))
        self.audit("mock.trash", str(mid))

    # ------------------------------------------------------------ attempts / results
    def record_attempt(self, mid: int, answers: dict, taker_label: str = "", started_at: str | None = None,
                       is_sample: bool | None = None) -> dict:
        """answers: {question_id: selected_label or None}"""
        m = self.get_mock_exam(mid)
        if len(taker_label) > 50:
            raise ValidationError(["受験者ラベルは50文字以内です。"])
        qmap = {q["id"]: q for q in m["questions"]}
        score = 0
        detail = []
        for qid, q in qmap.items():
            sel = answers.get(str(qid), answers.get(qid))
            correct = [c["label"] for c in q["choices"] if c["is_correct"]]
            ok = 1 if sel and sel in correct else 0
            score += ok
            detail.append((qid, sel or None, ok))
        ts = now()
        with self.db.tx() as c:
            aid = c.execute("INSERT INTO attempts(mock_exam_id,taker_label,started_at,finished_at,score,total,is_sample) "
                            "VALUES (?,?,?,?,?,?,?)", (mid, taker_label.strip(), started_at or ts, ts, score, len(qmap),
                                                       1 if (m["is_sample"] if is_sample is None else is_sample) else 0)).lastrowid
            c.executemany("INSERT INTO responses(attempt_id,question_id,selected_label,is_correct) VALUES (?,?,?,?)",
                          [(aid, *d) for d in detail])
        self.audit("attempt.record", f"mock={mid} score={score}/{len(qmap)}")
        return {"attempt_id": aid, "score": score, "total": len(qmap),
                "results": [{"question_id": d[0], "selected": d[1], "is_correct": bool(d[2])} for d in detail]}

    def import_results(self, rows: list[dict], is_sample: bool = False) -> dict:
        """外部実施結果の集計を取り込む。rows: public_id, n_total, n_correct, administered_on, context, choice_counts"""
        errors, prepared = [], []
        for i, r in enumerate(rows, 1):
            q = self.get_by_public_id(str(r.get("public_id", "")).strip())
            if not q:
                errors.append(f"{i}行目: 問題ID {r.get('public_id')} が見つかりません。")
                continue
            try:
                n, k = int(r.get("n_total")), int(r.get("n_correct"))
                if n <= 0 or not 0 <= k <= n:
                    raise ValueError
            except (TypeError, ValueError):
                errors.append(f"{i}行目: 回答数・正答数が不正です(0 ≦ 正答数 ≦ 回答数、回答数 > 0)。")
                continue
            cc = r.get("choice_counts") or {}
            if isinstance(cc, str):
                try:
                    cc = _parse_choice_counts(cc)
                except ValueError as e:
                    errors.append(f"{i}行目: {e}")
                    continue
            if cc and sum(cc.values()) > n:
                errors.append(f"{i}行目: 選択肢別人数の合計が回答数を超えています。")
                continue
            prepared.append((q["id"], str(r.get("administered_on", ""))[:20], str(r.get("context", ""))[:200], n, k,
                             json.dumps(cc, ensure_ascii=False), 1 if is_sample else 0, now()))
        if errors:
            raise ValidationError(errors)
        with self.db.tx() as c:
            c.executemany("INSERT INTO result_imports(question_id,administered_on,context,n_total,n_correct,"
                          "choice_counts_json,is_sample,created_at) VALUES (?,?,?,?,?,?,?,?)", prepared)
        self.audit("results.import", f"{len(prepared)} rows")
        return {"imported": len(prepared)}

    # ------------------------------------------------------------ dashboard
    def dashboard(self) -> dict:
        qs = self.all_questions()
        by_exam, by_status = {}, {}
        real = sum(1 for q in qs if not q["is_sample"])
        for q in qs:
            by_exam.setdefault(q["exam_code"], {"total": 0, "approved": 0, "sample": 0})
            by_exam[q["exam_code"]]["total"] += 1
            if q["review_status"] == "approved":
                by_exam[q["exam_code"]]["approved"] += 1
            if q["is_sample"]:
                by_exam[q["exam_code"]]["sample"] += 1
            by_status[q["review_status"]] = by_status.get(q["review_status"], 0) + 1
        recent = [dict(r) for r in self.db.query("SELECT * FROM audit_log ORDER BY id DESC LIMIT 15")]
        trash = self.db.one("SELECT COUNT(*) FROM questions WHERE deleted_at IS NOT NULL")[0]
        return {"total": len(qs), "real": real, "sample": len(qs) - real, "by_exam": by_exam, "by_status": by_status,
                "mock_exams": len(self.list_mock_exams()), "trash": trash, "recent": recent}


def _mock_row(r) -> dict:
    m = dict(r)
    m["conditions"] = json.loads(m.pop("conditions_json") or "{}")
    m["report"] = json.loads(m.pop("report_json") or "{}")
    m["is_sample"] = bool(m["is_sample"])
    return m


def _int_or_none(v):
    if v in (None, ""):
        return None
    return int(v)


def _natkey(s: str):
    import re
    return [int(t) if t.isdigit() else t for t in re.split(r"(\d+)", s or "")]


def _parse_choice_counts(s: str) -> dict:
    """'ア:10;イ:3' 形式を辞書へ。"""
    out = {}
    for part in s.replace("；", ";").split(";"):
        if ":" in part or "：" in part:
            k, v = part.replace("：", ":").split(":", 1)
            try:
                out[k.strip()] = int(v)
            except ValueError:
                raise ValueError(f"選択肢別人数の形式が不正です: {part}")
    return out
