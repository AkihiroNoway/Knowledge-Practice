"""データアクセスと業務ルール(採番・検証・履歴・承認・ベースライン)。

すべての更新は 1 トランザクション内で「本体の変更」と「履歴の記録」を同時に行う。
"""
from __future__ import annotations

import json
import re
import sqlite3
import threading
from contextlib import contextmanager
from datetime import datetime
from typing import Any, Iterator

from . import constants as C


class AppError(Exception):
    status = 400


class ValidationError(AppError):
    status = 400


class NotFound(AppError):
    status = 404


class Conflict(AppError):
    status = 409


def now() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


ITEM_FIELDS = ["title", "description", "status", "progress", "priority", "owner",
               "minutes", "tags", "attrs"]
# 承認済み項目でこれらが変わると再承認が必要(状態を下書きへ戻す)
CONTENT_FIELDS = {"title", "description", "minutes", "attrs"}
FIELD_LABELS = {
    "title": "タイトル", "description": "説明", "status": "承認状態", "progress": "対応状況",
    "priority": "優先度", "owner": "担当者", "minutes": "時間(分)", "tags": "タグ",
    "kind": "関連種別", "note": "備考", "type": "種別", "deleted": "削除",
}
PROJECT_FIELDS = ["code", "name", "customer", "description", "total_minutes", "days"]
PROJECT_FIELD_LABELS = {"code": "コード", "name": "研修名", "customer": "顧客",
                        "description": "概要", "total_minutes": "研修時間(分)", "days": "日数"}


def _attr_label(type_code: str, key: str) -> str:
    for f in C.TYPE_MAP.get(type_code, {}).get("fields", []):
        if f["key"] == key:
            return f["label"]
    return key


def diff_items(before: dict | None, after: dict | None) -> list[dict]:
    """項目スナップショット同士のフィールド差分。attrs はキー単位に展開する。"""
    before = before or {}
    after = after or {}
    type_code = after.get("type") or before.get("type") or ""
    out: list[dict] = []
    for f in ITEM_FIELDS:
        if f == "attrs":
            ba = before.get("attrs") or {}
            aa = after.get("attrs") or {}
            for k in sorted(set(ba) | set(aa)):
                if ba.get(k) != aa.get(k):
                    out.append({"field": f"attrs.{k}", "label": _attr_label(type_code, k),
                                "before": ba.get(k), "after": aa.get(k)})
            continue
        if before.get(f) != after.get(f):
            out.append({"field": f, "label": FIELD_LABELS.get(f, f),
                        "before": before.get(f), "after": after.get(f)})
    return out


def diff_dicts(before: dict | None, after: dict | None, fields: list[str], labels: dict) -> list[dict]:
    before = before or {}
    after = after or {}
    return [{"field": f, "label": labels.get(f, f), "before": before.get(f), "after": after.get(f)}
            for f in fields if before.get(f) != after.get(f)]


def _clean_str(value: Any, label: str, max_len: int, required: bool = False) -> str:
    if value is None:
        value = ""
    if not isinstance(value, (str, int, float)):
        raise ValidationError(f"{label}の形式が不正です。")
    s = str(value).replace("\r\n", "\n").strip()
    if required and not s:
        raise ValidationError(f"{label}は必須です。")
    if len(s) > max_len:
        raise ValidationError(f"{label}は{max_len}文字以内で入力してください(現在{len(s)}文字)。")
    return s


def _clean_int(value: Any, label: str, lo: int, hi: int) -> int | None:
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        raise ValidationError(f"{label}は整数で入力してください。")
    if isinstance(value, float):
        if not value.is_integer():
            raise ValidationError(f"{label}は整数で入力してください。")
        value = int(value)
    if isinstance(value, str):
        v = value.strip()
        if not re.fullmatch(r"-?\d+", v):
            raise ValidationError(f"{label}は整数で入力してください。")
        value = int(v)
    if not isinstance(value, int):
        raise ValidationError(f"{label}は整数で入力してください。")
    if value < lo or value > hi:
        raise ValidationError(f"{label}は{lo}以上{hi}以下で入力してください。")
    return value


def _clean_number(value: Any, label: str, lo: float, hi: float) -> float | int | None:
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        raise ValidationError(f"{label}は数値で入力してください。")
    try:
        num = float(value)
    except (TypeError, ValueError):
        raise ValidationError(f"{label}は数値で入力してください。") from None
    if num != num or num < lo or num > hi:  # NaN 対策を含む
        raise ValidationError(f"{label}は{lo:g}以上{hi:g}以下で入力してください。")
    return int(num) if num.is_integer() else num


def _choice(value: Any, label: str, choices: list[str], default: str) -> str:
    if value is None or value == "":
        return default
    if value not in choices:
        raise ValidationError(f"{label}の値「{value}」は不正です。選択肢: {'、'.join(choices)}")
    return value


