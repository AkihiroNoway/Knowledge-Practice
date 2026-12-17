"""データ保存層(SQLite)。

設計方針:
- 版(versions)は不変。更新APIを持たず、変更は必ず新しい版として追加する。
- 取り込んだ原本は版1(is_original=1)として保持し、以後も削除・上書きしない。
- 新しい版を作るときは変更理由(必須)と差分要約を記録する。
- ファイル内容は SHA-256 をキーとする blobs テーブルに重複なく格納する。
- 編集中の内容は drafts(下書き)に保持し、確定するまで版を作らない。
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import sqlite3
import threading
from datetime import datetime, timezone

from . import diffing
from .platforms import ENTRY_BY_KIND
from .zipsafe import normalize_member_path

SCHEMA_VERSION = 1
NAME_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
CATEGORIES = {
    "normal": "正常系",
    "boundary": "境界条件",
    "error": "異常系",
    "conflict": "指示の競合",
    "missing_info": "不足情報",
    "unintended": "意図しない動作",
}
VERDICTS = {"pass": "合格", "fail": "不合格", "partial": "一部合格", "blocked": "実行不可", "not_run": "未実行"}
MAX_FILE_BYTES = 10 * 1024 * 1024

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS blobs (sha TEXT PRIMARY KEY, size INTEGER NOT NULL, content BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS packages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  kind TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  is_sample INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  package_id INTEGER NOT NULL REFERENCES packages(id),
  number INTEGER NOT NULL,
  parent_id INTEGER,
  manifest TEXT NOT NULL,
  manifest_sha TEXT NOT NULL,
  is_original INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL,
  reason TEXT NOT NULL,
  change_summary TEXT NOT NULL DEFAULT '',
  change_detail TEXT NOT NULL DEFAULT '{}',
  import_report TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(package_id, number)
);
CREATE TABLE IF NOT EXISTS drafts (
  package_id INTEGER PRIMARY KEY REFERENCES packages(id),
  base_version_id INTEGER NOT NULL,
  manifest TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS scenarios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  package_id INTEGER NOT NULL REFERENCES packages(id),
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'medium',
  input TEXT NOT NULL DEFAULT '',
  context TEXT NOT NULL DEFAULT '',
  expected TEXT NOT NULL DEFAULT '[]',
  forbidden TEXT NOT NULL DEFAULT '[]',
  notes TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  package_id INTEGER NOT NULL REFERENCES packages(id),
  version_id INTEGER NOT NULL REFERENCES versions(id),
  platform TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  executor TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS results (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL REFERENCES runs(id),
  scenario_id INTEGER NOT NULL REFERENCES scenarios(id),
  verdict TEXT NOT NULL,
  response TEXT NOT NULL DEFAULT '',
  auto_check TEXT NOT NULL DEFAULT '{}',
  note TEXT NOT NULL DEFAULT '',
  UNIQUE(run_id, scenario_id)
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  action TEXT NOT NULL,
  package_id INTEGER,
  detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_versions_pkg ON versions(package_id);
CREATE INDEX IF NOT EXISTS idx_scen_pkg ON scenarios(package_id);
CREATE INDEX IF NOT EXISTS idx_runs_pkg ON runs(package_id);
"""


