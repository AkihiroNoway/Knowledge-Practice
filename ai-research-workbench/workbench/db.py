"""SQLite を用いた永続化層。

- 標準ライブラリ sqlite3 のみを使用する。
- エンティティ定義(schema.py)からテーブルを生成し、汎用 CRUD と入力検証を提供する。
- 削除は論理削除(deleted_at)とし、ゴミ箱から復元できる。物理削除は提供しない。
"""
import datetime as _dt
import re
import sqlite3
import threading
import urllib.parse

from .schema import ENTITIES, ENTITY_ORDER, field_map

SCHEMA_VERSION = 1


class ValidationError(Exception):
    def __init__(self, errors):
        super().__init__("入力内容に誤りがあります")
        self.errors = errors  # {field: message}


class NotFound(Exception):
    pass


def now_iso():
    return _dt.datetime.now().replace(microsecond=0).isoformat()


_DATE_RE = re.compile(r"^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$")
_CTRL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


def validate_date(value):
    """YYYY / YYYY-MM / YYYY-MM-DD を許可する(発行日は年のみの資料が多いため)。"""
    m = _DATE_RE.match(value)
    if not m:
        return "日付は YYYY、YYYY-MM、YYYY-MM-DD のいずれかの形式で入力してください"
    y, mo, d = m.group(1), m.group(2), m.group(3)
    year = int(y)
    if year < 1000 or year > 2999:
        return "年が範囲外です(1000〜2999)"
    try:
        if d:
            _dt.date(year, int(mo), int(d))
        elif mo and not 1 <= int(mo) <= 12:
            return "月が範囲外です"
    except ValueError:
        return "存在しない日付です"
    return None


def validate_url(value):
    if any(c.isspace() for c in value):
        return "URLに空白を含めることはできません"
    parsed = urllib.parse.urlparse(value)
    if parsed.scheme not in ("http", "https"):
        return "URLは http:// または https:// で始めてください"
    if not parsed.netloc:
        return "URLのホスト名がありません"
    return None