def _clean_attrs(type_code: str, attrs: Any) -> dict:
    if attrs is None:
        return {}
    if not isinstance(attrs, dict):
        raise ValidationError("追加属性の形式が不正です。")
    fields = {f["key"]: f for f in C.TYPE_MAP[type_code]["fields"]}
    out: dict = {}
    for k, v in attrs.items():
        if k not in fields:
            raise ValidationError(f"種別「{C.TYPE_MAP[type_code]['label']}」に属性「{k}」はありません。")
        f = fields[k]
        if v is None or v == "":
            continue
        if f["kind"] == "number":
            out[k] = _clean_number(v, f["label"], 0, 1_000_000)
        elif f["kind"] == "select":
            out[k] = _choice(v, f["label"], f["options"], "")
        elif f["kind"] == "date":
            s = _clean_str(v, f["label"], 10)
            if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", s):
                raise ValidationError(f"{f['label']}は YYYY-MM-DD 形式で入力してください。")
            try:
                datetime.strptime(s, "%Y-%m-%d")
            except ValueError:
                raise ValidationError(f"{f['label']}の日付「{s}」は存在しません。") from None
            out[k] = s
        else:
            out[k] = _clean_str(v, f["label"], C.LIMITS["attr_text_max"])
        if out.get(k) in ("", None):
            out.pop(k, None)
    return out


