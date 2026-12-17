"""業務ロジック層。

HTTP層から独立させ、単体テストで直接検証できるようにしている。
Store は1つのSQLite接続を受け取り、トランザクション単位でメソッドを実行する。
"""

import json

from . import constants as C
from . import validation as V
from .db import now_iso
from .errors import Conflict, NotFound, ValidationError


def row_to_dict(row):
    return dict(row) if row is not None else None


def rows_to_list(rows):
    return [dict(r) for r in rows]


def suggest_priority(severity):
    """重大度から優先順位の初期値を提案する。利用者は上書きできる。"""
    return {"critical": "P1", "major": "P2", "minor": "P3", "info": "P3"}.get(severity, "P3")


class Store:
    def __init__(self, conn):
        self.conn = conn

    # ------------------------------------------------------------------ 共通
    def _one(self, sql, params=()):
        return row_to_dict(self.conn.execute(sql, params).fetchone())

    def _all(self, sql, params=()):
        return rows_to_list(self.conn.execute(sql, params).fetchall())

    def log(self, artifact_id, entity_type, entity_id, action, summary, actor=""):
        self.conn.execute(
            "INSERT INTO events(artifact_id, entity_type, entity_id, action, summary, actor, created_at)"
            " VALUES(?,?,?,?,?,?,?)",
            (artifact_id, entity_type, entity_id, action, summary[:500], actor or "", now_iso()),
        )

    def _touch(self, artifact_id):
        self.conn.execute("UPDATE artifacts SET updated_at=? WHERE id=?", (now_iso(), artifact_id))

    def _set_status(self, artifact_id, status):
        self.conn.execute(
            "UPDATE artifacts SET status=?, updated_at=? WHERE id=?", (status, now_iso(), artifact_id)
        )

    # ------------------------------------------------------------------ 設定
    SETTING_KEYS = {"reviewer_name": 100, "ai_model": 100}

    def get_settings(self):
        rows = self._all("SELECT key, value FROM settings")
        result = {k: "" for k in self.SETTING_KEYS}
        for r in rows:
            if r["key"] in self.SETTING_KEYS:
                result[r["key"]] = r["value"]
        return result

    def update_settings(self, data):
        V.require_dict(data)
        for key, max_len in self.SETTING_KEYS.items():
            if key in data:
                value = V.text(data, key, key, max_len=max_len)
                self.conn.execute(
                    "INSERT INTO settings(key, value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                    (key, value),
                )
        self.conn.commit()
        return self.get_settings()

    # ------------------------------------------------------------------ 評価基準
    def list_criteria(self, include_inactive=True):
        sql = "SELECT * FROM criteria"
        if not include_inactive:
            sql += " WHERE active=1"
        return self._all(sql + " ORDER BY sort_order, id")

    def get_criterion(self, cid):
        row = self._one("SELECT * FROM criteria WHERE id=?", (cid,))
        if not row:
            raise NotFound("評価基準が見つかりません")
        return row

    def create_criterion(self, data):
        V.require_dict(data)
        name = V.text(data, "name", "評価基準名", required=True, max_len=60)
        desc = V.text(data, "description", "説明", max_len=V.LIMIT_MEDIUM)
        if self._one("SELECT id FROM criteria WHERE name=?", (name,)):
            raise Conflict("同名の評価基準が既に存在します")
        max_order = self._one("SELECT COALESCE(MAX(sort_order), 0) AS m FROM criteria")["m"]
        cur = self.conn.execute(
            "INSERT INTO criteria(key, name, description, is_builtin, active, sort_order, created_at)"
            " VALUES(?,?,?,0,1,?,?)",
            ("tmp", name, desc, max_order + 1, now_iso()),
        )
        cid = cur.lastrowid
        self.conn.execute("UPDATE criteria SET key=? WHERE id=?", (f"custom_{cid}", cid))
        self.conn.commit()
        return self.get_criterion(cid)

    def update_criterion(self, cid, data):
        V.require_dict(data)
        current = self.get_criterion(cid)
        name = V.text(data, "name", "評価基準名", required=True, max_len=60, default=current["name"])
        desc = V.text(data, "description", "説明", max_len=V.LIMIT_MEDIUM, default=current["description"])
        active = V.boolean(data, "active", default=bool(current["active"]))
        dup = self._one("SELECT id FROM criteria WHERE name=? AND id<>?", (name, cid))
        if dup:
            raise Conflict("同名の評価基準が既に存在します")
        self.conn.execute(
            "UPDATE criteria SET name=?, description=?, active=? WHERE id=?", (name, desc, int(active), cid)
        )
        self.conn.commit()
        return self.get_criterion(cid)

    def set_artifact_criteria(self, artifact_id, data, actor=""):
        V.require_dict(data)
        self.get_artifact(artifact_id)
        ids = V.id_list(data, "criterion_ids", "評価基準")
        if ids is None:
            raise ValidationError("criterion_ids は必須です")
        for cid in ids:
            c = self._one("SELECT id, active FROM criteria WHERE id=?", (cid,))
            if not c:
                raise ValidationError(f"存在しない評価基準が指定されました: {cid}")
        self.conn.execute("DELETE FROM artifact_criteria WHERE artifact_id=?", (artifact_id,))
        for cid in ids:
            self.conn.execute(
                "INSERT INTO artifact_criteria(artifact_id, criterion_id) VALUES(?,?)", (artifact_id, cid)
            )
        names = [c["name"] for c in self.selected_criteria(artifact_id)]
        self.log(artifact_id, "criteria", None, "select", "評価基準を設定: " + "、".join(names), actor)
        self._touch(artifact_id)
        self.conn.commit()
        return self.selected_criteria(artifact_id)

    def selected_criteria(self, artifact_id):
        return self._all(
            "SELECT c.* FROM criteria c JOIN artifact_criteria ac ON ac.criterion_id=c.id"
            " WHERE ac.artifact_id=? ORDER BY c.sort_order, c.id",
            (artifact_id,),
        )

    # ------------------------------------------------------------------ 成果物
    def _artifact_fields(self, data, current=None):
        cur = current or {}
        return {
            "title": V.text(data, "title", "タイトル", required=True, max_len=V.LIMIT_SHORT, default=cur.get("title")),
            "artifact_type": V.enum(data, "artifact_type", "種別", C.ARTIFACT_TYPES,
                                    default=cur.get("artifact_type", "document")),
            "author": V.text(data, "author", "作成者", max_len=100, default=cur.get("author", "")),
            "description": V.text(data, "description", "概要", max_len=V.LIMIT_LONG, default=cur.get("description", "")),
            "purpose": V.text(data, "purpose", "目的・用途", max_len=V.LIMIT_MEDIUM, default=cur.get("purpose", "")),
            "audience": V.text(data, "audience", "対象者", max_len=V.LIMIT_SHORT, default=cur.get("audience", "")),
            "tags": V.normalize_tags(V.text(data, "tags", "タグ", max_len=V.LIMIT_SHORT, default=cur.get("tags", ""))),
            "confidentiality": V.enum(data, "confidentiality", "機密区分", C.CONFIDENTIALITY,
                                      default=cur.get("confidentiality", "internal")),
        }

    def create_artifact(self, data, actor="", is_sample=False):
        V.require_dict(data)
        f = self._artifact_fields(data)
        criterion_ids = V.id_list(data, "criterion_ids", "評価基準")
        ts = now_iso()
        cur = self.conn.execute(
            "INSERT INTO artifacts(title, artifact_type, author, description, purpose, audience, tags,"
            " confidentiality, status, is_sample, archived, created_at, updated_at)"
            " VALUES(?,?,?,?,?,?,?,?, 'draft', ?, 0, ?, ?)",
            (f["title"], f["artifact_type"], f["author"], f["description"], f["purpose"], f["audience"],
             f["tags"], f["confidentiality"], int(is_sample), ts, ts),
        )
        aid = cur.lastrowid
        self.log(aid, "artifact", aid, "create", f"成果物「{f['title']}」を登録", actor)
        if criterion_ids:
            for cid in criterion_ids:
                if not self._one("SELECT id FROM criteria WHERE id=?", (cid,)):
                    raise ValidationError(f"存在しない評価基準が指定されました: {cid}")
                self.conn.execute("INSERT INTO artifact_criteria(artifact_id, criterion_id) VALUES(?,?)", (aid, cid))
        initial = data.get("initial_version")
        if isinstance(initial, dict) and (initial.get("content") or "").strip():
            self.add_version(aid, initial, actor=actor, commit=False)
        self.conn.commit()
        return self.get_artifact(aid)

    def get_artifact(self, aid):
        row = self._one("SELECT * FROM artifacts WHERE id=?", (aid,))
        if not row:
            raise NotFound("成果物が見つかりません")
        return row

    def update_artifact(self, aid, data, actor=""):
        V.require_dict(data)
        current = self.get_artifact(aid)
        f = self._artifact_fields(data, current)
        status = V.enum(data, "status", "状態", C.ARTIFACT_STATUSES, default=current["status"])
        archived = V.boolean(data, "archived", default=bool(current["archived"]))
        self.conn.execute(
            "UPDATE artifacts SET title=?, artifact_type=?, author=?, description=?, purpose=?, audience=?, tags=?,"
            " confidentiality=?, status=?, archived=?, updated_at=? WHERE id=?",
            (f["title"], f["artifact_type"], f["author"], f["description"], f["purpose"], f["audience"], f["tags"],
             f["confidentiality"], status, int(archived), now_iso(), aid),
        )
        changes = [k for k in list(f) + ["status", "archived"]
                   if str({**f, "status": status, "archived": int(archived)}[k]) != str(current[k])]
        if changes:
            self.log(aid, "artifact", aid, "update", "成果物情報を更新: " + ", ".join(changes), actor)
        self.conn.commit()
        return self.get_artifact(aid)

    def delete_artifact(self, aid, actor=""):
        a = self.get_artifact(aid)
        self.conn.execute("DELETE FROM artifacts WHERE id=?", (aid,))
        self.log(None, "artifact", aid, "delete", f"成果物「{a['title']}」(ID {aid})を削除", actor)
        self.conn.commit()
        return {"deleted": aid}

    def list_artifacts(self, params=None):
        p = params or {}
        where, args = [], []
        q = (p.get("q") or "").strip()
        if q:
            like = f"%{q}%"
            where.append("(a.title LIKE ? OR a.description LIKE ? OR a.tags LIKE ? OR a.author LIKE ?"
                         " OR EXISTS (SELECT 1 FROM versions v2 WHERE v2.artifact_id=a.id AND v2.ai_model LIKE ?))")
            args += [like] * 5
        if p.get("type"):
            where.append("a.artifact_type=?")
            args.append(p["type"])
        if p.get("status"):
            where.append("a.status=?")
            args.append(p["status"])
        sample = p.get("sample", "all")
        if sample == "real":
            where.append("a.is_sample=0")
        elif sample == "sample":
            where.append("a.is_sample=1")
        archived = p.get("archived", "0")
        if archived in ("0", "1"):
            where.append("a.archived=?")
            args.append(int(archived))
        sort_map = {
            "updated": "a.updated_at", "created": "a.created_at", "title": "a.title",
            "status": "a.status", "type": "a.artifact_type", "open": "open_count",
            "severity": "max_sev",
        }
        sort = sort_map.get(p.get("sort") or "updated", "a.updated_at")
        order = "ASC" if (p.get("order") or "desc").lower() == "asc" else "DESC"
        sql = f"""
        SELECT a.*,
          (SELECT MAX(version_no) FROM versions v WHERE v.artifact_id=a.id) AS latest_version_no,
          (SELECT ai_model FROM versions v WHERE v.artifact_id=a.id ORDER BY version_no DESC LIMIT 1) AS latest_ai_model,
          (SELECT COUNT(*) FROM reviews r WHERE r.artifact_id=a.id) AS review_count,
          (SELECT COUNT(*) FROM findings f WHERE f.artifact_id=a.id AND f.status IN ('open','fixed','reopened')) AS open_count,
          (SELECT COUNT(*) FROM findings f WHERE f.artifact_id=a.id AND f.status IN ('open','fixed','reopened')
              AND f.severity IN ('critical','major')) AS blocking_count,
          (SELECT COUNT(*) FROM findings f WHERE f.artifact_id=a.id AND f.status='candidate') AS candidate_count,
          (SELECT COALESCE(MAX(CASE f.severity WHEN 'critical' THEN 4 WHEN 'major' THEN 3 WHEN 'minor' THEN 2 ELSE 1 END),0)
              FROM findings f WHERE f.artifact_id=a.id AND f.status IN ('open','fixed','reopened')) AS max_sev
        FROM artifacts a
        {"WHERE " + " AND ".join(where) if where else ""}
        ORDER BY {sort} {order}, a.id DESC
        """
        return self._all(sql, args)

    def artifact_detail(self, aid):
        a = self.get_artifact(aid)
        versions = self._all(
            "SELECT id, artifact_id, version_no, version_label, content_format, ai_model, prompt, generated_at,"
            " created_by, change_note, created_at, LENGTH(content) AS content_length"
            " FROM versions WHERE artifact_id=? ORDER BY version_no",
            (aid,),
        )
        reviews = self._all(
            "SELECT r.*, v.version_no,"
            " (SELECT COUNT(*) FROM findings f WHERE f.review_id=r.id) AS finding_count"
            " FROM reviews r JOIN versions v ON v.id=r.version_id WHERE r.artifact_id=? ORDER BY r.id",
            (aid,),
        )
        for r in reviews:
            r["scores"] = self._all(
                "SELECT rs.*, c.name AS criterion_name, c.key AS criterion_key FROM review_scores rs"
                " JOIN criteria c ON c.id=rs.criterion_id WHERE rs.review_id=? ORDER BY c.sort_order",
                (r["id"],),
            )
        return {
            "artifact": a,
            "versions": versions,
            "requirements": self.list_requirements(aid),
            "criteria": self.selected_criteria(aid),
            "reviews": reviews,
            "findings": self.list_findings({"artifact_id": aid, "sort": "no", "order": "asc"}),
            "decisions": self._all(
                "SELECT d.*, v.version_no FROM decisions d JOIN versions v ON v.id=d.version_id"
                " WHERE d.artifact_id=? ORDER BY d.id",
                (aid,),
            ),
            "workflow": self.workflow(aid),
            "gate": self.evaluate_gate(aid),
        }

    # ------------------------------------------------------------------ バージョン
    def add_version(self, aid, data, actor="", commit=True):
        V.require_dict(data)
        a = self.get_artifact(aid)
        content = V.text(data, "content", "本文", required=True, max_len=V.LIMIT_CONTENT, strip=False)
        if not content.strip():
            raise ValidationError("本文は必須です", {"field": "content"})
        fields = {
            "version_label": V.text(data, "version_label", "版ラベル", max_len=50),
            "content_format": V.enum(data, "content_format", "本文形式", C.CONTENT_FORMATS,
                                     default="code" if a["artifact_type"] == "code" else "text"),
            "ai_model": V.text(data, "ai_model", "AIモデル", max_len=100),
            "prompt": V.text(data, "prompt", "プロンプト", max_len=V.LIMIT_PROMPT, strip=False),
            "generated_at": V.datetime_text(data, "generated_at", "生成日時"),
            "created_by": V.text(data, "created_by", "作成者", max_len=100, default=a["author"]),
            "change_note": V.text(data, "change_note", "変更内容", max_len=V.LIMIT_MEDIUM),
        }
        fixed_ids = V.id_list(data, "fixed_finding_ids", "修正した指摘") or []
        no = self._one("SELECT COALESCE(MAX(version_no),0)+1 AS n FROM versions WHERE artifact_id=?", (aid,))["n"]
        label = fields["version_label"] or f"v{no}"
        cur = self.conn.execute(
            "INSERT INTO versions(artifact_id, version_no, version_label, content, content_format, ai_model, prompt,"
            " generated_at, created_by, change_note, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
            (aid, no, label, content, fields["content_format"], fields["ai_model"], fields["prompt"],
             fields["generated_at"], fields["created_by"], fields["change_note"], now_iso()),
        )
        vid = cur.lastrowid
        self.log(aid, "version", vid, "create", f"バージョン {label} を登録" +
                 (f"(AI: {fields['ai_model']})" if fields["ai_model"] else ""), actor)
        for fid in fixed_ids:
            f = self._one("SELECT * FROM findings WHERE id=? AND artifact_id=?", (fid, aid))
            if not f:
                raise ValidationError(f"この成果物に存在しない指摘が指定されました: {fid}")
            if f["status"] in ("open", "reopened"):
                self.conn.execute(
                    "UPDATE findings SET status='fixed', fixed_in_version_id=?, updated_at=? WHERE id=?",
                    (vid, now_iso(), fid),
                )
                self.log(aid, "finding", fid, "fixed", f"指摘 F-{f['finding_no']:03d} を {label} で修正済に変更", actor)
        has_reviews = self._one("SELECT COUNT(*) AS n FROM reviews WHERE artifact_id=?", (aid,))["n"] > 0
        if has_reviews and a["status"] not in ("on_hold",):
            self._set_status(aid, "re_review")
        else:
            self._touch(aid)
        if commit:
            self.conn.commit()
        return self.get_version(vid)

    def get_version(self, vid):
        v = self._one("SELECT * FROM versions WHERE id=?", (vid,))
        if not v:
            raise NotFound("バージョンが見つかりません")
        return v

    def update_version(self, vid, data, actor=""):
        V.require_dict(data)
        v = self.get_version(vid)
        reviewed = self._one("SELECT COUNT(*) AS n FROM reviews WHERE version_id=?", (vid,))["n"] > 0
        if "content" in data and data.get("content") != v["content"]:
            if reviewed:
                raise Conflict("レビュー済みのバージョンの本文は変更できません。修正版は新しいバージョンとして登録してください。")
            content = V.text(data, "content", "本文", required=True, max_len=V.LIMIT_CONTENT, strip=False)
        else:
            content = v["content"]
        fields = {
            "version_label": V.text(data, "version_label", "版ラベル", max_len=50, default=v["version_label"]),
            "content_format": V.enum(data, "content_format", "本文形式", C.CONTENT_FORMATS, default=v["content_format"]),
            "ai_model": V.text(data, "ai_model", "AIモデル", max_len=100, default=v["ai_model"]),
            "prompt": V.text(data, "prompt", "プロンプト", max_len=V.LIMIT_PROMPT, default=v["prompt"], strip=False),
            "generated_at": V.datetime_text({"generated_at": data.get("generated_at", v["generated_at"])},
                                            "generated_at", "生成日時"),
            "created_by": V.text(data, "created_by", "作成者", max_len=100, default=v["created_by"]),
            "change_note": V.text(data, "change_note", "変更内容", max_len=V.LIMIT_MEDIUM, default=v["change_note"]),
        }
        self.conn.execute(
            "UPDATE versions SET version_label=?, content=?, content_format=?, ai_model=?, prompt=?, generated_at=?,"
            " created_by=?, change_note=? WHERE id=?",
            (fields["version_label"] or v["version_label"], content, fields["content_format"], fields["ai_model"],
             fields["prompt"], fields["generated_at"], fields["created_by"], fields["change_note"], vid),
        )
        self.log(v["artifact_id"], "version", vid, "update", f"バージョン {v['version_label']} の情報を更新", actor)
        self._touch(v["artifact_id"])
        self.conn.commit()
        return self.get_version(vid)

    def delete_version(self, vid, actor=""):
        v = self.get_version(vid)
        n = self._one("SELECT COUNT(*) AS n FROM reviews WHERE version_id=?", (vid,))["n"]
        d = self._one("SELECT COUNT(*) AS n FROM decisions WHERE version_id=?", (vid,))["n"]
        if n or d:
            raise Conflict("レビューまたは完成判定が記録されたバージョンは削除できません")
        self.conn.execute("UPDATE findings SET fixed_in_version_id=NULL, status='open' "
                          "WHERE fixed_in_version_id=? AND status='fixed'", (vid,))
        self.conn.execute("DELETE FROM versions WHERE id=?", (vid,))
        self.log(v["artifact_id"], "version", vid, "delete", f"バージョン {v['version_label']} を削除", actor)
        self.conn.commit()
        return {"deleted": vid}

    def latest_version(self, aid):
        return self._one(
            "SELECT * FROM versions WHERE artifact_id=? ORDER BY version_no DESC LIMIT 1", (aid,)
        )

    # ------------------------------------------------------------------ 要求・完成条件
    def list_requirements(self, aid):
        return self._all("SELECT * FROM requirements WHERE artifact_id=? ORDER BY sort_order, id", (aid,))

    def add_requirement(self, aid, data, actor=""):
        V.require_dict(data)
        self.get_artifact(aid)
        text = V.text(data, "text", "要求内容", required=True, max_len=V.LIMIT_MEDIUM)
        kind = V.enum(data, "kind", "区分", C.REQUIREMENT_KINDS, default="requirement")
        priority = V.enum(data, "priority", "重要度", C.REQUIREMENT_PRIORITIES, default="must")
        verification = V.text(data, "verification", "確認方法", max_len=V.LIMIT_MEDIUM)
        order = self._one("SELECT COALESCE(MAX(sort_order),0)+1 AS n FROM requirements WHERE artifact_id=?", (aid,))["n"]
        ts = now_iso()
        cur = self.conn.execute(
            "INSERT INTO requirements(artifact_id, kind, priority, text, verification, sort_order, created_at, updated_at)"
            " VALUES(?,?,?,?,?,?,?,?)",
            (aid, kind, priority, text, verification, order, ts, ts),
        )
        self.log(aid, "requirement", cur.lastrowid, "create",
                 f"{C.label(C.REQUIREMENT_KINDS, kind)}を登録: {text[:60]}", actor)
        self._touch(aid)
        self.conn.commit()
        return self._one("SELECT * FROM requirements WHERE id=?", (cur.lastrowid,))

    def update_requirement(self, rid, data, actor=""):
        V.require_dict(data)
        r = self._one("SELECT * FROM requirements WHERE id=?", (rid,))
        if not r:
            raise NotFound("要求が見つかりません")
        text = V.text(data, "text", "要求内容", required=True, max_len=V.LIMIT_MEDIUM, default=r["text"])
        kind = V.enum(data, "kind", "区分", C.REQUIREMENT_KINDS, default=r["kind"])
        priority = V.enum(data, "priority", "重要度", C.REQUIREMENT_PRIORITIES, default=r["priority"])
        verification = V.text(data, "verification", "確認方法", max_len=V.LIMIT_MEDIUM, default=r["verification"])
        self.conn.execute(
            "UPDATE requirements SET text=?, kind=?, priority=?, verification=?, updated_at=? WHERE id=?",
            (text, kind, priority, verification, now_iso(), rid),
        )
        self.log(r["artifact_id"], "requirement", rid, "update", f"要求を更新: {text[:60]}", actor)
        self._touch(r["artifact_id"])
        self.conn.commit()
        return self._one("SELECT * FROM requirements WHERE id=?", (rid,))

    def delete_requirement(self, rid, actor=""):
        r = self._one("SELECT * FROM requirements WHERE id=?", (rid,))
        if not r:
            raise NotFound("要求が見つかりません")
        self.conn.execute("DELETE FROM requirements WHERE id=?", (rid,))
        self.log(r["artifact_id"], "requirement", rid, "delete", f"要求を削除: {r['text'][:60]}", actor)
        self._touch(r["artifact_id"])
        self.conn.commit()
        return {"deleted": rid}

    # ------------------------------------------------------------------ レビュー
    def create_review(self, aid, data, actor=""):
        V.require_dict(data)
        self.get_artifact(aid)
        vid = V.integer(data, "version_id", "対象バージョン", required=True)
        v = self.get_version(vid)
        if v["artifact_id"] != aid:
            raise ValidationError("対象バージョンがこの成果物に属していません")
        rtype = V.enum(data, "review_type", "レビュー種別", C.REVIEW_TYPES, default="independent")
        reviewer = V.text(data, "reviewer", "レビュアー", max_len=100)
        if rtype == "independent" and not reviewer:
            raise ValidationError("独立レビューではレビュアー名が必須です", {"field": "reviewer"})
        if rtype in ("ai_self", "ai_assist") and not reviewer:
            reviewer = v["ai_model"] or "AI"
        if rtype == "rule" and not reviewer:
            reviewer = "自動ルールチェック"
        round_no = self._one(
            "SELECT COUNT(*)+1 AS n FROM reviews WHERE artifact_id=? AND review_type=?", (aid, rtype)
        )["n"]
        cur = self.conn.execute(
            "INSERT INTO reviews(artifact_id, version_id, round_no, review_type, reviewer, status, started_at)"
            " VALUES(?,?,?,?,?, 'in_progress', ?)",
            (aid, vid, round_no, rtype, reviewer, now_iso()),
        )
        rid = cur.lastrowid
        self.log(aid, "review", rid, "create",
                 f"{C.label(C.REVIEW_TYPES, rtype)} 第{round_no}回を開始({v['version_label']}, {reviewer})", actor)
        if rtype == "independent":
            self._set_status(aid, "in_review")
        else:
            self._touch(aid)
        self.conn.commit()
        return self.get_review(rid)

    def get_review(self, rid):
        r = self._one(
            "SELECT r.*, v.version_no, v.version_label FROM reviews r JOIN versions v ON v.id=r.version_id"
            " WHERE r.id=?", (rid,)
        )
        if not r:
            raise NotFound("レビューが見つかりません")
        r["scores"] = self._all(
            "SELECT rs.*, c.name AS criterion_name, c.key AS criterion_key FROM review_scores rs"
            " JOIN criteria c ON c.id=rs.criterion_id WHERE rs.review_id=? ORDER BY c.sort_order",
            (rid,),
        )
        r["checks"] = self._all("SELECT * FROM requirement_checks WHERE review_id=?", (rid,))
        r["findings"] = self.list_findings({"review_id": rid, "sort": "no", "order": "asc"})
        # 再レビュー: このレビュー対象より前の版で記録された、未完了の指摘を検証対象として提示する
        r["carry_over"] = self._all(
            "SELECT f.*, c.name AS criterion_name, v.version_label AS found_version_label,"
            " fv.version_label AS fixed_version_label FROM findings f"
            " LEFT JOIN criteria c ON c.id=f.criterion_id"
            " JOIN versions v ON v.id=f.version_id"
            " LEFT JOIN versions fv ON fv.id=f.fixed_in_version_id"
            " WHERE f.artifact_id=? AND v.version_no < ? AND f.status IN ('open','fixed','reopened')"
            " ORDER BY f.finding_no",
            (r["artifact_id"], r["version_no"]),
        )
        r["verifications"] = self._all(
            "SELECT fv.*, f.finding_no FROM finding_verifications fv JOIN findings f ON f.id=fv.finding_id"
            " WHERE fv.review_id=? ORDER BY fv.id", (rid,)
        )
        return r

    def update_review(self, rid, data, actor=""):
        V.require_dict(data)
        r = self.get_review(rid)
        summary = V.text(data, "summary", "総評", max_len=V.LIMIT_LONG, default=r["summary"])
        verdict = V.enum(data, "verdict", "判定", C.REVIEW_VERDICTS, default=r["verdict"])
        reviewer = V.text(data, "reviewer", "レビュアー", max_len=100, default=r["reviewer"])
        if r["review_type"] == "independent" and not reviewer:
            raise ValidationError("独立レビューではレビュアー名が必須です", {"field": "reviewer"})
        self.conn.execute("UPDATE reviews SET summary=?, verdict=?, reviewer=? WHERE id=?",
                          (summary, verdict or "", reviewer, rid))
        scores = data.get("scores")
        if scores is not None:
            if not isinstance(scores, list):
                raise ValidationError("scores は配列で指定してください")
            for s in scores:
                V.require_dict(s)
                cid = V.integer(s, "criterion_id", "評価基準", required=True)
                self.get_criterion(cid)
                score = V.integer(s, "score", "評点", min_value=1, max_value=5)
                comment = V.text(s, "comment", "評価コメント", max_len=V.LIMIT_MEDIUM)
                self.conn.execute(
                    "INSERT INTO review_scores(review_id, criterion_id, score, comment) VALUES(?,?,?,?)"
                    " ON CONFLICT(review_id, criterion_id) DO UPDATE SET score=excluded.score, comment=excluded.comment",
                    (rid, cid, score, comment),
                )
        checks = data.get("checks")
        if checks is not None:
            if not isinstance(checks, list):
                raise ValidationError("checks は配列で指定してください")
            for ch in checks:
                V.require_dict(ch)
                req_id = V.integer(ch, "requirement_id", "要求", required=True)
                req = self._one("SELECT * FROM requirements WHERE id=?", (req_id,))
                if not req or req["artifact_id"] != r["artifact_id"]:
                    raise ValidationError(f"この成果物に存在しない要求が指定されました: {req_id}")
                result = V.enum(ch, "result", "充足判定", C.REQUIREMENT_RESULTS)
                note = V.text(ch, "note", "判定メモ", max_len=V.LIMIT_MEDIUM)
                if result is None:
                    self.conn.execute("DELETE FROM requirement_checks WHERE review_id=? AND requirement_id=?",
                                      (rid, req_id))
                else:
                    self.conn.execute(
                        "INSERT INTO requirement_checks(review_id, requirement_id, result, note) VALUES(?,?,?,?)"
                        " ON CONFLICT(review_id, requirement_id) DO UPDATE SET result=excluded.result, note=excluded.note",
                        (rid, req_id, result, note),
                    )
        self.log(r["artifact_id"], "review", rid, "update", f"レビュー(第{r['round_no']}回)の評価を更新", actor)
        self._touch(r["artifact_id"])
        self.conn.commit()
        return self.get_review(rid)

    def complete_review(self, rid, actor=""):
        r = self.get_review(rid)
        if r["status"] == "completed":
            raise Conflict("このレビューは既に完了しています")
        if r["review_type"] == "independent" and not r["verdict"]:
            raise ValidationError("独立レビューを完了するには判定(合格/条件付き合格/不合格)を選択してください",
                                  {"field": "verdict"})
        pending = [c for c in r["carry_over"]
                   if c["status"] == "fixed" and r["review_type"] == "independent"]
        self.conn.execute("UPDATE reviews SET status='completed', completed_at=? WHERE id=?", (now_iso(), rid))
        self.log(r["artifact_id"], "review", rid, "complete",
                 f"{C.label(C.REVIEW_TYPES, r['review_type'])} 第{r['round_no']}回を完了"
                 + (f"(判定: {C.label(C.REVIEW_VERDICTS, r['verdict'])})" if r["verdict"] else ""), actor)
        if r["review_type"] == "independent":
            unresolved = self._one(
                "SELECT COUNT(*) AS n FROM findings WHERE artifact_id=? AND status IN ('open','reopened')",
                (r["artifact_id"],),
            )["n"]
            self._set_status(r["artifact_id"], "revising" if unresolved else "in_review")
        self.conn.commit()
        result = self.get_review(rid)
        result["warnings"] = (
            [f"前回指摘のうち {len(pending)} 件が未検証です(修正済・未検証)"] if pending else []
        )
        return result

    def reopen_review(self, rid, actor=""):
        r = self.get_review(rid)
        if r["status"] != "completed":
            raise Conflict("このレビューは完了していません")
        self.conn.execute("UPDATE reviews SET status='in_progress', completed_at='' WHERE id=?", (rid,))
        self.log(r["artifact_id"], "review", rid, "reopen", f"レビュー第{r['round_no']}回を再開", actor)
        self.conn.commit()
        return self.get_review(rid)

    def delete_review(self, rid, actor=""):
        r = self.get_review(rid)
        if r["status"] == "completed":
            raise Conflict("完了済みのレビューは削除できません。必要なら再開してから削除してください。")
        adopted = [f for f in r["findings"] if f["status"] not in ("candidate", "rejected")]
        if adopted:
            raise Conflict("採用済みの指摘を含むレビューは削除できません")
        self.conn.execute("DELETE FROM reviews WHERE id=?", (rid,))
        self.log(r["artifact_id"], "review", rid, "delete", f"レビュー第{r['round_no']}回を削除", actor)
        self.conn.commit()
        return {"deleted": rid}

    # ------------------------------------------------------------------ 指摘
    def _finding_fields(self, data, current=None):
        cur = current or {}
        severity = V.enum(data, "severity", "重大度", C.SEVERITIES, default=cur.get("severity"), required=True)
        criterion_id = V.integer(data, "criterion_id", "評価観点", default=cur.get("criterion_id"))
        if criterion_id is not None:
            self.get_criterion(criterion_id)
        priority = V.enum(data, "priority", "優先順位", C.PRIORITIES, default=cur.get("priority") or None)
        return {
            "criterion_id": criterion_id,
            "location": V.text(data, "location", "該当箇所", required=True, max_len=V.LIMIT_MEDIUM,
                               default=cur.get("location", "")),
            "problem": V.text(data, "problem", "問題内容", required=True, max_len=V.LIMIT_LONG,
                              default=cur.get("problem", "")),
            "evidence": V.text(data, "evidence", "根拠", max_len=V.LIMIT_LONG, default=cur.get("evidence", "")),
            "impact": V.text(data, "impact", "影響", max_len=V.LIMIT_LONG, default=cur.get("impact", "")),
            "suggestion": V.text(data, "suggestion", "修正案", max_len=V.LIMIT_LONG, default=cur.get("suggestion", "")),
            "severity": severity,
            "priority": priority or suggest_priority(severity),
            "defect_type": V.text(data, "defect_type", "不備分類", max_len=60, default=cur.get("defect_type", "")),
        }

    def add_finding(self, rid, data, actor="", status=None):
        V.require_dict(data)
        r = self.get_review(rid)
        f = self._finding_fields(data)
        source = r["review_type"]
        if status is None:
            status = "open" if source == "independent" else "candidate"
        no = self._one("SELECT COALESCE(MAX(finding_no),0)+1 AS n FROM findings WHERE artifact_id=?",
                       (r["artifact_id"],))["n"]
        ts = now_iso()
        cur = self.conn.execute(
            "INSERT INTO findings(artifact_id, review_id, version_id, finding_no, criterion_id, source, location,"
            " problem, evidence, impact, suggestion, severity, priority, defect_type, status, created_at, updated_at)"
            " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (r["artifact_id"], rid, r["version_id"], no, f["criterion_id"], source, f["location"], f["problem"],
             f["evidence"], f["impact"], f["suggestion"], f["severity"], f["priority"], f["defect_type"], status,
             ts, ts),
        )
        self.log(r["artifact_id"], "finding", cur.lastrowid, "create",
                 f"指摘 F-{no:03d}[{C.label(C.SEVERITIES, f['severity'])}/{f['priority']}] を登録"
                 f"({C.label(C.REVIEW_TYPES, source)}): {f['problem'][:50]}", actor)
        self._touch(r["artifact_id"])
        self.conn.commit()
        return self.get_finding(cur.lastrowid)

    def get_finding(self, fid):
        f = self._one(
            "SELECT f.*, c.name AS criterion_name, c.key AS criterion_key, v.version_label AS found_version_label,"
            " v.version_no AS found_version_no, fv.version_label AS fixed_version_label,"
            " a.title AS artifact_title, r.round_no AS review_round, r.reviewer AS reviewer"
            " FROM findings f LEFT JOIN criteria c ON c.id=f.criterion_id"
            " JOIN versions v ON v.id=f.version_id LEFT JOIN versions fv ON fv.id=f.fixed_in_version_id"
            " JOIN artifacts a ON a.id=f.artifact_id JOIN reviews r ON r.id=f.review_id WHERE f.id=?",
            (fid,),
        )
        if not f:
            raise NotFound("指摘が見つかりません")
        f["verifications"] = self._all(
            "SELECT fv.*, v.version_label FROM finding_verifications fv LEFT JOIN versions v ON v.id=fv.version_id"
            " WHERE fv.finding_id=? ORDER BY fv.id", (fid,)
        )
        f["missing_fields"] = [lbl for key, lbl in (("evidence", "根拠"), ("impact", "影響"), ("suggestion", "修正案"))
                               if not f[key]]
        return f

    def update_finding(self, fid, data, actor=""):
        V.require_dict(data)
        cur = self.get_finding(fid)
        f = self._finding_fields(data, cur)
        status = V.enum(data, "status", "状態", C.FINDING_STATUSES, default=cur["status"])
        note = V.text(data, "resolution_note", "対応メモ", max_len=V.LIMIT_MEDIUM, default=cur["resolution_note"])
        if status == "wont_fix" and not note:
            raise ValidationError("「対応不要」とする場合は理由を対応メモに記入してください", {"field": "resolution_note"})
        if status == "rejected" and cur["status"] != "rejected" and not note and cur["source"] == "independent":
            raise ValidationError("独立レビューの指摘を不採用にする場合は理由を記入してください", {"field": "resolution_note"})
        if status == "verified" and cur["status"] != "verified":
            raise ValidationError("検証済への変更は再レビューの「検証」操作で行ってください", {"field": "status"})
        self.conn.execute(
            "UPDATE findings SET criterion_id=?, location=?, problem=?, evidence=?, impact=?, suggestion=?, severity=?,"
            " priority=?, defect_type=?, status=?, resolution_note=?, updated_at=? WHERE id=?",
            (f["criterion_id"], f["location"], f["problem"], f["evidence"], f["impact"], f["suggestion"],
             f["severity"], f["priority"], f["defect_type"], status, note, now_iso(), fid),
        )
        changes = []
        for k in ("severity", "priority", "status"):
            new = {"severity": f["severity"], "priority": f["priority"], "status": status}[k]
            if new != cur[k]:
                changes.append(f"{k}: {cur[k]}→{new}")
        self.log(cur["artifact_id"], "finding", fid, "update",
                 f"指摘 F-{cur['finding_no']:03d} を更新" + (f"({', '.join(changes)})" if changes else ""), actor)
        self._touch(cur["artifact_id"])
        self.conn.commit()
        return self.get_finding(fid)

    def verify_finding(self, fid, data, actor=""):
        V.require_dict(data)
        f = self.get_finding(fid)
        result = V.enum(data, "result", "検証結果", [("verified", "検証済"), ("reopened", "再指摘")], required=True)
        note = V.text(data, "note", "検証メモ", max_len=V.LIMIT_MEDIUM)
        review_id = V.integer(data, "review_id", "レビュー")
        version_id = None
        verifier = actor
        if review_id is not None:
            r = self.get_review(review_id)
            if r["artifact_id"] != f["artifact_id"]:
                raise ValidationError("別の成果物のレビューは指定できません")
            if r["review_type"] != "independent":
                raise ValidationError("指摘の検証は独立レビューで行ってください")
            version_id = r["version_id"]
            verifier = r["reviewer"] or actor
        if f["status"] not in ("open", "fixed", "reopened", "verified"):
            raise Conflict("この状態の指摘は検証できません")
        if result == "reopened" and not note:
            raise ValidationError("再指摘とする場合は、未解決の内容を検証メモに記入してください", {"field": "note"})
        self.conn.execute(
            "INSERT INTO finding_verifications(finding_id, review_id, version_id, result, note, verified_by, created_at)"
            " VALUES(?,?,?,?,?,?,?)",
            (fid, review_id, version_id, result, note, verifier, now_iso()),
        )
        self.conn.execute("UPDATE findings SET status=?, updated_at=? WHERE id=?", (result, now_iso(), fid))
        self.log(f["artifact_id"], "finding", fid, "verify",
                 f"指摘 F-{f['finding_no']:03d} を{'検証済' if result == 'verified' else '再指摘'}に変更"
                 + (f": {note[:50]}" if note else ""), actor)
        self._touch(f["artifact_id"])
        self.conn.commit()
        return self.get_finding(fid)

    def adopt_finding(self, fid, data, actor=""):
        """候補(AI補助・ルール・AI自己評価)を採否する。"""
        V.require_dict(data)
        f = self.get_finding(fid)
        if f["status"] != "candidate":
            raise Conflict("候補状態の指摘のみ採否できます")
        adopt = V.boolean(data, "adopt", default=True)
        note = V.text(data, "note", "採否メモ", max_len=V.LIMIT_MEDIUM)
        status = "open" if adopt else "rejected"
        self.conn.execute("UPDATE findings SET status=?, resolution_note=?, updated_at=? WHERE id=?",
                          (status, note, now_iso(), fid))
        self.log(f["artifact_id"], "finding", fid, "adopt" if adopt else "reject",
                 f"候補 F-{f['finding_no']:03d} を{'採用' if adopt else '不採用'}", actor)
        self.conn.commit()
        return self.get_finding(fid)

    def delete_finding(self, fid, actor=""):
        f = self.get_finding(fid)
        if f["status"] not in ("candidate", "rejected"):
            raise Conflict("採用済みの指摘は削除できません。「不採用」または「対応不要」に変更してください。")
        self.conn.execute("DELETE FROM findings WHERE id=?", (fid,))
        self.log(f["artifact_id"], "finding", fid, "delete", f"候補 F-{f['finding_no']:03d} を削除", actor)
        self.conn.commit()
        return {"deleted": fid}

    def list_findings(self, params=None):
        p = params or {}
        where, args = [], []
        for key, col in (("artifact_id", "f.artifact_id"), ("review_id", "f.review_id"),
                         ("version_id", "f.version_id"), ("criterion_id", "f.criterion_id")):
            if p.get(key) not in (None, ""):
                where.append(f"{col}=?")
                args.append(int(p[key]))
        for key, col in (("severity", "f.severity"), ("priority", "f.priority"), ("source", "f.source"),
                         ("defect_type", "f.defect_type"), ("ai_model", "v.ai_model"),
                         ("artifact_type", "a.artifact_type")):
            if p.get(key):
                where.append(f"{col}=?")
                args.append(p[key])
        status = p.get("status")
        if status == "unresolved":
            where.append("f.status IN ('open','fixed','reopened')")
        elif status == "closed":
            where.append("f.status IN ('verified','wont_fix','rejected')")
        elif status:
            where.append("f.status=?")
            args.append(status)
        sample = p.get("sample", "all")
        if sample == "real":
            where.append("a.is_sample=0")
        elif sample == "sample":
            where.append("a.is_sample=1")
        q = (p.get("q") or "").strip()
        if q:
            like = f"%{q}%"
            where.append("(f.problem LIKE ? OR f.location LIKE ? OR f.evidence LIKE ? OR f.suggestion LIKE ?"
                         " OR f.impact LIKE ? OR f.defect_type LIKE ? OR a.title LIKE ?)")
            args += [like] * 7
        sort_map = {
            "no": "f.artifact_id, f.finding_no", "updated": "f.updated_at", "created": "f.created_at",
            "severity": "sev_rank", "priority": "f.priority", "status": "f.status", "artifact": "a.title",
        }
        sort = sort_map.get(p.get("sort") or "severity", "sev_rank")
        order = (p.get("order") or "").lower()
        if not order:
            order = "desc" if sort == "sev_rank" else "asc"
        if sort == "f.priority":  # P1 が先頭に来る方が自然なので反転
            order = "asc" if order == "desc" else "desc"
        order = "ASC" if order == "asc" else "DESC"
        sql = f"""
        SELECT f.*, c.name AS criterion_name, c.key AS criterion_key, a.title AS artifact_title,
          a.is_sample AS is_sample, v.version_label AS found_version_label, v.version_no AS found_version_no,
          v.ai_model AS ai_model, fv.version_label AS fixed_version_label,
          CASE f.severity WHEN 'critical' THEN 4 WHEN 'major' THEN 3 WHEN 'minor' THEN 2 ELSE 1 END AS sev_rank
        FROM findings f
        JOIN artifacts a ON a.id=f.artifact_id
        JOIN versions v ON v.id=f.version_id
        LEFT JOIN versions fv ON fv.id=f.fixed_in_version_id
        LEFT JOIN criteria c ON c.id=f.criterion_id
        {"WHERE " + " AND ".join(where) if where else ""}
        ORDER BY {sort} {order}, f.priority ASC, f.id ASC
        """
        return self._all(sql, args)

    # ------------------------------------------------------------------ 完成判定
    def evaluate_gate(self, aid):
        """最新版に対して完成判定の条件を評価する。

        必須条件(fail で承認不可)と警告(warn: 承認可だが要確認)を区別して返す。
        """
        self.get_artifact(aid)
        latest = self.latest_version(aid)
        checks = []

        def add(key, label, status, detail):
            checks.append({"key": key, "label": label, "status": status, "detail": detail})

        if not latest:
            add("version", "成果物のバージョンが登録されている", "fail", "バージョンが未登録です")
            return {"version_id": None, "version_label": None, "checks": checks, "can_approve": False}

        vid = latest["id"]
        add("version", "成果物のバージョンが登録されている", "pass", f"最新版: {latest['version_label']}")

        reqs = self.list_requirements(aid)
        indep = self._all(
            "SELECT * FROM reviews WHERE version_id=? AND review_type='independent' AND status='completed'"
            " ORDER BY completed_at DESC, id DESC", (vid,)
        )
        if indep:
            add("independent_review", "最新版に完了済みの独立レビューがある", "pass",
                f"{len(indep)}件(最新: 第{indep[0]['round_no']}回 {indep[0]['reviewer']})")
        else:
            add("independent_review", "最新版に完了済みの独立レビューがある", "fail",
                "最新版の独立レビューが未完了です。AI自己評価・AI補助・自動チェックは根拠になりません。")

        if not reqs:
            add("requirements", "要求・完成条件が登録されている", "fail", "要求・完成条件が未登録です")
        else:
            add("requirements", "要求・完成条件が登録されている", "pass", f"{len(reqs)}件")
            # 各要求について、最新版の独立レビューのうち最も新しい判定を採用する
            latest_result = {}
            for rv in indep:
                for ch in self._all("SELECT * FROM requirement_checks WHERE review_id=?", (rv["id"],)):
                    latest_result.setdefault(ch["requirement_id"], ch["result"])
            must = [r for r in reqs if r["priority"] == "must"]
            unmet = [r for r in must if latest_result.get(r["id"]) not in ("met", "na")]
            if must and unmet:
                add("must_requirements", "必須の要求・完成条件がすべて充足", "fail",
                    "未充足または未判定: " + " / ".join(r["text"][:40] for r in unmet[:5])
                    + (f" ほか{len(unmet) - 5}件" if len(unmet) > 5 else ""))
            else:
                add("must_requirements", "必須の要求・完成条件がすべて充足", "pass",
                    f"必須 {len(must)}件 充足" if must else "必須項目なし")
            others = [r for r in reqs if r["priority"] != "must"]
            weak = [r for r in others if latest_result.get(r["id"]) not in ("met", "na")]
            if weak:
                add("other_requirements", "推奨・任意の要求の充足", "warn",
                    f"{len(weak)}件が未充足または未判定")

        crit = self.selected_criteria(aid)
        if not crit:
            add("criteria", "評価基準が選択され、すべて評価済み", "fail", "評価基準が未選択です")
        else:
            scored = set()
            low = []
            for rv in indep:
                for s in self._all("SELECT rs.*, c.name FROM review_scores rs JOIN criteria c ON c.id=rs.criterion_id"
                                   " WHERE rs.review_id=?", (rv["id"],)):
                    if s["score"] is not None and s["criterion_id"] not in scored:
                        scored.add(s["criterion_id"])
                        if s["score"] <= 2:
                            low.append(f"{s['name']}={s['score']}")
            missing = [c["name"] for c in crit if c["id"] not in scored]
            if missing:
                add("criteria", "評価基準が選択され、すべて評価済み", "fail", "未評価: " + "、".join(missing))
            else:
                add("criteria", "評価基準が選択され、すべて評価済み", "pass", f"{len(crit)}観点を評価済み")
            if low:
                add("low_scores", "低評点(2以下)の観点がない", "warn", "低評点: " + "、".join(low))

        blocking = self._all(
            "SELECT finding_no, severity, status FROM findings WHERE artifact_id=? AND status IN ('open','fixed','reopened')"
            " AND severity IN ('critical','major') ORDER BY finding_no", (aid,)
        )
        if blocking:
            add("blocking_findings", "致命・重大の指摘がすべて検証済または対応不要", "fail",
                "未解決: " + "、".join(f"F-{b['finding_no']:03d}({C.label(C.FINDING_STATUSES, b['status'])})"
                                    for b in blocking[:10]))
        else:
            add("blocking_findings", "致命・重大の指摘がすべて検証済または対応不要", "pass", "なし")

        minor = self._one(
            "SELECT COUNT(*) AS n FROM findings WHERE artifact_id=? AND status IN ('open','fixed','reopened')"
            " AND severity IN ('minor','info')", (aid,)
        )["n"]
        if minor:
            add("minor_findings", "軽微・参考の指摘の未解決", "warn", f"{minor}件が未解決")

        candidates = self._one(
            "SELECT COUNT(*) AS n FROM findings WHERE artifact_id=? AND status='candidate'", (aid,)
        )["n"]
        if candidates:
            add("candidates", "AI補助・自動チェックの候補が採否済み", "warn", f"{candidates}件が未採否")

        incomplete = self._one(
            "SELECT COUNT(*) AS n FROM findings WHERE artifact_id=? AND status NOT IN ('rejected','candidate')"
            " AND severity IN ('critical','major') AND (evidence='' OR suggestion='')", (aid,)
        )["n"]
        if incomplete:
            add("finding_quality", "致命・重大の指摘に根拠と修正案が記録されている", "warn",
                f"{incomplete}件で根拠または修正案が未記入")

        can_approve = all(c["status"] != "fail" for c in checks)
        return {"version_id": vid, "version_label": latest["version_label"], "checks": checks,
                "can_approve": can_approve}

    def record_decision(self, aid, data, actor=""):
        V.require_dict(data)
        a = self.get_artifact(aid)
        decision = V.enum(data, "decision", "判定", C.DECISIONS, required=True)
        reason = V.text(data, "reason", "判定理由", max_len=V.LIMIT_LONG)
        judged_by = V.text(data, "judged_by", "判定者", required=True, max_len=100)
        gate = self.evaluate_gate(aid)
        if gate["version_id"] is None:
            raise ValidationError("バージョンが未登録のため判定できません")
        if decision == "approved" and not gate["can_approve"]:
            raise ValidationError("完成条件を満たしていないため「完成(合格)」にできません。"
                                  "条件付き完成とする場合は理由を記入してください。",
                                  {"gate": gate})
        if decision in ("conditional", "rejected", "on_hold") and not reason:
            raise ValidationError("この判定には理由の記入が必要です", {"field": "reason"})
        cur = self.conn.execute(
            "INSERT INTO decisions(artifact_id, version_id, decision, reason, judged_by, gate_snapshot, created_at)"
            " VALUES(?,?,?,?,?,?,?)",
            (aid, gate["version_id"], decision, reason, judged_by, json.dumps(gate, ensure_ascii=False), now_iso()),
        )
        status = {"approved": "approved", "conditional": "conditional", "rejected": "rejected",
                  "on_hold": "on_hold"}[decision]
        self._set_status(aid, status)
        self.log(aid, "decision", cur.lastrowid, "create",
                 f"完成判定: {C.label(C.DECISIONS, decision)}({gate['version_label']}, 判定者 {judged_by})", actor)
        self.conn.commit()
        return self._one("SELECT * FROM decisions WHERE id=?", (cur.lastrowid,))

    # ------------------------------------------------------------------ ワークフロー進捗
    def workflow(self, aid):
        a = self.get_artifact(aid)
        latest = self.latest_version(aid)
        n_req = self._one("SELECT COUNT(*) AS n FROM requirements WHERE artifact_id=?", (aid,))["n"]
        n_crit = self._one("SELECT COUNT(*) AS n FROM artifact_criteria WHERE artifact_id=?", (aid,))["n"]
        n_indep_done = self._one(
            "SELECT COUNT(*) AS n FROM reviews WHERE artifact_id=? AND review_type='independent' AND status='completed'",
            (aid,))["n"]
        n_findings = self._one(
            "SELECT COUNT(*) AS n FROM findings WHERE artifact_id=? AND status NOT IN ('candidate','rejected')",
            (aid,))["n"]
        n_versions = self._one("SELECT COUNT(*) AS n FROM versions WHERE artifact_id=?", (aid,))["n"]
        rereview = 0
        if latest and latest["version_no"] > 1:
            rereview = self._one(
                "SELECT COUNT(*) AS n FROM reviews WHERE version_id=? AND review_type='independent' AND status='completed'",
                (latest["id"],))["n"]
        decision = None
        if latest:
            decision = self._one("SELECT * FROM decisions WHERE version_id=? ORDER BY id DESC LIMIT 1", (latest["id"],))
        any_review = n_indep_done > 0
        steps = [
            ("register", "成果物の登録", bool(latest), "本文(バージョン1)を登録" if not latest else f"{n_versions}版"),
            ("requirements", "要求・完成条件の登録", n_req > 0, f"{n_req}件"),
            ("criteria", "評価基準の選択", n_crit > 0, f"{n_crit}観点"),
            ("findings", "レビュー指摘の登録", any_review, f"指摘{n_findings}件 / 完了レビュー{n_indep_done}回"),
            ("severity", "重大度と優先順位の設定", any_review, "指摘ごとに設定" if n_findings else "指摘なし"),
            ("diff", "修正前後の差分確認", n_versions >= 2, f"{n_versions}版"),
            ("rereview", "再レビュー", rereview > 0, "最新版の独立レビュー完了" if rereview else "未実施"),
            ("decision", "完成判定", decision is not None,
             C.label(C.DECISIONS, decision["decision"]) if decision else "未判定"),
        ]
        # 指摘ゼロで1回目のレビューにより完成する場合、差分確認・再レビューは「省略可」とする
        no_revision_needed = (n_versions == 1 and any_review and n_findings == 0)
        result = []
        for i, (key, name, done, detail) in enumerate(steps, start=1):
            state = "done" if done else "todo"
            if key in ("diff", "rereview") and not done and no_revision_needed:
                state, detail = "skipped", "修正不要のため省略可"
            result.append({"no": i, "key": key, "name": name, "state": state, "detail": detail})
        current = next((s["no"] for s in result if s["state"] == "todo"), None)
        return {"steps": result, "current": current, "status": a["status"]}

    # ------------------------------------------------------------------ 履歴
    def events(self, aid=None, limit=200):
        if aid is None:
            return self._all(
                "SELECT e.*, a.title AS artifact_title FROM events e LEFT JOIN artifacts a ON a.id=e.artifact_id"
                " ORDER BY e.id DESC LIMIT ?", (limit,))
        return self._all("SELECT * FROM events WHERE artifact_id=? ORDER BY id DESC LIMIT ?", (aid, limit))

    # ------------------------------------------------------------------ 改善アクション
    def list_improvements(self, params=None):
        p = params or {}
        where, args = [], []
        if p.get("status"):
            where.append("status=?")
            args.append(p["status"])
        if p.get("target"):
            where.append("target=?")
            args.append(p["target"])
        return self._all(
            "SELECT * FROM improvements" + (" WHERE " + " AND ".join(where) if where else "")
            + " ORDER BY CASE status WHEN 'proposed' THEN 0 WHEN 'adopted' THEN 1 WHEN 'done' THEN 2 ELSE 3 END, id DESC",
            args)

    def _improvement_fields(self, data, cur=None):
        cur = cur or {}
        return {
            "title": V.text(data, "title", "改善策", required=True, max_len=V.LIMIT_SHORT, default=cur.get("title")),
            "target": V.enum(data, "target", "対象", C.IMPROVEMENT_TARGETS, default=cur.get("target", "prompt")),
            "description": V.text(data, "description", "内容", max_len=V.LIMIT_LONG, default=cur.get("description", "")),
            "criterion_key": V.text(data, "criterion_key", "関連観点", max_len=60, default=cur.get("criterion_key", "")),
            "defect_type": V.text(data, "defect_type", "関連不備分類", max_len=60, default=cur.get("defect_type", "")),
            "status": V.enum(data, "status", "状態", C.IMPROVEMENT_STATUSES, default=cur.get("status", "proposed")),
            "effect_note": V.text(data, "effect_note", "効果メモ", max_len=V.LIMIT_MEDIUM,
                                  default=cur.get("effect_note", "")),
        }

    def create_improvement(self, data, actor="", is_sample=False):
        V.require_dict(data)
        f = self._improvement_fields(data)
        ts = now_iso()
        cur = self.conn.execute(
            "INSERT INTO improvements(title, target, description, criterion_key, defect_type, status, effect_note,"
            " is_sample, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
            (f["title"], f["target"], f["description"], f["criterion_key"], f["defect_type"], f["status"],
             f["effect_note"], int(is_sample), ts, ts),
        )
        self.log(None, "improvement", cur.lastrowid, "create", f"改善策を登録: {f['title']}", actor)
        self.conn.commit()
        return self._one("SELECT * FROM improvements WHERE id=?", (cur.lastrowid,))

    def update_improvement(self, iid, data, actor=""):
        V.require_dict(data)
        cur = self._one("SELECT * FROM improvements WHERE id=?", (iid,))
        if not cur:
            raise NotFound("改善策が見つかりません")
        f = self._improvement_fields(data, cur)
        self.conn.execute(
            "UPDATE improvements SET title=?, target=?, description=?, criterion_key=?, defect_type=?, status=?,"
            " effect_note=?, updated_at=? WHERE id=?",
            (f["title"], f["target"], f["description"], f["criterion_key"], f["defect_type"], f["status"],
             f["effect_note"], now_iso(), iid),
        )
        self.log(None, "improvement", iid, "update", f"改善策を更新: {f['title']}", actor)
        self.conn.commit()
        return self._one("SELECT * FROM improvements WHERE id=?", (iid,))

    def delete_improvement(self, iid, actor=""):
        cur = self._one("SELECT * FROM improvements WHERE id=?", (iid,))
        if not cur:
            raise NotFound("改善策が見つかりません")
        self.conn.execute("DELETE FROM improvements WHERE id=?", (iid,))
        self.log(None, "improvement", iid, "delete", f"改善策を削除: {cur['title']}", actor)
        self.conn.commit()
        return {"deleted": iid}

    # ------------------------------------------------------------------ ダッシュボード
    def dashboard(self):
        def count(sql, args=()):
            return self._one(sql, args)["n"]

        by_status = {r["status"]: r["n"] for r in self._all(
            "SELECT status, COUNT(*) AS n FROM artifacts WHERE archived=0 GROUP BY status")}
        by_sev = {r["severity"]: r["n"] for r in self._all(
            "SELECT severity, COUNT(*) AS n FROM findings WHERE status IN ('open','fixed','reopened') GROUP BY severity")}
        return {
            "artifacts_total": count("SELECT COUNT(*) AS n FROM artifacts WHERE archived=0"),
            "artifacts_real": count("SELECT COUNT(*) AS n FROM artifacts WHERE archived=0 AND is_sample=0"),
            "artifacts_sample": count("SELECT COUNT(*) AS n FROM artifacts WHERE is_sample=1"),
            "by_status": by_status,
            "unresolved_by_severity": by_sev,
            "unverified_fixed": count("SELECT COUNT(*) AS n FROM findings WHERE status='fixed'"),
            "candidates": count("SELECT COUNT(*) AS n FROM findings WHERE status='candidate'"),
            "reviews_in_progress": count("SELECT COUNT(*) AS n FROM reviews WHERE status='in_progress'"),
            "attention": self._all(
                "SELECT a.id, a.title, a.status, a.is_sample,"
                " (SELECT COUNT(*) FROM findings f WHERE f.artifact_id=a.id AND f.status IN ('open','fixed','reopened')"
                "   AND f.severity IN ('critical','major')) AS blocking,"
                " (SELECT COUNT(*) FROM findings f WHERE f.artifact_id=a.id AND f.status='fixed') AS to_verify"
                " FROM artifacts a WHERE a.archived=0 AND a.status NOT IN ('approved','conditional')"
                " ORDER BY blocking DESC, to_verify DESC, a.updated_at DESC LIMIT 8"),
            "recent_events": self.events(limit=12),
        }
