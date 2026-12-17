"""汎用リソース定義と CRUD 処理。

各モジュールは Resource(フィールド定義 + テーブル)を宣言するだけで、
一覧(検索・絞り込み・並べ替え・ページング)、取得、作成、更新、
論理削除、復元、完全削除、入力検証が利用できる。
"""
from __future__ import annotations

import json
import re
import sqlite3
import uuid
from dataclasses import dataclass, field
from datetime import date, datetime
from typing import Any, Callable

# ---------------------------------------------------------------- 例外


class ValidationError(Exception):
    def __init__(self, fields: dict[str, str], message: str = "入力内容に誤りがあります。"):
        super().__init__(message)
        self.fields = fields
        self.message = message


class NotFound(Exception):
    pass


class Conflict(Exception):
    pass


# ---------------------------------------------------------------- 定数

TITLE_MAX = 200
TEXT_MAX = 500
LONGTEXT_MAX = 100_000
TAG_MAX_LEN = 30
TAG_MAX_COUNT = 20
TAG_FORBIDDEN = re.compile(r'[,"\\\n\r\t]')
COMMON_COLUMNS = ("id", "uid", "is_sample", "created_at", "updated_at", "deleted_at")


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def today_iso() -> str:
    return date.today().isoformat()


# ---------------------------------------------------------------- フィールド


@dataclass
class Field:
    name: str
    label: str
    type: str = "text"  # text | longtext | int | date | enum | tags | ref | bool | url
    required: bool = False
    max_len: int | None = None
    min: int | None = None
    max: int | None = None
    options: list[str] | None = None
    ref: str | None = None
    default: Any = None
    search: bool = False
    filter: bool = False
    sort: bool = False
    list: bool = False
    readonly: bool = False
    help: str = ""

    def meta(self) -> dict[str, Any]:
        d = {
            "name": self.name, "label": self.label, "type": self.type,
            "required": self.required, "filter": self.filter, "sort": self.sort,
            "list": self.list, "readonly": self.readonly,
        }
        for key in ("max_len", "min", "max", "options", "ref", "default", "help"):
            value = getattr(self, key)
            if callable(value):
                value = value()
            if value not in (None, ""):
                d[key] = value
        if self.type in ("text", "url") and self.max_len is None:
            d["max_len"] = TEXT_MAX
        if self.type == "longtext" and self.max_len is None:
            d["max_len"] = LONGTEXT_MAX
        return d

    # 値の正規化と検証。エラー時は文字列を返す。
    def clean(self, value: Any) -> tuple[Any, str | None]:
        if isinstance(value, str) and self.type not in ("longtext",):
            value = value.strip()
        empty = value is None or value == "" or (self.type == "tags" and value == [])
        if empty:
            if self.required:
                return None, f"{self.label}は必須です。"
            return ([] if self.type == "tags" else (0 if self.type == "bool" else None)), None

        t = self.type
        if t in ("text", "longtext", "url"):
            if not isinstance(value, str):
                return None, f"{self.label}は文字列で入力してください。"
            limit = self.max_len or (LONGTEXT_MAX if t == "longtext" else TEXT_MAX)
            if len(value) > limit:
                return None, f"{self.label}は{limit}文字以内で入力してください(現在{len(value)}文字)。"
            if t == "url" and not re.match(r"^(https?://|file:|/|[A-Za-z]:\\|\\\\|~)", value):
                return None, f"{self.label}は http(s):// で始まるURL、またはファイルパスを入力してください。"
            if t == "text" and ("\n" in value or "\r" in value):
                value = " ".join(value.split())
            return value, None
        if t in ("int", "ref"):
            if isinstance(value, bool):
                return None, f"{self.label}は整数で入力してください。"
            try:
                if isinstance(value, float) and not value.is_integer():
                    raise ValueError
                ivalue = int(value)
            except (TypeError, ValueError):
                return None, f"{self.label}は整数で入力してください。"
            if self.min is not None and ivalue < self.min:
                return None, f"{self.label}は{self.min}以上で入力してください。"
            if self.max is not None and ivalue > self.max:
                return None, f"{self.label}は{self.max}以下で入力してください。"
            return ivalue, None
        if t == "bool":
            if value in (True, 1, "1", "true", "on"):
                return 1, None
            if value in (False, 0, "0", "false", "off"):
                return 0, None
            return None, f"{self.label}の値が不正です。"
        if t == "date":
            if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
                return None, f"{self.label}は YYYY-MM-DD 形式で入力してください。"
            try:
                d = date.fromisoformat(value)
            except ValueError:
                return None, f"{self.label}に存在しない日付が指定されています。"
            if not (1900 <= d.year <= 2200):
                return None, f"{self.label}は1900年〜2200年の範囲で入力してください。"
            return value, None
        if t == "enum":
            if value not in (self.options or []):
                return None, f"{self.label}は次のいずれかを選択してください: {'、'.join(self.options or [])}"
            return value, None
        if t == "tags":
            if isinstance(value, str):
                items = re.split(r"[,、，]", value)
            elif isinstance(value, list):
                items = value
            else:
                return None, f"{self.label}の形式が不正です。"
            tags: list[str] = []
            for item in items:
                if not isinstance(item, str):
                    return None, f"{self.label}の形式が不正です。"
                tag = item.strip().lstrip("#")
                if not tag:
                    continue
                if len(tag) > TAG_MAX_LEN:
                    return None, f"タグは1つあたり{TAG_MAX_LEN}文字以内にしてください。"
                if TAG_FORBIDDEN.search(tag):
                    return None, "タグに使用できない文字(カンマ、引用符、改行等)が含まれています。"
                if tag not in tags:
                    tags.append(tag)
            if len(tags) > TAG_MAX_COUNT:
                return None, f"タグは{TAG_MAX_COUNT}個以内にしてください。"
            return tags, None
        return None, f"{self.label}の型定義が不正です。"