class Store:
    """業務ロジックを含むリポジトリ。スレッド間で 1 接続を共有し、RLock で直列化する。"""

    def __init__(self, conn: sqlite3.Connection):
        self.conn = conn
        self.lock = threading.RLock()

    # ------------------------------------------------------------------ 基盤
    @contextmanager
    def tx(self) -> Iterator[sqlite3.Connection]:
        with self.lock:
            if self.conn.in_transaction:  # 入れ子はそのまま外側に合流
                yield self.conn
                return
            self.conn.execute("BEGIN IMMEDIATE")
            try:
                yield self.conn
            except BaseException:
                self.conn.execute("ROLLBACK")
                raise
            else:
                self.conn.execute("COMMIT")

    def _q(self, sql: str, params: tuple | list = ()) -> list[sqlite3.Row]:
        with self.lock:
            return self.conn.execute(sql, params).fetchall()

    def _log(self, project_id: int, entity: str, entity_id: int | None, uid: str, action: str,
             actor: str, before: dict | None, after: dict | None, diff: list | None,
             comment: str = "") -> None:
        self.conn.execute(
            "INSERT INTO history(project_id, entity, entity_id, uid, action, actor, comment, before, after, diff, at)"
            " VALUES(?,?,?,?,?,?,?,?,?,?,?)",
            (project_id, entity, entity_id, uid, action, actor or "", comment or "",
             json.dumps(before, ensure_ascii=False) if before is not None else None,
             json.dumps(after, ensure_ascii=False) if after is not None else None,
             json.dumps(diff, ensure_ascii=False) if diff is not None else None,
             now()),
        )

    # ------------------------------------------------------------ プロジェクト
    @staticmethod
    def _project_row(r: sqlite3.Row) -> dict:
        d = dict(r)
        d["is_sample"] = bool(d["is_sample"])
        return d

    def list_projects(self) -> list[dict]:
        rows = self._q(
            "SELECT p.*, (SELECT COUNT(*) FROM items i WHERE i.project_id=p.id AND i.deleted=0) AS item_count"
            " FROM projects p ORDER BY p.is_sample, p.code")
        return [self._project_row(r) for r in rows]

    def get_project(self, project_id: int) -> dict:
        rows = self._q("SELECT * FROM projects WHERE id=?", (project_id,))
        if not rows:
            raise NotFound("指定された研修プロジェクトが見つかりません。")
        return self._project_row(rows[0])

    def find_project_by_code(self, code: str) -> dict | None:
        rows = self._q("SELECT * FROM projects WHERE code=?", (code,))
        return self._project_row(rows[0]) if rows else None

    def _validate_project(self, data: dict, partial: bool) -> dict:
        out: dict = {}
        if not partial or "code" in data:
            code = _clean_str(data.get("code"), "コード", 8, required=True).upper()
            if not re.fullmatch(C.PROJECT_CODE_PATTERN, code):
                raise ValidationError("コードは英大文字で始まる英大文字・数字2〜8文字で入力してください(例: PY, PMO2)。")
            out["code"] = code
        if not partial or "name" in data:
            out["name"] = _clean_str(data.get("name"), "研修名", C.LIMITS["project_name_max"], required=True)
        if not partial or "customer" in data:
            out["customer"] = _clean_str(data.get("customer"), "顧客", 200)
        if not partial or "description" in data:
            out["description"] = _clean_str(data.get("description"), "概要", C.LIMITS["text_max"])
        if not partial or "total_minutes" in data:
            out["total_minutes"] = _clean_int(data.get("total_minutes"), "研修時間(分)", 0, C.LIMITS["minutes_max"])
        if not partial or "days" in data:
            out["days"] = _clean_number(data.get("days"), "日数", 0, 365)
        return out

    def create_project(self, data: dict, actor: str = "", is_sample: bool = False) -> dict:
        vals = self._validate_project(data, partial=False)
        with self.tx() as c:
            if c.execute("SELECT 1 FROM projects WHERE code=?", (vals["code"],)).fetchone():
                raise Conflict(f"コード「{vals['code']}」は既に使われています。")
            ts = now()
            cur = c.execute(
                "INSERT INTO projects(code,name,customer,description,total_minutes,days,is_sample,created_at,updated_at)"
                " VALUES(?,?,?,?,?,?,?,?,?)",
                (vals["code"], vals["name"], vals["customer"], vals["description"],
                 vals["total_minutes"], vals["days"], int(is_sample), ts, ts))
            pid = cur.lastrowid
            self._log(pid, "project", pid, vals["code"], "create", actor, None, vals, None)
        return self.get_project(pid)

    def update_project(self, project_id: int, data: dict, actor: str = "") -> dict:
        before = self.get_project(project_id)
        vals = self._validate_project(data, partial=True)
        if "code" in vals and vals["code"] != before["code"]:
            raise ValidationError("コードは項目IDの一部のため変更できません。")
        vals.pop("code", None)
        if not vals:
            return before
        with self.tx() as c:
            sets = ", ".join(f"{k}=?" for k in vals)
            c.execute(f"UPDATE projects SET {sets}, updated_at=? WHERE id=?",
                      (*vals.values(), now(), project_id))
            after = self.get_project(project_id)
            d = diff_dicts(before, after, PROJECT_FIELDS, PROJECT_FIELD_LABELS)
            if d:
                self._log(project_id, "project", project_id, before["code"], "update", actor,
                          {k: before[k] for k in PROJECT_FIELDS}, {k: after[k] for k in PROJECT_FIELDS}, d)
        return after

    def delete_project(self, project_id: int) -> None:
        self.get_project(project_id)
        with self.tx() as c:
            c.execute("DELETE FROM projects WHERE id=?", (project_id,))

    # ------------------------------------------------------------------ 項目
    @staticmethod
    def _item_row(r: sqlite3.Row) -> dict:
        d = dict(r)
        d["attrs"] = json.loads(d["attrs"] or "{}")
        d["deleted"] = bool(d["deleted"])
        return d

    @staticmethod
    def snapshot_of(item: dict) -> dict:
        keys = ["uid", "type", *ITEM_FIELDS, "version", "deleted"]
        return {k: item.get(k) for k in keys}

    def list_items(self, project_id: int, include_deleted: bool = False) -> list[dict]:
        sql = "SELECT * FROM items WHERE project_id=?"
        if not include_deleted:
            sql += " AND deleted=0"
        return [self._item_row(r) for r in self._q(sql + " ORDER BY id", (project_id,))]

    def get_item(self, item_id: int) -> dict:
        rows = self._q("SELECT * FROM items WHERE id=?", (item_id,))
        if not rows:
            raise NotFound("指定された項目が見つかりません。")
        return self._item_row(rows[0])

    def get_item_by_uid(self, uid: str) -> dict:
        rows = self._q("SELECT * FROM items WHERE uid=?", (uid,))
        if not rows:
            raise NotFound(f"項目「{uid}」が見つかりません。")
        return self._item_row(rows[0])

    def _validate_item(self, type_code: str, data: dict, partial: bool) -> dict:
        out: dict = {}
        L = C.LIMITS

        def has(k: str) -> bool:
            return (not partial) or (k in data)

        if has("title"):
            out["title"] = _clean_str(data.get("title"), "タイトル", L["title_max"], required=True)
        if has("description"):
            out["description"] = _clean_str(data.get("description"), "説明", L["text_max"])
        if has("progress"):
            out["progress"] = _choice(data.get("progress"), "対応状況", C.PROGRESSES, "未着手")
        if has("priority"):
            out["priority"] = _choice(data.get("priority"), "優先度", C.PRIORITIES, "中")
        if has("owner"):
            out["owner"] = _clean_str(data.get("owner"), "担当者", L["owner_max"])
        if has("tags"):
            tags = data.get("tags")
            if isinstance(tags, list):
                tags = ", ".join(str(t) for t in tags)
            tags_s = _clean_str(tags, "タグ", L["tags_max"])
            out["tags"] = ", ".join(t.strip() for t in re.split(r"[,、]", tags_s) if t.strip())
        if has("minutes"):
            out["minutes"] = _clean_int(data.get("minutes"), "時間(分)", 0, L["minutes_max"])
        if has("attrs"):
            out["attrs"] = _clean_attrs(type_code, data.get("attrs"))
        return out

    def _next_uid(self, c: sqlite3.Connection, project: dict, type_code: str) -> str:
        row = c.execute("SELECT next_no FROM id_counters WHERE project_id=? AND type=?",
                        (project["id"], type_code)).fetchone()
        no = row["next_no"] if row else 1
        while True:  # 念のため既存IDとの衝突を回避(採番は再利用しない)
            uid = f"{project['code']}-{type_code}-{no:03d}"
            if not c.execute("SELECT 1 FROM items WHERE uid=?", (uid,)).fetchone():
                break
            no += 1
        c.execute("INSERT INTO id_counters(project_id,type,next_no) VALUES(?,?,?)"
                  " ON CONFLICT(project_id,type) DO UPDATE SET next_no=excluded.next_no",
                  (project["id"], type_code, no + 1))
        return uid

    def create_item(self, project_id: int, data: dict, actor: str = "", uid: str | None = None) -> dict:
        project = self.get_project(project_id)
        type_code = data.get("type")
        if type_code not in C.TYPE_MAP:
            raise ValidationError("種別が不正です。")
        vals = self._validate_item(type_code, data, partial=False)
        status = _choice(data.get("status"), "承認状態", C.STATUSES, "下書き")
        with self.tx() as c:
            if uid is None:
                uid = self._next_uid(c, project, type_code)
            else:
                if not re.fullmatch(rf"{re.escape(project['code'])}-{type_code}-\d{{3,6}}", uid):
                    raise ValidationError(f"項目ID「{uid}」の形式が不正です。")
                if c.execute("SELECT 1 FROM items WHERE uid=?", (uid,)).fetchone():
                    raise Conflict(f"項目ID「{uid}」は既に存在します。")
                no = int(uid.rsplit("-", 1)[1])
                c.execute("INSERT INTO id_counters(project_id,type,next_no) VALUES(?,?,?)"
                          " ON CONFLICT(project_id,type) DO UPDATE SET next_no=MAX(next_no, excluded.next_no)",
                          (project_id, type_code, no + 1))
            ts = now()
            approved_by = actor if status == "承認済" else None
            approved_at = ts if status == "承認済" else None
            cur = c.execute(
                "INSERT INTO items(project_id,uid,type,title,description,status,progress,priority,owner,minutes,"
                "tags,attrs,approved_by,approved_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (project_id, uid, type_code, vals["title"], vals["description"], status, vals["progress"],
                 vals["priority"], vals["owner"], vals["minutes"], vals["tags"],
                 json.dumps(vals["attrs"], ensure_ascii=False), approved_by, approved_at, ts, ts))
            item = self.get_item(cur.lastrowid)
            snap = self.snapshot_of(item)
            self._log(project_id, "item", item["id"], uid, "create", actor, None, snap, diff_items(None, snap))
        return item

    def update_item(self, item_id: int, data: dict, actor: str = "",
                    expected_version: int | None = None, comment: str = "") -> dict:
        with self.tx() as c:
            before = self.get_item(item_id)
            if before["deleted"]:
                raise ValidationError("削除済みの項目は編集できません。先に復元してください。")
            if expected_version is not None and int(expected_version) != before["version"]:
                raise Conflict(f"項目「{before['uid']}」は他の操作で更新されています(版 {before['version']})。"
                               "画面を再読み込みしてから再度編集してください。")
            if "type" in data and data["type"] != before["type"]:
                raise ValidationError("種別は変更できません(IDが種別を含むため)。新規作成してください。")
            if "status" in data and data["status"] != before["status"]:
                raise ValidationError("承認状態は承認操作で変更してください。")
            vals = self._validate_item(before["type"], data, partial=True)
            merged = {**before, **vals}
            d = diff_items(self.snapshot_of(before), self.snapshot_of(merged))
            if not d:
                return before
            changed = {x["field"].split(".")[0] for x in d}
            reapproval = before["status"] == "承認済" and bool(changed & CONTENT_FIELDS)
            if reapproval:
                vals["status"] = "下書き"
            sets = {**vals}
            if "attrs" in sets:
                sets["attrs"] = json.dumps(sets["attrs"], ensure_ascii=False)
            cols = ", ".join(f"{k}=?" for k in sets)
            c.execute(f"UPDATE items SET {cols}, version=version+1, updated_at=? WHERE id=?",
                      (*sets.values(), now(), item_id))
            after = self.get_item(item_id)
            snap_b, snap_a = self.snapshot_of(before), self.snapshot_of(after)
            note = comment
            if reapproval:
                note = (comment + " / " if comment else "") + "承認済み項目の内容変更のため承認状態を「下書き」に戻しました(再承認が必要)。"
            self._log(after["project_id"], "item", item_id, after["uid"], "update", actor,
                      snap_b, snap_a, diff_items(snap_b, snap_a), note)
        return after

    def _set_deleted(self, item_id: int, deleted: bool, actor: str, comment: str = "") -> dict:
        with self.tx() as c:
            before = self.get_item(item_id)
            if before["deleted"] == deleted:
                return before
            c.execute("UPDATE items SET deleted=?, version=version+1, updated_at=? WHERE id=?",
                      (int(deleted), now(), item_id))
            after = self.get_item(item_id)
            sb, sa = self.snapshot_of(before), self.snapshot_of(after)
            self._log(after["project_id"], "item", item_id, after["uid"],
                      "delete" if deleted else "restore", actor, sb, sa,
                      [{"field": "deleted", "label": "削除", "before": before["deleted"], "after": deleted}],
                      comment)
        return after

    def delete_item(self, item_id: int, actor: str = "", comment: str = "") -> dict:
        """論理削除(関連は保持し、復元で戻せる)。"""
        return self._set_deleted(item_id, True, actor, comment)

    def restore_item(self, item_id: int, actor: str = "") -> dict:
        return self._set_deleted(item_id, False, actor)

    def approval(self, item_id: int, action: str, actor: str = "", comment: str = "") -> dict:
        if action not in C.APPROVAL_ACTIONS:
            raise ValidationError("承認操作が不正です。")
        allowed, to_status, need_comment = C.APPROVAL_ACTIONS[action]
        comment = _clean_str(comment, "コメント", 1000)
        if need_comment and not comment:
            raise ValidationError(f"「{C.APPROVAL_ACTION_LABELS[action]}」にはコメント(理由)が必要です。")
        if action == "approve" and not (actor or "").strip():
            raise ValidationError("承認者名を設定してください(画面右上の利用者名)。")
        with self.tx() as c:
            before = self.get_item(item_id)
            if before["deleted"]:
                raise ValidationError("削除済みの項目は承認操作できません。")
            if before["status"] not in allowed:
                raise ValidationError(
                    f"現在の状態「{before['status']}」から「{C.APPROVAL_ACTION_LABELS[action]}」はできません。")
            ts = now()
            if to_status == "承認済":
                c.execute("UPDATE items SET status=?, approved_by=?, approved_at=?, version=version+1, updated_at=?"
                          " WHERE id=?", (to_status, actor, ts, ts, item_id))
            else:
                c.execute("UPDATE items SET status=?, version=version+1, updated_at=? WHERE id=?",
                          (to_status, ts, item_id))
            after = self.get_item(item_id)
            sb, sa = self.snapshot_of(before), self.snapshot_of(after)
            self._log(after["project_id"], "item", item_id, after["uid"], action, actor, sb, sa,
                      diff_items(sb, sa), comment)
        return after

    def revert_item(self, item_id: int, history_id: int, actor: str = "") -> dict:
        """履歴の任意時点(その操作の直後の状態)へ内容を戻す。戻す操作自体も履歴に残る。"""
        rows = self._q("SELECT * FROM history WHERE id=? AND entity='item' AND entity_id=?", (history_id, item_id))
        if not rows or rows[0]["after"] is None:
            raise NotFound("指定した履歴が見つかりません。")
        target = json.loads(rows[0]["after"])
        data = {k: target.get(k) for k in ["title", "description", "progress", "priority", "owner",
                                           "minutes", "tags", "attrs"]}
        item = self.get_item(item_id)
        if item["deleted"]:
            self.restore_item(item_id, actor)
        return self.update_item(item_id, data, actor, comment=f"履歴#{history_id}の内容へ戻しました。")

    # ------------------------------------------------------------------ 関連
    def list_links(self, project_id: int, include_deleted_items: bool = False) -> list[dict]:
        sql = ("SELECT l.*, s.uid AS source_uid, t.uid AS target_uid, s.type AS source_type, t.type AS target_type"
               " FROM links l JOIN items s ON s.id=l.source_id JOIN items t ON t.id=l.target_id"
               " WHERE l.project_id=?")
        if not include_deleted_items:
            sql += " AND s.deleted=0 AND t.deleted=0"
        return [dict(r) for r in self._q(sql + " ORDER BY l.id", (project_id,))]

    def get_link(self, link_id: int) -> dict:
        rows = self._q("SELECT l.*, s.uid AS source_uid, t.uid AS target_uid, s.type AS source_type,"
                       " t.type AS target_type FROM links l JOIN items s ON s.id=l.source_id"
                       " JOIN items t ON t.id=l.target_id WHERE l.id=?", (link_id,))
        if not rows:
            raise NotFound("指定された関連が見つかりません。")
        return dict(rows[0])

    @staticmethod
    def _link_snap(link: dict) -> dict:
        return {"source_uid": link["source_uid"], "target_uid": link["target_uid"],
                "kind": link["kind"], "note": link.get("note", "")}

    def create_link(self, project_id: int, source_id: int, target_id: int, kind: str | None = None,
                    note: str = "", actor: str = "") -> dict:
        try:
            source_id, target_id = int(source_id), int(target_id)
        except (TypeError, ValueError):
            raise ValidationError("関連元・関連先の指定が不正です。") from None
        if source_id == target_id:
            raise ValidationError("同じ項目どうしは関連付けできません。")
        with self.tx() as c:
            s, t = self.get_item(source_id), self.get_item(target_id)
            if s["project_id"] != project_id or t["project_id"] != project_id:
                raise ValidationError("別の研修プロジェクトの項目とは関連付けできません。")
            if s["deleted"] or t["deleted"]:
                raise ValidationError("削除済みの項目とは関連付けできません。")
            # 上流→下流の向きに正規化する
            if C.TYPE_MAP[s["type"]]["rank"] > C.TYPE_MAP[t["type"]]["rank"]:
                s, t = t, s
            dup = c.execute("SELECT id FROM links WHERE (source_id=? AND target_id=?) OR (source_id=? AND target_id=?)",
                            (s["id"], t["id"], t["id"], s["id"])).fetchone()
            if dup:
                raise Conflict(f"{s['uid']} と {t['uid']} は既に関連付けられています。")
            kind = kind or C.default_link_kind(s["type"], t["type"])
            if kind not in C.LINK_KINDS:
                raise ValidationError("関連種別が不正です。")
            note = _clean_str(note, "備考", 500)
            cur = c.execute("INSERT INTO links(project_id,source_id,target_id,kind,note,created_at) VALUES(?,?,?,?,?,?)",
                            (project_id, s["id"], t["id"], kind, note, now()))
            link = self.get_link(cur.lastrowid)
            snap = self._link_snap(link)
            self._log(project_id, "link", link["id"], f"{link['source_uid']} → {link['target_uid']}", "create",
                      actor, None, snap, None)
        return link

    def update_link(self, link_id: int, data: dict, actor: str = "") -> dict:
        with self.tx() as c:
            before = self.get_link(link_id)
            kind = data.get("kind", before["kind"])
            if kind not in C.LINK_KINDS:
                raise ValidationError("関連種別が不正です。")
            note = _clean_str(data.get("note", before["note"]), "備考", 500)
            c.execute("UPDATE links SET kind=?, note=? WHERE id=?", (kind, note, link_id))
            after = self.get_link(link_id)
            sb, sa = self._link_snap(before), self._link_snap(after)
            d = diff_dicts(sb, sa, ["kind", "note"], FIELD_LABELS)
            if d:
                self._log(after["project_id"], "link", link_id, f"{after['source_uid']} → {after['target_uid']}",
                          "update", actor, sb, sa, d)
        return after

    def delete_link(self, link_id: int, actor: str = "") -> None:
        with self.tx() as c:
            link = self.get_link(link_id)
            c.execute("DELETE FROM links WHERE id=?", (link_id,))
            self._log(link["project_id"], "link", link_id, f"{link['source_uid']} → {link['target_uid']}",
                      "delete", actor, self._link_snap(link), None, None)

    # ------------------------------------------------------------------ 履歴
    @staticmethod
    def _history_row(r: sqlite3.Row) -> dict:
        d = dict(r)
        for k in ("before", "after", "diff"):
            d[k] = json.loads(d[k]) if d[k] else None
        return d

    def list_history(self, project_id: int, entity: str | None = None, entity_id: int | None = None,
                     limit: int = 200, offset: int = 0) -> list[dict]:
        sql = "SELECT * FROM history WHERE project_id=?"
        params: list = [project_id]
        if entity:
            sql += " AND entity=?"
            params.append(entity)
        if entity_id is not None:
            sql += " AND entity_id=?"
            params.append(entity_id)
        sql += " ORDER BY id DESC LIMIT ? OFFSET ?"
        params += [max(1, min(int(limit), 5000)), max(0, int(offset))]
        return [self._history_row(r) for r in self._q(sql, params)]

    def count_history(self, project_id: int) -> int:
        return self._q("SELECT COUNT(*) AS n FROM history WHERE project_id=?", (project_id,))[0]["n"]

    def item_link_history(self, item: dict) -> list[dict]:
        """項目に関わる関連の履歴(uid 文字列で照合)。"""
        rows = self._q("SELECT * FROM history WHERE project_id=? AND entity='link' AND"
                       " (uid LIKE ? OR uid LIKE ?) ORDER BY id DESC",
                       (item["project_id"], f"{item['uid']} → %", f"% → {item['uid']}"))
        return [self._history_row(r) for r in rows]

    # ---------------------------------------------------------- ベースライン
    def snapshot(self, project_id: int) -> dict:
        project = self.get_project(project_id)
        items = {i["uid"]: self.snapshot_of(i) for i in self.list_items(project_id)}
        links = [self._link_snap(l) for l in self.list_links(project_id)]
        return {"project": {k: project[k] for k in PROJECT_FIELDS}, "items": items, "links": links}

    def create_baseline(self, project_id: int, name: str, note: str = "", actor: str = "") -> dict:
        name = _clean_str(name, "ベースライン名", 100, required=True)
        note = _clean_str(note, "備考", 1000)
        snap = self.snapshot(project_id)
        with self.tx() as c:
            cur = c.execute("INSERT INTO baselines(project_id,name,note,created_by,created_at,snapshot)"
                            " VALUES(?,?,?,?,?,?)",
                            (project_id, name, note, actor, now(), json.dumps(snap, ensure_ascii=False)))
            self._log(project_id, "baseline", cur.lastrowid, name, "create", actor, None,
                      {"name": name, "items": len(snap["items"]), "links": len(snap["links"])}, None, note)
        return self.get_baseline(cur.lastrowid, with_snapshot=False)

    def list_baselines(self, project_id: int) -> list[dict]:
        rows = self._q("SELECT id, project_id, name, note, created_by, created_at FROM baselines"
                       " WHERE project_id=? ORDER BY id DESC", (project_id,))
        return [dict(r) for r in rows]

    def get_baseline(self, baseline_id: int, with_snapshot: bool = True) -> dict:
        rows = self._q("SELECT * FROM baselines WHERE id=?", (baseline_id,))
        if not rows:
            raise NotFound("指定されたベースラインが見つかりません。")
        d = dict(rows[0])
        if with_snapshot:
            d["snapshot"] = json.loads(d["snapshot"])
        else:
            d.pop("snapshot")
        return d

    @staticmethod
    def compare_snapshots(old: dict, new: dict) -> dict:
        oi, ni = old["items"], new["items"]
        added = [ni[u] for u in ni if u not in oi]
        removed = [oi[u] for u in oi if u not in ni]
        changed = []
        for u in ni:
            if u in oi:
                d = diff_items(oi[u], ni[u])
                d = [x for x in d if x["field"] != "version"]
                if d:
                    changed.append({"uid": u, "type": ni[u]["type"], "title": ni[u]["title"], "diff": d})
        key = lambda l: (l["source_uid"], l["target_uid"])  # noqa: E731
        ol = {key(l): l for l in old["links"]}
        nl = {key(l): l for l in new["links"]}
        links_added = [nl[k] for k in nl if k not in ol]
        links_removed = [ol[k] for k in ol if k not in nl]
        links_changed = [{"old": ol[k], "new": nl[k]} for k in nl if k in ol and
                         (ol[k]["kind"] != nl[k]["kind"] or ol[k].get("note") != nl[k].get("note"))]
        project_diff = diff_dicts(old.get("project"), new.get("project"), PROJECT_FIELDS, PROJECT_FIELD_LABELS)
        return {
            "items_added": added, "items_removed": removed, "items_changed": changed,
            "links_added": links_added, "links_removed": links_removed, "links_changed": links_changed,
            "project_changed": project_diff,
            "summary": {"items_added": len(added), "items_removed": len(removed), "items_changed": len(changed),
                        "links_added": len(links_added), "links_removed": len(links_removed),
                        "links_changed": len(links_changed)},
        }

    def diff_baseline(self, baseline_id: int, other_id: int | None = None) -> dict:
        base = self.get_baseline(baseline_id)
        if other_id:
            other = self.get_baseline(other_id)
            if other["project_id"] != base["project_id"]:
                raise ValidationError("同じ研修プロジェクトのベースラインどうしを比較してください。")
            new, new_label = other["snapshot"], f"ベースライン「{other['name']}」"
        else:
            new, new_label = self.snapshot(base["project_id"]), "現在"
        result = self.compare_snapshots(base["snapshot"], new)
        result["from"] = f"ベースライン「{base['name']}」({base['created_at']})"
        result["to"] = new_label
        return result

    # ---------------------------------------------------- エクスポート/インポート
    def export_project(self, project_id: int) -> dict:
        project = self.get_project(project_id)
        items = self.list_items(project_id, include_deleted=True)
        links = [self._link_snap(l) for l in self.list_links(project_id, include_deleted_items=True)]
        history = self._q("SELECT * FROM history WHERE project_id=? ORDER BY id", (project_id,))
        uid_by_id = {i["id"]: i["uid"] for i in items}
        hist = []
        for h in history:
            d = self._history_row(h)
            d["entity_uid"] = uid_by_id.get(d["entity_id"]) if d["entity"] == "item" else None
            d.pop("project_id", None)
            hist.append(d)
        baselines = [dict(r) for r in self._q("SELECT * FROM baselines WHERE project_id=? ORDER BY id", (project_id,))]
        for b in baselines:
            b["snapshot"] = json.loads(b["snapshot"])
            b.pop("project_id", None)
        return {
            "format": "ttm-project", "format_version": 1, "app_version": C.APP_VERSION,
            "exported_at": now(),
            "project": {k: project[k] for k in [*PROJECT_FIELDS, "is_sample", "created_at", "updated_at"]},
            "items": [{k: i[k] for k in ["uid", "type", *ITEM_FIELDS, "version", "deleted", "approved_by",
                                          "approved_at", "created_at", "updated_at"]} for i in items],
            "links": links,
            "history": hist,
            "baselines": baselines,
        }

    def import_project(self, data: dict, actor: str = "", new_code: str | None = None,
                       force_sample: bool | None = None) -> dict:
        """エクスポート形式から研修プロジェクトを新規登録する(既存データは変更しない)。"""
        if not isinstance(data, dict) or data.get("format") != "ttm-project":
            raise ValidationError("研修プロジェクトのエクスポートファイル(format: ttm-project)ではありません。")
        if int(data.get("format_version", 0)) > 1:
            raise ValidationError("このアプリより新しい形式のファイルです。")
        p = dict(data.get("project") or {})
        old_code = str(p.get("code", ""))
        code = (new_code or old_code).upper()
        p["code"] = code
        is_sample = bool(p.get("is_sample")) if force_sample is None else force_sample

        def remap(uid: str) -> str:
            if old_code and uid.startswith(old_code + "-"):
                return code + uid[len(old_code):]
            return uid

        with self.tx() as c:
            proj = self.create_project(p, actor, is_sample=is_sample)
            pid = proj["id"]
            # 作成時に自動記録された履歴は、取り込んだ履歴と重複するため置き換える
            c.execute("DELETE FROM history WHERE project_id=?", (pid,))
            id_map: dict[str, int] = {}
            for it in data.get("items") or []:
                uid = remap(str(it.get("uid", "")))
                item = self.create_item(pid, it, actor, uid=uid)
                id_map[uid] = item["id"]
                fix = {"progress": it.get("progress") or "未着手", "version": int(it.get("version") or 1),
                       "deleted": int(bool(it.get("deleted"))),
                       "approved_by": it.get("approved_by"), "approved_at": it.get("approved_at"),
                       "created_at": it.get("created_at") or item["created_at"],
                       "updated_at": it.get("updated_at") or item["updated_at"]}
                c.execute("UPDATE items SET version=?, deleted=?, approved_by=?, approved_at=?, created_at=?,"
                          " updated_at=? WHERE id=?",
                          (fix["version"], fix["deleted"], fix["approved_by"], fix["approved_at"],
                           fix["created_at"], fix["updated_at"], item["id"]))
            for ln in data.get("links") or []:
                s, t = remap(ln.get("source_uid", "")), remap(ln.get("target_uid", ""))
                if s not in id_map or t not in id_map:
                    raise ValidationError(f"関連 {s} → {t} の項目が見つかりません。")
                kind = ln.get("kind") or None
                if kind not in C.LINK_KINDS:
                    kind = None
                # 取込時は削除済み項目の関連も保持する
                si, ti = self.get_item(id_map[s]), self.get_item(id_map[t])
                if C.TYPE_MAP[si["type"]]["rank"] > C.TYPE_MAP[ti["type"]]["rank"]:
                    si, ti = ti, si
                c.execute("INSERT OR IGNORE INTO links(project_id,source_id,target_id,kind,note,created_at)"
                          " VALUES(?,?,?,?,?,?)",
                          (pid, si["id"], ti["id"], kind or C.default_link_kind(si["type"], ti["type"]),
                           _clean_str(ln.get("note", ""), "備考", 500), now()))
            c.execute("DELETE FROM history WHERE project_id=?", (pid,))
            hist = data.get("history") or []
            if hist:
                for h in hist:
                    ent_uid = h.get("entity_uid")
                    entity_id = id_map.get(remap(ent_uid)) if ent_uid else (pid if h.get("entity") == "project" else None)
                    c.execute("INSERT INTO history(project_id, entity, entity_id, uid, action, actor, comment,"
                              " before, after, diff, at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                              (pid, h.get("entity", "item"), entity_id, remap(h.get("uid") or ""),
                               h.get("action", ""), h.get("actor") or "", h.get("comment") or "",
                               json.dumps(h.get("before"), ensure_ascii=False) if h.get("before") is not None else None,
                               json.dumps(h.get("after"), ensure_ascii=False) if h.get("after") is not None else None,
                               json.dumps(h.get("diff"), ensure_ascii=False) if h.get("diff") is not None else None,
                               h.get("at") or now()))
            self._log(pid, "project", pid, code, "import", actor, None,
                      {"source_code": old_code, "items": len(id_map), "links": len(data.get("links") or [])},
                      None, "エクスポートファイルから取り込みました。")
            for b in data.get("baselines") or []:
                snap = b.get("snapshot") or {"items": {}, "links": []}
                if code != old_code:
                    snap = {
                        "project": {**(snap.get("project") or {}), "code": code},
                        "items": {remap(u): {**v, "uid": remap(u)} for u, v in (snap.get("items") or {}).items()},
                        "links": [{**l, "source_uid": remap(l["source_uid"]), "target_uid": remap(l["target_uid"])}
                                  for l in snap.get("links") or []],
                    }
                c.execute("INSERT INTO baselines(project_id,name,note,created_by,created_at,snapshot)"
                          " VALUES(?,?,?,?,?,?)",
                          (pid, b.get("name") or "取込ベースライン", b.get("note") or "", b.get("created_by") or "",
                           b.get("created_at") or now(), json.dumps(snap, ensure_ascii=False)))
        return self.get_project(pid)