class StoreError(Exception):
    """利用者に表示できる業務エラー。"""

    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def now():
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def sha256(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def manifest_sha(manifest: dict) -> str:
    return sha256(json.dumps(manifest, sort_keys=True).encode())


def validate_name(name: str):
    if not name or len(name) > 64 or not NAME_RE.match(name):
        raise StoreError("パッケージ名は1〜64文字の小文字英数字とハイフン(先頭・末尾・連続不可)で指定してください。")


def validate_path(path: str) -> str:
    if not path or not path.strip():
        raise StoreError("ファイルパスが空です。")
    norm, err = normalize_member_path(path.strip())
    if err:
        raise StoreError(f"不正なファイルパスです: {err}")
    if norm.endswith("/"):
        raise StoreError("ファイルパスがフォルダを指しています。")
    return norm


class Store:
    def __init__(self, db_path: str):
        self.db_path = db_path
        os.makedirs(os.path.dirname(os.path.abspath(db_path)), exist_ok=True)
        self.lock = threading.RLock()
        self.conn = sqlite3.connect(db_path, check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys = ON")
        self.conn.execute("PRAGMA journal_mode = WAL")
        self.conn.executescript(SCHEMA)
        cur = self.conn.execute("SELECT value FROM meta WHERE key='schema_version'")
        row = cur.fetchone()
        if row is None:
            self.conn.execute("INSERT INTO meta(key,value) VALUES('schema_version',?)", (str(SCHEMA_VERSION),))
        elif int(row[0]) > SCHEMA_VERSION:
            raise StoreError("データの形式が新しすぎます。アプリを更新してください。")
        self.conn.commit()

    def close(self):
        with self.lock:
            self.conn.close()

    # ---------- 共通 ----------
    def _audit(self, action, package_id=None, detail=""):
        self.conn.execute("INSERT INTO audit_log(at,action,package_id,detail) VALUES(?,?,?,?)",
                          (now(), action, package_id, detail if isinstance(detail, str) else json.dumps(detail, ensure_ascii=False)))

    def _put_blob(self, content: bytes) -> str:
        if len(content) > MAX_FILE_BYTES:
            raise StoreError(f"ファイルサイズが上限({MAX_FILE_BYTES:,}バイト)を超えています。")
        h = sha256(content)
        self.conn.execute("INSERT OR IGNORE INTO blobs(sha,size,content) VALUES(?,?,?)", (h, len(content), content))
        return h

    def read_blob(self, sha: str) -> bytes:
        row = self.conn.execute("SELECT content FROM blobs WHERE sha=?", (sha,)).fetchone()
        if row is None:
            raise StoreError("ファイル内容が見つかりません(データ破損の可能性)。", 500)
        return bytes(row[0])

    def _manifest_from_files(self, files: dict) -> dict:
        m = {}
        for p, c in files.items():
            np_ = validate_path(p)
            if np_ in m:
                raise StoreError(f"パスが重複しています: {np_}")
            if isinstance(c, str):
                c = c.encode("utf-8")
            m[np_] = {"sha": self._put_blob(c), "size": len(c)}
        return m

    def files_of(self, manifest: dict) -> dict:
        return {p: self.read_blob(v["sha"]) for p, v in manifest.items()}

    def audit(self, limit=200, package_id=None):
        q = "SELECT * FROM audit_log"
        args = []
        if package_id:
            q += " WHERE package_id=?"
            args.append(package_id)
        q += " ORDER BY id DESC LIMIT ?"
        args.append(limit)
        return [dict(r) for r in self.conn.execute(q, args)]

    # ---------- パッケージ ----------
    def create_package(self, name, kind, files: dict, display_name="", description="", tags=None,
                       is_sample=False, source="import", reason="初回登録(原本)", import_report=None):
        validate_name(name)
        if kind not in ENTRY_BY_KIND:
            raise StoreError("種別が不正です。")
        if not files:
            raise StoreError("ファイルが1つもありません。")
        tags = [t.strip() for t in (tags or []) if t and t.strip()]
        with self.lock:
            if self.conn.execute("SELECT 1 FROM packages WHERE name=?", (name,)).fetchone():
                raise StoreError(f"パッケージ名「{name}」は既に使われています。", 409)
            try:
                manifest = self._manifest_from_files(files)
                t = now()
                cur = self.conn.execute(
                    "INSERT INTO packages(name,display_name,kind,description,tags,is_sample,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
                    (name, display_name or name, kind, description, json.dumps(tags, ensure_ascii=False), 1 if is_sample else 0, t, t))
                pid = cur.lastrowid
                self.conn.execute(
                    "INSERT INTO versions(package_id,number,parent_id,manifest,manifest_sha,is_original,source,reason,change_summary,change_detail,import_report,created_at)"
                    " VALUES(?,?,?,?,?,1,?,?,?,?,?,?)",
                    (pid, 1, None, json.dumps(manifest, sort_keys=True), manifest_sha(manifest), source, reason,
                     f"新規登録({len(manifest)}ファイル)", "{}", json.dumps(import_report, ensure_ascii=False) if import_report else None, t))
                self._audit("package.create", pid, {"name": name, "files": len(manifest), "sample": bool(is_sample)})
                self.conn.commit()
            except Exception:
                self.conn.rollback()
                raise
        return self.get_package(pid)

    def _pkg_row(self, pid):
        row = self.conn.execute("SELECT * FROM packages WHERE id=?", (pid,)).fetchone()
        if row is None:
            raise StoreError("パッケージが見つかりません。", 404)
        return row

    def _pkg_dict(self, row):
        d = dict(row)
        d["tags"] = json.loads(d["tags"])
        d["is_sample"] = bool(d["is_sample"])
        d["archived"] = bool(d["archived"])
        return d

    def get_package(self, pid):
        with self.lock:
            d = self._pkg_dict(self._pkg_row(pid))
            latest = self.latest_version(pid)
            d["latest_version"] = {k: latest[k] for k in ("id", "number", "created_at", "reason")}
            d["version_count"] = self.conn.execute("SELECT COUNT(*) FROM versions WHERE package_id=?", (pid,)).fetchone()[0]
            d["has_draft"] = self.conn.execute("SELECT 1 FROM drafts WHERE package_id=?", (pid,)).fetchone() is not None
            d["scenario_count"] = self.conn.execute("SELECT COUNT(*) FROM scenarios WHERE package_id=? AND active=1", (pid,)).fetchone()[0]
            d["entry_file"] = ENTRY_BY_KIND[d["kind"]]
            return d

    def list_packages(self, q="", kind="", tag="", sample="all", archived=False, sort="updated_desc"):
        order = {
            "updated_desc": "p.updated_at DESC", "updated_asc": "p.updated_at ASC",
            "name_asc": "p.name ASC", "name_desc": "p.name DESC",
            "created_desc": "p.created_at DESC",
        }.get(sort, "p.updated_at DESC")
        sql = ("SELECT p.*, (SELECT MAX(number) FROM versions v WHERE v.package_id=p.id) AS latest_number,"
               " (SELECT 1 FROM drafts d WHERE d.package_id=p.id) AS has_draft FROM packages p WHERE p.archived=?")
        args = [1 if archived else 0]
        if q:
            sql += " AND (p.name LIKE ? OR p.display_name LIKE ? OR p.description LIKE ? OR p.tags LIKE ?)"
            like = f"%{q}%"
            args += [like, like, like, like]
        if kind:
            sql += " AND p.kind=?"
            args.append(kind)
        if sample == "sample":
            sql += " AND p.is_sample=1"
        elif sample == "real":
            sql += " AND p.is_sample=0"
        sql += f" ORDER BY {order}"
        with self.lock:
            rows = [self._pkg_dict(r) | {"latest_number": r["latest_number"], "has_draft": bool(r["has_draft"])}
                    for r in self.conn.execute(sql, args)]
        if tag:
            rows = [r for r in rows if tag in r["tags"]]
        return rows

    def update_package_meta(self, pid, display_name=None, description=None, tags=None):
        with self.lock:
            self._pkg_row(pid)
            sets, args = [], []
            if display_name is not None:
                if not display_name.strip():
                    raise StoreError("表示名は空にできません。")
                sets.append("display_name=?")
                args.append(display_name.strip()[:200])
            if description is not None:
                sets.append("description=?")
                args.append(description[:4000])
            if tags is not None:
                sets.append("tags=?")
                args.append(json.dumps([t.strip() for t in tags if t.strip()], ensure_ascii=False))
            if not sets:
                return self.get_package(pid)
            sets.append("updated_at=?")
            args.append(now())
            self.conn.execute(f"UPDATE packages SET {','.join(sets)} WHERE id=?", args + [pid])
            self._audit("package.meta", pid, {"display_name": display_name, "tags": tags})
            self.conn.commit()
        return self.get_package(pid)

    def set_archived(self, pid, archived: bool):
        with self.lock:
            self._pkg_row(pid)
            self.conn.execute("UPDATE packages SET archived=?, updated_at=? WHERE id=?", (1 if archived else 0, now(), pid))
            self._audit("package.archive" if archived else "package.unarchive", pid)
            self.conn.commit()
        return self.get_package(pid)

    def delete_package(self, pid, confirm_name):
        """完全削除。呼び出し側で事前にバックアップを作成すること。"""
        with self.lock:
            row = self._pkg_row(pid)
            if confirm_name != row["name"]:
                raise StoreError("確認用のパッケージ名が一致しません。")
            c = self.conn
            try:
                c.execute("DELETE FROM results WHERE run_id IN (SELECT id FROM runs WHERE package_id=?)", (pid,))
                c.execute("DELETE FROM runs WHERE package_id=?", (pid,))
                c.execute("DELETE FROM scenarios WHERE package_id=?", (pid,))
                c.execute("DELETE FROM drafts WHERE package_id=?", (pid,))
                c.execute("DELETE FROM versions WHERE package_id=?", (pid,))
                c.execute("DELETE FROM packages WHERE id=?", (pid,))
                self._audit("package.delete", None, {"id": pid, "name": row["name"]})
                c.commit()
            except Exception:
                c.rollback()
                raise
            self.gc_blobs()

    def gc_blobs(self):
        with self.lock:
            used = set()
            for (m,) in self.conn.execute("SELECT manifest FROM versions UNION ALL SELECT manifest FROM drafts"):
                used.update(v["sha"] for v in json.loads(m).values())
            all_ = [r[0] for r in self.conn.execute("SELECT sha FROM blobs")]
            removed = 0
            for s in all_:
                if s not in used:
                    self.conn.execute("DELETE FROM blobs WHERE sha=?", (s,))
                    removed += 1
            self.conn.commit()
            return removed

    # ---------- 版 ----------
    def _ver_dict(self, row, with_manifest=True):
        d = dict(row)
        d["is_original"] = bool(d["is_original"])
        d["change_detail"] = json.loads(d["change_detail"] or "{}")
        d["import_report"] = json.loads(d["import_report"]) if d.get("import_report") else None
        if with_manifest:
            d["manifest"] = json.loads(d["manifest"])
        else:
            d.pop("manifest", None)
        return d

    def latest_version(self, pid):
        row = self.conn.execute("SELECT * FROM versions WHERE package_id=? ORDER BY number DESC LIMIT 1", (pid,)).fetchone()
        if row is None:
            raise StoreError("版が見つかりません。", 404)
        return self._ver_dict(row)

    def get_version(self, vid, pid=None):
        row = self.conn.execute("SELECT * FROM versions WHERE id=?", (vid,)).fetchone()
        if row is None or (pid is not None and row["package_id"] != pid):
            raise StoreError("版が見つかりません。", 404)
        return self._ver_dict(row)

    def list_versions(self, pid):
        with self.lock:
            self._pkg_row(pid)
            return [self._ver_dict(r, with_manifest=False) | {"file_count": len(json.loads(r["manifest"]))}
                    for r in self.conn.execute("SELECT * FROM versions WHERE package_id=? ORDER BY number DESC", (pid,))]

    def _add_version(self, pid, manifest, reason, source, import_report=None):
        reason = (reason or "").strip()
        if not reason:
            raise StoreError("変更理由を入力してください(版の記録に必須です)。")
        if len(reason) > 2000:
            raise StoreError("変更理由は2000文字以内で入力してください。")
        if not manifest:
            raise StoreError("ファイルが1つもない版は作成できません。")
        latest = self.latest_version(pid)
        if manifest_sha(manifest) == latest["manifest_sha"]:
            raise StoreError("最新の版から変更がありません。")
        mdiff = diffing.manifest_diff(latest["manifest"], manifest)
        added_l = removed_l = 0
        for p in mdiff["modified"]:
            a = self.read_blob(latest["manifest"][p]["sha"]).decode("utf-8", "replace")
            b = self.read_blob(manifest[p]["sha"]).decode("utf-8", "replace")
            td = diffing.text_diff(a, b)
            added_l += td["added_lines"]
            removed_l += td["removed_lines"]
        detail = {**{k: v for k, v in mdiff.items() if k != "unchanged"}, "added_lines": added_l, "removed_lines": removed_l}
        summary = diffing.summarize(mdiff, {"added": added_l, "removed": removed_l})
        t = now()
        cur = self.conn.execute(
            "INSERT INTO versions(package_id,number,parent_id,manifest,manifest_sha,is_original,source,reason,change_summary,change_detail,import_report,created_at)"
            " VALUES(?,?,?,?,?,0,?,?,?,?,?,?)",
            (pid, latest["number"] + 1, latest["id"], json.dumps(manifest, sort_keys=True), manifest_sha(manifest), source, reason,
             summary, json.dumps(detail, ensure_ascii=False), json.dumps(import_report, ensure_ascii=False) if import_report else None, t))
        self.conn.execute("UPDATE packages SET updated_at=? WHERE id=?", (t, pid))
        self._audit("version.create", pid, {"number": latest["number"] + 1, "source": source, "reason": reason, "summary": summary})
        return cur.lastrowid

    def add_version_from_files(self, pid, files: dict, reason, source="import", import_report=None):
        with self.lock:
            self._pkg_row(pid)
            if self.conn.execute("SELECT 1 FROM drafts WHERE package_id=?", (pid,)).fetchone():
                raise StoreError("未確定の下書きがあります。先に確定するか破棄してください。", 409)
            try:
                manifest = self._manifest_from_files(files)
                vid = self._add_version(pid, manifest, reason, source, import_report)
                self.conn.commit()
            except Exception:
                self.conn.rollback()
                raise
            return self.get_version(vid)

    def restore_version(self, pid, vid, reason=""):
        with self.lock:
            v = self.get_version(vid, pid)
            if self.conn.execute("SELECT 1 FROM drafts WHERE package_id=?", (pid,)).fetchone():
                raise StoreError("未確定の下書きがあります。先に確定するか破棄してください。", 409)
            r = (reason or "").strip() or f"版{v['number']}の内容へ復元"
            try:
                nid = self._add_version(pid, v["manifest"], r, "restore")
                self.conn.commit()
            except Exception:
                self.conn.rollback()
                raise
            return self.get_version(nid)

    def diff_versions(self, pid, old_vid, new_vid=None, include_text=True):
        """old と new(None の場合は下書き、下書きが無ければ最新)の差分。"""
        with self.lock:
            old = self.get_version(old_vid, pid)
            if new_vid == "draft":
                d = self.get_draft(pid)
                if not d:
                    raise StoreError("下書きがありません。", 404)
                new_m, new_label = d["manifest"], "下書き"
            else:
                nv = self.get_version(new_vid, pid) if new_vid else self.latest_version(pid)
                new_m, new_label = nv["manifest"], f"版{nv['number']}"
            md = diffing.manifest_diff(old["manifest"], new_m)
            files = []
            if include_text:
                for p in md["modified"] + md["added"] + md["removed"]:
                    a = self.read_blob(old["manifest"][p]["sha"]) if p in old["manifest"] else b""
                    b = self.read_blob(new_m[p]["sha"]) if p in new_m else b""
                    try:
                        td = diffing.text_diff(a.decode("utf-8"), b.decode("utf-8"), f"版{old['number']}/{p}", f"{new_label}/{p}")
                        files.append({"path": p, "binary": False, **td})
                    except UnicodeDecodeError:
                        files.append({"path": p, "binary": True, "unified": "", "added_lines": 0, "removed_lines": 0,
                                      "old_size": len(a), "new_size": len(b)})
            return {"old": {"id": old["id"], "number": old["number"]}, "new_label": new_label,
                    "manifest_diff": md, "files": sorted(files, key=lambda f: f["path"]),
                    "summary": diffing.summarize(md)}

    # ---------- 下書き ----------
    def get_draft(self, pid):
        row = self.conn.execute("SELECT * FROM drafts WHERE package_id=?", (pid,)).fetchone()
        if row is None:
            return None
        d = dict(row)
        d["manifest"] = json.loads(d["manifest"])
        return d

    def working_manifest(self, pid):
        """下書きがあれば下書き、無ければ最新版の manifest。"""
        d = self.get_draft(pid)
        if d:
            return d["manifest"], "draft", d
        v = self.latest_version(pid)
        return v["manifest"], "version", v

    def _ensure_draft(self, pid):
        d = self.get_draft(pid)
        if d:
            return d
        v = self.latest_version(pid)
        self.conn.execute("INSERT INTO drafts(package_id,base_version_id,manifest,updated_at) VALUES(?,?,?,?)",
                          (pid, v["id"], json.dumps(v["manifest"], sort_keys=True), now()))
        return self.get_draft(pid)

    def _save_draft(self, pid, manifest):
        self.conn.execute("UPDATE drafts SET manifest=?, updated_at=? WHERE package_id=?",
                          (json.dumps(manifest, sort_keys=True), now(), pid))
        self.conn.execute("UPDATE packages SET updated_at=? WHERE id=?", (now(), pid))

    def draft_put_file(self, pid, path, content: bytes, expected_sha=None):
        """下書きにファイルを書き込む。expected_sha で同時編集の上書きを防ぐ。"""
        path = validate_path(path)
        with self.lock:
            self._pkg_row(pid)
            try:
                d = self._ensure_draft(pid)
                m = d["manifest"]
                if expected_sha is not None:
                    cur = m.get(path, {}).get("sha", "")
                    if cur != expected_sha:
                        raise StoreError("別の操作でファイルが更新されています。再読み込みしてから編集してください。", 409)
                m[path] = {"sha": self._put_blob(content), "size": len(content)}
                self._save_draft(pid, m)
                self.conn.commit()
            except Exception:
                self.conn.rollback()
                raise
            return m[path]

    def draft_delete_file(self, pid, path):
        path = validate_path(path)
        with self.lock:
            d = self._ensure_draft(pid)
            m = d["manifest"]
            if path not in m:
                self.conn.rollback()
                raise StoreError("ファイルが見つかりません。", 404)
            if len(m) == 1:
                self.conn.rollback()
                raise StoreError("最後の1ファイルは削除できません。")
            del m[path]
            self._save_draft(pid, m)
            self.conn.commit()

    def draft_rename_file(self, pid, old, new):
        old, new = validate_path(old), validate_path(new)
        with self.lock:
            d = self._ensure_draft(pid)
            m = d["manifest"]
            if old not in m:
                self.conn.rollback()
                raise StoreError("変更元のファイルが見つかりません。", 404)
            if new in m:
                self.conn.rollback()
                raise StoreError("変更先のファイルが既に存在します。", 409)
            m[new] = m.pop(old)
            self._save_draft(pid, m)
            self.conn.commit()

    def discard_draft(self, pid):
        with self.lock:
            self.conn.execute("DELETE FROM drafts WHERE package_id=?", (pid,))
            self._audit("draft.discard", pid)
            self.conn.commit()

    def commit_draft(self, pid, reason):
        with self.lock:
            d = self.get_draft(pid)
            if not d:
                raise StoreError("確定する下書きがありません。", 404)
            latest = self.latest_version(pid)
            if d["base_version_id"] != latest["id"]:
                raise StoreError("下書きの作成後に新しい版が追加されています。差分を確認し、下書きを破棄して作り直してください。", 409)
            try:
                vid = self._add_version(pid, d["manifest"], reason, "edit")
                self.conn.execute("DELETE FROM drafts WHERE package_id=?", (pid,))
                self.conn.commit()
            except Exception:
                self.conn.rollback()
                raise
            return self.get_version(vid)

    # ---------- テストシナリオ ----------
    def _scen_dict(self, r):
        d = dict(r)
        d["expected"] = json.loads(d["expected"])
        d["forbidden"] = json.loads(d["forbidden"])
        d["active"] = bool(d["active"])
        d["category_label"] = CATEGORIES.get(d["category"], d["category"])
        return d

    def _validate_scenario(self, data):
        title = (data.get("title") or "").strip()
        if not title:
            raise StoreError("シナリオ名を入力してください。")
        if data.get("category") not in CATEGORIES:
            raise StoreError("分類が不正です。")
        if data.get("priority", "medium") not in ("high", "medium", "low"):
            raise StoreError("優先度が不正です。")
        exp = [s.strip() for s in data.get("expected", []) if str(s).strip()]
        forb = [s.strip() for s in data.get("forbidden", []) if str(s).strip()]
        if not exp and not forb:
            raise StoreError("期待する動作か禁止する動作を1つ以上入力してください(判定基準が必要です)。")
        return title[:300], exp, forb

    def list_scenarios(self, pid, include_inactive=False):
        q = "SELECT * FROM scenarios WHERE package_id=?" + ("" if include_inactive else " AND active=1") + " ORDER BY id"
        with self.lock:
            return [self._scen_dict(r) for r in self.conn.execute(q, (pid,))]

    def create_scenario(self, pid, data):
        title, exp, forb = self._validate_scenario(data)
        with self.lock:
            self._pkg_row(pid)
            t = now()
            cur = self.conn.execute(
                "INSERT INTO scenarios(package_id,title,category,priority,input,context,expected,forbidden,notes,created_at,updated_at)"
                " VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                (pid, title, data["category"], data.get("priority", "medium"), data.get("input", ""), data.get("context", ""),
                 json.dumps(exp, ensure_ascii=False), json.dumps(forb, ensure_ascii=False), data.get("notes", ""), t, t))
            self._audit("scenario.create", pid, {"id": cur.lastrowid, "title": title})
            self.conn.commit()
            return self._scen_dict(self.conn.execute("SELECT * FROM scenarios WHERE id=?", (cur.lastrowid,)).fetchone())

    def update_scenario(self, pid, sid, data):
        title, exp, forb = self._validate_scenario(data)
        with self.lock:
            row = self.conn.execute("SELECT * FROM scenarios WHERE id=? AND package_id=?", (sid, pid)).fetchone()
            if not row:
                raise StoreError("シナリオが見つかりません。", 404)
            self.conn.execute(
                "UPDATE scenarios SET title=?,category=?,priority=?,input=?,context=?,expected=?,forbidden=?,notes=?,updated_at=? WHERE id=?",
                (title, data["category"], data.get("priority", "medium"), data.get("input", ""), data.get("context", ""),
                 json.dumps(exp, ensure_ascii=False), json.dumps(forb, ensure_ascii=False), data.get("notes", ""), now(), sid))
            self._audit("scenario.update", pid, {"id": sid})
            self.conn.commit()
            return self._scen_dict(self.conn.execute("SELECT * FROM scenarios WHERE id=?", (sid,)).fetchone())

    def set_scenario_active(self, pid, sid, active):
        """シナリオは結果と紐づくため削除せず無効化する。"""
        with self.lock:
            n = self.conn.execute("UPDATE scenarios SET active=?, updated_at=? WHERE id=? AND package_id=?",
                                  (1 if active else 0, now(), sid, pid)).rowcount
            if not n:
                raise StoreError("シナリオが見つかりません。", 404)
            self._audit("scenario.active" if active else "scenario.inactive", pid, {"id": sid})
            self.conn.commit()

    def category_coverage(self, pid):
        cov = {k: 0 for k in CATEGORIES}
        for r in self.conn.execute("SELECT category, COUNT(*) FROM scenarios WHERE package_id=? AND active=1 GROUP BY category", (pid,)):
            cov[r[0]] = r[1]
        return {"counts": cov, "missing": [CATEGORIES[k] for k, v in cov.items() if v == 0]}

    # ---------- テスト実行・結果 ----------
    def create_run(self, pid, version_id, platform="", model="", executor="", note="", results=None):
        with self.lock:
            self.get_version(version_id, pid)
            scen_ids = {r[0] for r in self.conn.execute("SELECT id FROM scenarios WHERE package_id=?", (pid,))}
            results = results or []
            if not results:
                raise StoreError("結果が1件もありません。")
            try:
                cur = self.conn.execute(
                    "INSERT INTO runs(package_id,version_id,platform,model,executor,note,created_at) VALUES(?,?,?,?,?,?,?)",
                    (pid, version_id, platform[:100], model[:100], executor[:100], note[:4000], now()))
                rid = cur.lastrowid
                for r in results:
                    sid = int(r["scenario_id"])
                    if sid not in scen_ids:
                        raise StoreError(f"シナリオ {sid} はこのパッケージのものではありません。")
                    if r.get("verdict") not in VERDICTS:
                        raise StoreError("判定が不正です。")
                    self.conn.execute(
                        "INSERT INTO results(run_id,scenario_id,verdict,response,auto_check,note) VALUES(?,?,?,?,?,?)",
                        (rid, sid, r["verdict"], (r.get("response") or "")[:100000],
                         json.dumps(r.get("auto_check") or {}, ensure_ascii=False), (r.get("note") or "")[:4000]))
                self._audit("run.create", pid, {"run": rid, "version_id": version_id, "count": len(results)})
                self.conn.commit()
            except Exception:
                self.conn.rollback()
                raise
            return self.get_run(pid, rid)

    def get_run(self, pid, rid):
        row = self.conn.execute("SELECT r.*, v.number AS version_number FROM runs r JOIN versions v ON v.id=r.version_id"
                                " WHERE r.id=? AND r.package_id=?", (rid, pid)).fetchone()
        if not row:
            raise StoreError("テスト実行記録が見つかりません。", 404)
        d = dict(row)
        d["results"] = []
        for r in self.conn.execute("SELECT res.*, s.title, s.category FROM results res JOIN scenarios s ON s.id=res.scenario_id"
                                   " WHERE run_id=? ORDER BY s.id", (rid,)):
            x = dict(r)
            x["auto_check"] = json.loads(x["auto_check"])
            x["category_label"] = CATEGORIES.get(x["category"], x["category"])
            d["results"].append(x)
        d["counts"] = {k: sum(1 for x in d["results"] if x["verdict"] == k) for k in VERDICTS}
        return d

    def list_runs(self, pid):
        with self.lock:
            out = []
            for row in self.conn.execute("SELECT r.*, v.number AS version_number FROM runs r JOIN versions v ON v.id=r.version_id"
                                         " WHERE r.package_id=? ORDER BY r.id DESC", (pid,)):
                d = dict(row)
                d["counts"] = {k: 0 for k in VERDICTS}
                for v, c in self.conn.execute("SELECT verdict, COUNT(*) FROM results WHERE run_id=? GROUP BY verdict", (row["id"],)):
                    d["counts"][v] = c
                out.append(d)
            return out

    def latest_verdicts_by_version(self, pid, version_id, platform=None):
        """指定版で、シナリオごとの最新判定を返す。"""
        q = ("SELECT res.scenario_id, res.verdict, r.id AS run_id FROM results res JOIN runs r ON r.id=res.run_id"
             " WHERE r.package_id=? AND r.version_id=?")
        args = [pid, version_id]
        if platform:
            q += " AND r.platform=?"
            args.append(platform)
        q += " ORDER BY r.id ASC"
        out = {}
        for row in self.conn.execute(q, args):
            out[row["scenario_id"]] = {"verdict": row["verdict"], "run_id": row["run_id"]}
        return out

    def regression(self, pid, base_vid, target_vid, platform=None):
        """回帰検査: 基準版で合格していたシナリオが対象版で不合格になっていないか。"""
        with self.lock:
            b = self.get_version(base_vid, pid)
            t = self.get_version(target_vid, pid)
            bv = self.latest_verdicts_by_version(pid, base_vid, platform)
            tv = self.latest_verdicts_by_version(pid, target_vid, platform)
            rank = {"pass": 3, "partial": 2, "fail": 1, "blocked": 0, "not_run": None}
            rows = []
            for s in self.list_scenarios(pid):
                a = bv.get(s["id"], {}).get("verdict", "not_run")
                c = tv.get(s["id"], {}).get("verdict", "not_run")
                ra, rc = rank[a], rank[c]
                if c == "not_run":
                    status = "untested"
                elif a == "not_run":
                    status = "new"
                elif rc < ra:
                    status = "regressed"
                elif rc > ra:
                    status = "improved"
                else:
                    status = "same"
                rows.append({"scenario_id": s["id"], "title": s["title"], "category_label": s["category_label"],
                             "priority": s["priority"], "base": a, "target": c, "status": status})
            counts = {k: sum(1 for r in rows if r["status"] == k) for k in ("regressed", "improved", "same", "new", "untested")}
            return {"base": {"id": b["id"], "number": b["number"]}, "target": {"id": t["id"], "number": t["number"]},
                    "platform": platform or "", "rows": rows, "counts": counts,
                    "verdict": "回帰あり" if counts["regressed"] else ("未検証あり" if counts["untested"] else "回帰なし")}

    def stats(self):
        with self.lock:
            g = lambda q: self.conn.execute(q).fetchone()[0]  # noqa: E731
            return {
                "packages": g("SELECT COUNT(*) FROM packages WHERE archived=0"),
                "sample_packages": g("SELECT COUNT(*) FROM packages WHERE is_sample=1"),
                "archived": g("SELECT COUNT(*) FROM packages WHERE archived=1"),
                "versions": g("SELECT COUNT(*) FROM versions"),
                "scenarios": g("SELECT COUNT(*) FROM scenarios WHERE active=1"),
                "runs": g("SELECT COUNT(*) FROM runs"),
                "drafts": g("SELECT COUNT(*) FROM drafts"),
            }