class Database:
    def __init__(self, path):
        self.path = str(path)
        self.lock = threading.RLock()
        self.conn = sqlite3.connect(self.path, check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA journal_mode=WAL")
        self.conn.execute("PRAGMA foreign_keys=OFF")  # 参照整合はアプリ側で検証(論理削除と両立させるため)
        self.migrate()

    # ------------------------------------------------------------ スキーマ
    def migrate(self):
        with self.lock, self.conn:
            self.conn.execute("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)")
            self.conn.execute(
                """CREATE TABLE IF NOT EXISTS files (
                    id TEXT PRIMARY KEY, project_id INTEGER, original_name TEXT, size INTEGER,
                    sha256 TEXT, content_type TEXT, created_at TEXT)"""
            )
            for name in ENTITY_ORDER:
                ent = ENTITIES[name]
                cols = ["id INTEGER PRIMARY KEY AUTOINCREMENT"]
                if ent["project_scoped"]:
                    cols.append("project_id INTEGER NOT NULL")
                for f in ent["fields"]:
                    sqltype = "INTEGER" if f["type"] in ("int", "bool", "ref") else "TEXT"
                    cols.append(f"{f['name']} {sqltype}")
                cols += ["created_at TEXT", "updated_at TEXT", "deleted_at TEXT"]
                self.conn.execute(f"CREATE TABLE IF NOT EXISTS {name} ({', '.join(cols)})")
                # 既存DBに後から追加された列を補う(前方互換の簡易マイグレーション)
                existing = {r[1] for r in self.conn.execute(f"PRAGMA table_info({name})")}
                for f in ent["fields"]:
                    if f["name"] not in existing:
                        sqltype = "INTEGER" if f["type"] in ("int", "bool", "ref") else "TEXT"
                        self.conn.execute(f"ALTER TABLE {name} ADD COLUMN {f['name']} {sqltype}")
                if ent["project_scoped"]:
                    self.conn.execute(f"CREATE INDEX IF NOT EXISTS idx_{name}_project ON {name}(project_id)")
            self.conn.execute(
                "INSERT OR IGNORE INTO meta(key, value) VALUES('schema_version', ?)", (str(SCHEMA_VERSION),)
            )

    def close(self):
        with self.lock:
            self.conn.close()

    # ------------------------------------------------------------ 検証
    def _clean(self, entity, data, partial=False, project_id=None, current_id=None):
        fmap = field_map(entity)
        errors = {}
        out = {}
        for name, value in data.items():
            if name not in fmap:
                continue  # 未知のキーは無視(id, created_at 等の上書き防止)
            f = fmap[name]
            if isinstance(value, str):
                value = _CTRL_RE.sub("", value).strip()
                if value == "":
                    value = None
            if value is None:
                out[name] = None
                continue
            t = f["type"]
            try:
                if t in ("text", "longtext", "url", "date"):
                    if not isinstance(value, str):
                        value = str(value)
                    if f["max_len"] and len(value) > f["max_len"]:
                        errors[name] = f"{f['max_len']}文字以内で入力してください(現在{len(value)}文字)"
                        continue
                    if t == "date":
                        msg = validate_date(value)
                        if msg:
                            errors[name] = msg
                            continue
                    if t == "url":
                        msg = validate_url(value)
                        if msg:
                            errors[name] = msg
                            continue
                elif t == "enum":
                    if value not in f["choices"]:
                        errors[name] = "選択肢にない値です: " + str(value)
                        continue
                elif t == "bool":
                    if isinstance(value, str):
                        value = value.lower() in ("1", "true", "on", "yes")
                    value = 1 if value else 0
                elif t in ("int", "ref"):
                    if isinstance(value, bool):
                        raise ValueError
                    value = int(value)
                    if f["min"] is not None and value < f["min"]:
                        errors[name] = f"{f['min']}以上で入力してください"
                        continue
                    if f["max"] is not None and value > f["max"]:
                        errors[name] = f"{f['max']}以下で入力してください"
                        continue
                    if t == "ref":
                        if not self._exists(f["ref"], value, project_id):
                            errors[name] = "参照先が存在しないか、別のテーマに属しています"
                            continue
                        if f["ref"] == entity and current_id is not None and value == current_id:
                            errors[name] = "自分自身は参照できません"
                            continue
            except (TypeError, ValueError):
                errors[name] = "数値で入力してください"
                continue
            out[name] = value
        if not partial:
            for f in ENTITIES[entity]["fields"]:
                if f["name"] not in out or out[f["name"]] is None:
                    if f["default"] is not None and f["name"] not in errors:
                        out[f["name"]] = f["default"]  # 既定値がある項目は未入力でも既定値で補う
                    elif f["required"] and f["name"] not in errors:
                        errors[f["name"]] = f"{f['label']}は必須です"
        else:
            for name, value in out.items():
                if value is None and fmap[name]["required"]:
                    errors[name] = f"{fmap[name]['label']}は必須です"
        if errors:
            raise ValidationError(errors)
        return out

    def _exists(self, entity, row_id, project_id):
        sql = f"SELECT id FROM {entity} WHERE id=? AND deleted_at IS NULL"
        args = [row_id]
        if ENTITIES[entity]["project_scoped"] and project_id is not None:
            sql += " AND project_id=?"
            args.append(project_id)
        return self.conn.execute(sql, args).fetchone() is not None

    def _validate_link(self, project_id, values, current_id=None):
        ttype = values.get("target_type")
        tid = values.get("target_id")
        table = {"claim": "claims", "hypothesis": "hypotheses"}.get(ttype)
        if table and tid and not self._exists(table, tid, project_id):
            raise ValidationError({"target_id": "対応付け先が存在しません"})
        dup = self.conn.execute(
            "SELECT id FROM links WHERE project_id=? AND evidence_id=? AND target_type=? AND target_id=?"
            " AND deleted_at IS NULL AND id<>?",
            (project_id, values.get("evidence_id"), ttype, tid, current_id or -1),
        ).fetchone()
        if dup:
            raise ValidationError({"evidence_id": "同じエビデンスと対象の対応付けが既にあります"})

    def _validate_challenge(self, project_id, values):
        ttype = values.get("target_type")
        tid = values.get("target_id")
        table = {"claim": "claims", "hypothesis": "hypotheses"}.get(ttype)
        if table and tid and not self._exists(table, tid, project_id):
            raise ValidationError({"target_id": "対象が存在しません"})

    # ------------------------------------------------------------ CRUD
    def _check_entity(self, entity):
        if entity not in ENTITIES:
            raise NotFound(f"未知のエンティティ: {entity}")

    def list(self, entity, project_id=None, include_deleted=False, only_deleted=False):
        self._check_entity(entity)
        sql = f"SELECT * FROM {entity} WHERE 1=1"
        args = []
        if ENTITIES[entity]["project_scoped"] and project_id is not None:
            sql += " AND project_id=?"
            args.append(project_id)
        if only_deleted:
            sql += " AND deleted_at IS NOT NULL"
        elif not include_deleted:
            sql += " AND deleted_at IS NULL"
        order = "position, id" if entity == "report_sections" else "id"
        sql += f" ORDER BY {order}"
        with self.lock:
            return [dict(r) for r in self.conn.execute(sql, args)]

    def get(self, entity, row_id, include_deleted=False):
        self._check_entity(entity)
        with self.lock:
            row = self.conn.execute(f"SELECT * FROM {entity} WHERE id=?", (row_id,)).fetchone()
        if row is None or (row["deleted_at"] and not include_deleted):
            raise NotFound(f"{ENTITIES[entity]['label']} id={row_id} は見つかりません")
        return dict(row)

    def create(self, entity, data, project_id=None):
        self._check_entity(entity)
        scoped = ENTITIES[entity]["project_scoped"]
        with self.lock:
            if scoped:
                if project_id is None or not self._exists("projects", project_id, None):
                    raise ValidationError({"project_id": "調査テーマが存在しません"})
            values = self._clean(entity, data, partial=False, project_id=project_id)
            if entity == "links":
                self._validate_link(project_id, values)
            if entity == "challenges":
                self._validate_challenge(project_id, values)
            if entity == "ai_responses" and not self._exists("ai_comparisons", values["comparison_id"], project_id):
                raise ValidationError({"comparison_id": "比較が存在しません"})
            ts = now_iso()
            values.update({"created_at": ts, "updated_at": ts})
            if scoped:
                values["project_id"] = project_id
            cols = ", ".join(values.keys())
            ph = ", ".join("?" for _ in values)
            with self.conn:
                cur = self.conn.execute(f"INSERT INTO {entity} ({cols}) VALUES ({ph})", list(values.values()))
                if scoped:
                    self._touch_project(project_id, ts)
            return self.get(entity, cur.lastrowid)

    def update(self, entity, row_id, data):
        self._check_entity(entity)
        with self.lock:
            current = self.get(entity, row_id)
            project_id = current.get("project_id")
            values = self._clean(entity, data, partial=True, project_id=project_id, current_id=row_id)
            if entity == "links":
                merged = {**current, **values}
                self._validate_link(project_id, merged, current_id=row_id)
            if entity == "challenges":
                self._validate_challenge(project_id, {**current, **values})
            if not values:
                return current
            ts = now_iso()
            values["updated_at"] = ts
            assigns = ", ".join(f"{k}=?" for k in values)
            with self.conn:
                self.conn.execute(f"UPDATE {entity} SET {assigns} WHERE id=?", list(values.values()) + [row_id])
                if project_id:
                    self._touch_project(project_id, ts)
            return self.get(entity, row_id)

    def soft_delete(self, entity, row_id):
        self._check_entity(entity)
        with self.lock:
            current = self.get(entity, row_id)
            ts = now_iso()
            with self.conn:
                self.conn.execute(f"UPDATE {entity} SET deleted_at=? WHERE id=?", (ts, row_id))
                if current.get("project_id"):
                    self._touch_project(current["project_id"], ts)
            return {"id": row_id, "deleted_at": ts}

    def restore(self, entity, row_id):
        self._check_entity(entity)
        with self.lock:
            current = self.get(entity, row_id, include_deleted=True)
            if current.get("project_id") and not self._exists("projects", current["project_id"], None):
                raise ValidationError({"project_id": "所属する調査テーマが削除されています。先にテーマを復元してください"})
            with self.conn:
                self.conn.execute(f"UPDATE {entity} SET deleted_at=NULL, updated_at=? WHERE id=?", (now_iso(), row_id))
            return self.get(entity, row_id)

    def trash(self, project_id=None):
        items = []
        for name in ENTITY_ORDER:
            for row in self.list(name, project_id=project_id if ENTITIES[name]["project_scoped"] else None,
                                 only_deleted=True):
                if name == "projects" and project_id is not None and row["id"] != project_id:
                    continue
                title_field = ENTITIES[name]["title_field"]
                items.append({
                    "entity": name, "entity_label": ENTITIES[name]["label"], "id": row["id"],
                    "project_id": row.get("project_id"), "title": str(row.get(title_field) or "")[:120],
                    "deleted_at": row["deleted_at"],
                })
        items.sort(key=lambda x: x["deleted_at"] or "", reverse=True)
        return items

    def _touch_project(self, project_id, ts):
        self.conn.execute("UPDATE projects SET updated_at=? WHERE id=?", (ts, project_id))

    # ------------------------------------------------------------ 集約
    def project_bundle(self, project_id, include_deleted=False):
        """テーマ配下の全データを1つの辞書で返す。"""
        bundle = {"project": self.get("projects", project_id, include_deleted=include_deleted)}
        for name in ENTITY_ORDER[1:]:
            bundle[name] = self.list(name, project_id=project_id, include_deleted=include_deleted)
        return bundle

    def project_counts(self, project_id):
        counts = {}
        with self.lock:
            for name in ENTITY_ORDER[1:]:
                counts[name] = self.conn.execute(
                    f"SELECT COUNT(*) FROM {name} WHERE project_id=? AND deleted_at IS NULL", (project_id,)
                ).fetchone()[0]
        return counts

    # ------------------------------------------------------------ 添付ファイル
    def add_file(self, file_id, project_id, original_name, size, sha256, content_type):
        with self.lock, self.conn:
            self.conn.execute(
                "INSERT INTO files(id, project_id, original_name, size, sha256, content_type, created_at)"
                " VALUES(?,?,?,?,?,?,?)",
                (file_id, project_id, original_name, size, sha256, content_type, now_iso()),
            )

    def get_file(self, file_id):
        with self.lock:
            row = self.conn.execute("SELECT * FROM files WHERE id=?", (file_id,)).fetchone()
        if not row:
            raise NotFound("ファイルが見つかりません")
        return dict(row)

    def list_files(self, project_id=None):
        sql = "SELECT * FROM files"
        args = []
        if project_id is not None:
            sql += " WHERE project_id=?"
            args.append(project_id)
        with self.lock:
            return [dict(r) for r in self.conn.execute(sql, args)]

    # ------------------------------------------------------------ 設定
    def get_meta(self, key, default=None):
        with self.lock:
            row = self.conn.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
        return row[0] if row else default

    def set_meta(self, key, value):
        with self.lock, self.conn:
            self.conn.execute("INSERT OR REPLACE INTO meta(key, value) VALUES(?, ?)", (key, value))