# ---------------------------------------------------------------- リソース


@dataclass
class Resource:
    name: str
    table: str
    label: str
    module: str
    fields: list[Field]
    title_field: str = "title"
    default_sort: str = "updated_at"
    default_order: str = "desc"
    extra_select: dict[str, str] = field(default_factory=dict)  # 計算列名 -> SQL(エイリアス t)
    extra_labels: dict[str, str] = field(default_factory=dict)
    validate_hook: Callable[[sqlite3.Connection, dict, int | None], dict[str, str]] | None = None
    before_save: Callable[[dict, dict | None], None] | None = None
    custom_filters: dict[str, Callable[[str], tuple[str, list]]] = field(default_factory=dict)
    description: str = ""

    def __post_init__(self):
        self.by_name = {f.name: f for f in self.fields}

    # ---- メタ情報(フロントエンドと外部連携向け)
    def meta(self) -> dict[str, Any]:
        return {
            "name": self.name, "label": self.label, "module": self.module,
            "title_field": self.title_field, "default_sort": self.default_sort,
            "default_order": self.default_order, "description": self.description,
            "fields": [f.meta() for f in self.fields],
            "computed": [{"name": k, "label": self.extra_labels.get(k, k)} for k in self.extra_select],
            "custom_filters": list(self.custom_filters),
        }

    @property
    def ref_fields(self) -> list[Field]:
        return [f for f in self.fields if f.type == "ref"]

    # ---- SQL 組み立て
    def _select_sql(self, registry: "Registry") -> str:
        cols = ["t.*"]
        for f in self.ref_fields:
            target = registry.get(f.ref)
            cols.append(
                f"(SELECT r.{target.title_field} FROM {target.table} r WHERE r.id = t.{f.name}) AS {f.name}__title"
            )
            cols.append(f"(SELECT r.uid FROM {target.table} r WHERE r.id = t.{f.name}) AS {f.name}__uid")
            cols.append(
                f"(SELECT r.deleted_at IS NOT NULL FROM {target.table} r WHERE r.id = t.{f.name}) AS {f.name}__deleted"
            )
        for alias, sql in self.extra_select.items():
            cols.append(f"({sql}) AS {alias}")
        return f"SELECT {', '.join(cols)} FROM {self.table} t"

    def row_to_dict(self, row: sqlite3.Row) -> dict[str, Any]:
        d = dict(row)
        for f in self.fields:
            if f.type == "tags":
                try:
                    d[f.name] = json.loads(d.get(f.name) or "[]")
                except (TypeError, ValueError):
                    d[f.name] = []
            elif f.type == "bool":
                d[f.name] = bool(d.get(f.name))
        d["is_sample"] = bool(d.get("is_sample"))
        for f in self.ref_fields:
            if f"{f.name}__deleted" in d:
                d[f"{f.name}__deleted"] = bool(d[f"{f.name}__deleted"])
        d["_resource"] = self.name
        return d

    # ---- 一覧
    def list(self, conn: sqlite3.Connection, registry: "Registry", params: dict[str, str]) -> dict[str, Any]:
        where: list[str] = []
        args: list[Any] = []

        trash = params.get("trash") in ("1", "true")
        where.append("t.deleted_at IS NOT NULL" if trash else "t.deleted_at IS NULL")

        sample = params.get("sample", "all")
        if sample == "real":
            where.append("t.is_sample = 0")
        elif sample == "sample":
            where.append("t.is_sample = 1")

        q = (params.get("q") or "").strip()
        if q:
            search_fields = [f.name for f in self.fields if f.search] or [self.title_field]
            for term in q.split()[:8]:
                like = "%" + term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
                where.append("(" + " OR ".join(f"t.{n} LIKE ? ESCAPE '\\'" for n in search_fields) + ")")
                args.extend([like] * len(search_fields))

        for f in self.fields:
            if f.name not in params or params[f.name] in ("", None):
                continue
            value = params[f.name]
            if f.type == "enum":
                values = [v for v in value.split("|") if v]
                bad = [v for v in values if v not in (f.options or [])]
                if bad:
                    raise ValidationError({f.name: f"絞り込み値が不正です: {bad[0]}"})
                where.append(f"t.{f.name} IN ({','.join('?' * len(values))})")
                args.extend(values)
            elif f.type == "ref":
                if value == "none":
                    where.append(f"t.{f.name} IS NULL")
                else:
                    try:
                        where.append(f"t.{f.name} = ?")
                        args.append(int(value))
                    except ValueError:
                        raise ValidationError({f.name: "参照IDが不正です。"})
            elif f.type == "tags":
                where.append(f"t.{f.name} LIKE ?")
                args.append('%"' + value.replace('"', "") + '"%')
            elif f.type == "bool":
                where.append(f"t.{f.name} = ?")
                args.append(1 if value in ("1", "true") else 0)
            elif f.type == "date":
                pass  # 日付は *_from / *_to で指定
        for f in self.fields:
            if f.type == "date":
                for suffix, op in (("_from", ">="), ("_to", "<=")):
                    key = f.name + suffix
                    if params.get(key):
                        cleaned, err = f.clean(params[key])
                        if err:
                            raise ValidationError({key: err})
                        where.append(f"t.{f.name} {op} ?")
                        args.append(cleaned)
        for key, builder in self.custom_filters.items():
            if params.get(key):
                sql, extra = builder(params[key])
                where.append(sql)
                args.extend(extra)

        sort = params.get("sort") or self.default_sort
        sortable = {f.name for f in self.fields if f.sort} | {"created_at", "updated_at", "id", self.title_field}
        sortable |= set(self.extra_select)
        if sort not in sortable:
            raise ValidationError({"sort": f"並べ替え項目が不正です: {sort}"})
        order = (params.get("order") or self.default_order).lower()
        if order not in ("asc", "desc"):
            raise ValidationError({"order": "並べ替え順序は asc または desc を指定してください。"})
        sort_expr = sort if sort in self.extra_select else f"t.{sort}"
        field_def = self.by_name.get(sort)
        if field_def is not None and field_def.type == "enum" and field_def.options:
            # 列挙型は定義順で並べる(例: 優先度 高→中→低)
            cases = " ".join(f"WHEN ? THEN {i}" for i, _ in enumerate(field_def.options))
            sort_expr = f"CASE t.{sort} {cases} ELSE 999 END"
            order_args: list[Any] = list(field_def.options)
        else:
            order_args = []
        nulls = "NULLS LAST" if order == "asc" else "NULLS LAST"

        try:
            limit = min(max(int(params.get("limit", 200)), 1), 1000)
            offset = max(int(params.get("offset", 0)), 0)
        except ValueError:
            raise ValidationError({"limit": "limit / offset は整数で指定してください。"})

        where_sql = " WHERE " + " AND ".join(where) if where else ""
        total = conn.execute(f"SELECT COUNT(*) FROM {self.table} t{where_sql}", args).fetchone()[0]
        sql = (
            f"{self._select_sql(registry)}{where_sql} ORDER BY {sort_expr} {order} {nulls}, t.id DESC "
            f"LIMIT ? OFFSET ?"
        )
        rows = conn.execute(sql, args + order_args + [limit, offset]).fetchall()
        return {"items": [self.row_to_dict(r) for r in rows], "total": total, "limit": limit, "offset": offset}

    # ---- 取得
    def get(self, conn: sqlite3.Connection, registry: "Registry", rid: int, include_deleted: bool = True) -> dict:
        row = conn.execute(f"{self._select_sql(registry)} WHERE t.id = ?", (rid,)).fetchone()
        if row is None or (not include_deleted and row["deleted_at"]):
            raise NotFound(f"{self.label}(ID: {rid})が見つかりません。")
        return self.row_to_dict(row)

    # ---- 検証
    def validate(self, conn: sqlite3.Connection, registry: "Registry", data: dict, existing: dict | None) -> dict:
        if not isinstance(data, dict):
            raise ValidationError({"_": "JSONオブジェクトを送信してください。"})
        errors: dict[str, str] = {}
        cleaned: dict[str, Any] = {}
        unknown = [k for k in data if k not in self.by_name and not k.startswith("_")
                   and k not in COMMON_COLUMNS and "__" not in k and k not in self.extra_select]
        if unknown:
            errors["_"] = f"未定義の項目があります: {', '.join(sorted(unknown))}"
        for f in self.fields:
            if f.readonly:
                continue
            if f.name in data:
                raw = data[f.name]
            elif existing is not None:
                continue  # 部分更新: 未指定の項目は変更しない
            else:
                raw = f.default() if callable(f.default) else f.default
            value, err = f.clean(raw)
            if err:
                errors[f.name] = err
                continue
            if f.type == "ref" and value is not None:
                target = registry.get(f.ref)
                ok = conn.execute(
                    f"SELECT 1 FROM {target.table} WHERE id = ? AND deleted_at IS NULL", (value,)
                ).fetchone()
                if not ok and not (existing and existing.get(f.name) == value):
                    errors[f.name] = f"{f.label}に指定された{target.label}が存在しません。"
            cleaned[f.name] = value
        if not errors and self.validate_hook:
            merged = dict(existing or {})
            merged.update(cleaned)
            errors.update(self.validate_hook(conn, merged, existing["id"] if existing else None) or {})
        if errors:
            raise ValidationError(errors)
        return cleaned

    @staticmethod
    def _to_db(f: Field, value: Any) -> Any:
        if f.type == "tags":
            return json.dumps(value or [], ensure_ascii=False)
        return value

    # ---- 作成
    def create(self, conn, registry, data: dict, is_sample: bool = False, uid: str | None = None,
               timestamps: tuple[str, str] | None = None) -> dict:
        cleaned = self.validate(conn, registry, data, None)
        if self.before_save:
            self.before_save(cleaned, None)
        ts = now_iso()
        created_at, updated_at = timestamps or (ts, ts)
        cols = ["uid", "is_sample", "created_at", "updated_at"]
        vals: list[Any] = [uid or str(uuid.uuid4()), 1 if is_sample else 0, created_at, updated_at]
        for name, value in cleaned.items():
            cols.append(name)
            vals.append(self._to_db(self.by_name[name], value))
        cur = conn.execute(
            f"INSERT INTO {self.table} ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})", vals
        )
        return self.get(conn, registry, cur.lastrowid)

    # ---- 更新
    def update(self, conn, registry, rid: int, data: dict, expected_updated_at: str | None = None) -> dict:
        existing = self.get(conn, registry, rid)
        if existing["deleted_at"]:
            raise Conflict("ゴミ箱内のデータは編集できません。先に復元してください。")
        if expected_updated_at and expected_updated_at != existing["updated_at"]:
            raise Conflict("他の画面で更新されています。再読み込みしてから編集してください。")
        cleaned = self.validate(conn, registry, data, existing)
        if self.before_save:
            self.before_save(cleaned, existing)
        if not cleaned:
            return existing
        sets = [f"{name} = ?" for name in cleaned]
        vals = [self._to_db(self.by_name[name], value) for name, value in cleaned.items()]
        sets.append("updated_at = ?")
        vals.append(now_iso())
        conn.execute(f"UPDATE {self.table} SET {', '.join(sets)} WHERE id = ?", vals + [rid])
        return self.get(conn, registry, rid)

    # ---- 削除(論理削除)/復元/完全削除
    def delete(self, conn, registry, rid: int) -> dict:
        existing = self.get(conn, registry, rid)
        if existing["deleted_at"]:
            return existing
        conn.execute(f"UPDATE {self.table} SET deleted_at = ? WHERE id = ?", (now_iso(), rid))
        return self.get(conn, registry, rid)

    def restore(self, conn, registry, rid: int) -> dict:
        self.get(conn, registry, rid)
        conn.execute(f"UPDATE {self.table} SET deleted_at = NULL, updated_at = ? WHERE id = ?", (now_iso(), rid))
        return self.get(conn, registry, rid)

    def purge(self, conn, registry, rid: int) -> None:
        existing = self.get(conn, registry, rid)
        if not existing["deleted_at"]:
            raise Conflict("完全削除できるのはゴミ箱内のデータのみです。")
        # 必須参照で参照されている場合は完全削除しない(記録の孤立を防ぐ)
        for res in registry.resources.values():
            for f in res.ref_fields:
                if f.ref == self.name and f.required:
                    n = conn.execute(f"SELECT COUNT(*) FROM {res.table} WHERE {f.name} = ?", (rid,)).fetchone()[0]
                    if n:
                        raise Conflict(f"この{self.label}を参照する{res.label}が{n}件あるため完全削除できません。")
        # 任意参照は参照を外す(参照元のデータ自体は残す)
        for res in registry.resources.values():
            for f in res.ref_fields:
                if f.ref == self.name:
                    conn.execute(f"UPDATE {res.table} SET {f.name} = NULL WHERE {f.name} = ?", (rid,))
        conn.execute(f"DELETE FROM {self.table} WHERE id = ?", (rid,))


class Registry:
    """リソースの登録簿。モジュール追加時はここへ登録するだけで API が公開される。"""

    def __init__(self):
        self.resources: dict[str, Resource] = {}
        self.modules: list[dict[str, Any]] = []

    def register_module(self, module: dict[str, Any], resources: list[Resource]):
        self.modules.append(module)
        for r in resources:
            if r.name in self.resources:
                raise ValueError(f"duplicate resource {r.name}")
            self.resources[r.name] = r

    def get(self, name: str) -> Resource:
        try:
            return self.resources[name]
        except KeyError:
            raise NotFound(f"リソース '{name}' は存在しません。")

    def ordered(self) -> list[Resource]:
        """参照の依存関係順(参照先が先)に並べる。インポート時に使用。"""
        result: list[Resource] = []
        seen: set[str] = set()

        def visit(r: Resource):
            if r.name in seen:
                return
            seen.add(r.name)
            for f in r.ref_fields:
                if f.ref != r.name:
                    visit(self.get(f.ref))
            result.append(r)

        for r in self.resources.values():
            visit(r)
        return result
