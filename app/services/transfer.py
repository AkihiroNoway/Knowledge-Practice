"""エクスポート/インポート/サンプルデータ管理。

エクスポート形式(JSON):
{
  "format": "noway-knowledge-cockpit-export", "format_version": 1,
  "app_version": "...", "exported_at": "...", "schema": {モジュール: 版数},
  "include_sample": false,
  "data": { "<resource>": [ {uid, created_at, updated_at, deleted_at, is_sample, 各項目, <ref>__uid}, ... ] }
}
参照(例: tasks.project_id)は環境ごとに変わる数値IDではなく uid(<項目名>__uid)で表現するため、
別環境・他アプリへの移行や連携に使える。
"""
from __future__ import annotations

import csv
import io
import json
import re

from .. import config
from ..db import schema_versions
from ..resource import Registry, ValidationError, now_iso

UID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_\-]{7,63}$")


def export_data(conn, registry: Registry, include_sample: bool = False, include_deleted: bool = True) -> dict:
    data = {}
    for res in registry.ordered():
        where = []
        if not include_sample:
            where.append("is_sample = 0")
        if not include_deleted:
            where.append("deleted_at IS NULL")
        sql = f"SELECT * FROM {res.table}" + (" WHERE " + " AND ".join(where) if where else "") + " ORDER BY id"
        records = []
        for row in conn.execute(sql).fetchall():
            d = dict(row)
            rec = {"uid": d["uid"], "is_sample": bool(d["is_sample"]), "created_at": d["created_at"],
                   "updated_at": d["updated_at"], "deleted_at": d["deleted_at"]}
            for f in res.fields:
                value = d.get(f.name)
                if f.type == "tags":
                    value = json.loads(value or "[]")
                elif f.type == "bool":
                    value = bool(value)
                elif f.type == "ref":
                    target = registry.get(f.ref)
                    ref_uid = None
                    if value is not None:
                        r = conn.execute(f"SELECT uid FROM {target.table} WHERE id = ?", (value,)).fetchone()
                        ref_uid = r["uid"] if r else None
                    rec[f"{f.name}__uid"] = ref_uid
                    continue
                rec[f.name] = value
            records.append(rec)
        data[res.name] = records
    return {
        "format": config.EXPORT_FORMAT, "format_version": config.EXPORT_FORMAT_VERSION,
        "app": config.APP_NAME, "app_version": config.APP_VERSION, "exported_at": now_iso(),
        "schema": schema_versions(conn), "include_sample": include_sample, "data": data,
    }


def import_data(conn, registry: Registry, payload: dict, force_sample: bool | None = None) -> dict:
    """uid をキーに統合(マージ)する。既存 uid は取込側の updated_at が新しい場合のみ更新する。
    呼び出し側でトランザクションと事前バックアップを行うこと。"""
    if not isinstance(payload, dict) or payload.get("format") != config.EXPORT_FORMAT:
        raise ValidationError({"file": "Knowledge Cockpit のエクスポートファイルではありません。"})
    if payload.get("format_version", 0) > config.EXPORT_FORMAT_VERSION:
        raise ValidationError({"file": "新しい版のアプリで作成されたファイルのため取り込めません。"})
    data = payload.get("data")
    if not isinstance(data, dict):
        raise ValidationError({"file": "data 項目がありません。"})
    unknown = [k for k in data if k not in registry.resources]
    if unknown:
        raise ValidationError({"file": f"未知のデータ種別が含まれています: {', '.join(unknown)}"})

    summary = {}
    for res in registry.ordered():
        records = data.get(res.name) or []
        if not isinstance(records, list):
            raise ValidationError({"file": f"{res.name} の形式が不正です。"})
        created = updated = skipped = 0
        for idx, rec in enumerate(records):
            where = f"{res.label} {idx + 1}件目"
            if not isinstance(rec, dict):
                raise ValidationError({"file": f"{where}: 形式が不正です。"})
            uid = rec.get("uid")
            if not isinstance(uid, str) or not UID_RE.match(uid):
                raise ValidationError({"file": f"{where}: uid が不正です。"})
            values = {}
            for f in res.fields:
                if f.readonly:
                    continue
                if f.type == "ref":
                    ref_uid = rec.get(f"{f.name}__uid")
                    if ref_uid:
                        target = registry.get(f.ref)
                        r = conn.execute(f"SELECT id FROM {target.table} WHERE uid = ?", (ref_uid,)).fetchone()
                        values[f.name] = r["id"] if r else None
                    else:
                        values[f.name] = None
                elif f.name in rec:
                    values[f.name] = rec[f.name]
            is_sample = bool(rec.get("is_sample")) if force_sample is None else force_sample
            existing = conn.execute(f"SELECT id, updated_at, deleted_at FROM {res.table} WHERE uid = ?", (uid,)).fetchone()
            try:
                if existing is None:
                    # 参照先がゴミ箱にある場合でも取り込めるよう、参照検証は uid 解決結果を信頼する
                    item = _insert_raw(conn, registry, res, values, uid, is_sample, rec)
                    created += 1
                elif (rec.get("updated_at") or "") > (existing["updated_at"] or ""):
                    cleaned = res.validate(conn, registry, values, {"id": existing["id"], **values})
                    _update_raw(conn, res, existing["id"], cleaned, rec)
                    updated += 1
                else:
                    skipped += 1
            except ValidationError as exc:
                first = next(iter(exc.fields.items()))
                raise ValidationError({"file": f"{where}(uid: {uid}): {first[1]}"})
        summary[res.name] = {"created": created, "updated": updated, "skipped": skipped}
    return summary


def _clean_values(conn, registry, res, values):
    # 参照の存在検証を除いた形式検証(参照は uid 解決済み)
    errors, cleaned = {}, {}
    for f in res.fields:
        if f.readonly or f.name not in values:
            continue
        v, err = f.clean(values[f.name])
        if err:
            errors[f.name] = err
        cleaned[f.name] = v
    if errors:
        raise ValidationError(errors)
    return cleaned


def _insert_raw(conn, registry, res, values, uid, is_sample, rec):
    cleaned = _clean_values(conn, registry, res, values)
    for f in res.fields:  # 必須項目の欠落チェック
        if f.required and cleaned.get(f.name) in (None, "", []):
            raise ValidationError({f.name: f"{f.label}は必須です。"})
    ts = now_iso()
    cols = ["uid", "is_sample", "created_at", "updated_at", "deleted_at"]
    vals = [uid, 1 if is_sample else 0, rec.get("created_at") or ts, rec.get("updated_at") or ts, rec.get("deleted_at")]
    for name, value in cleaned.items():
        cols.append(name)
        vals.append(res._to_db(res.by_name[name], value))
    if "completed_at" in res.by_name and rec.get("completed_at"):
        cols.append("completed_at")
        vals.append(rec["completed_at"])
    conn.execute(f"INSERT INTO {res.table} ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})", vals)


def _update_raw(conn, res, rid, cleaned, rec):
    sets, vals = [], []
    for name, value in cleaned.items():
        sets.append(f"{name} = ?")
        vals.append(res._to_db(res.by_name[name], value))
    sets += ["updated_at = ?", "deleted_at = ?"]
    vals += [rec.get("updated_at") or now_iso(), rec.get("deleted_at")]
    if "completed_at" in res.by_name:
        sets.append("completed_at = ?")
        vals.append(rec.get("completed_at"))
    conn.execute(f"UPDATE {res.table} SET {', '.join(sets)} WHERE id = ?", vals + [rid])


def remove_samples(conn, registry: Registry) -> dict:
    """is_sample = 1 のデータのみを削除する。実データ(is_sample = 0)には触れない。
    実データからサンプルへの参照は外す(実データは残す)。"""
    result = {}
    for res in reversed(registry.ordered()):
        for f in res.ref_fields:
            target = registry.get(f.ref)
            conn.execute(
                f"UPDATE {res.table} SET {f.name} = NULL WHERE is_sample = 0 AND {f.name} IN "
                f"(SELECT id FROM {target.table} WHERE is_sample = 1)")
    for res in reversed(registry.ordered()):
        cur = conn.execute(f"DELETE FROM {res.table} WHERE is_sample = 1")
        result[res.name] = cur.rowcount
    return result


def to_csv(conn, registry: Registry, resource: str, include_sample: bool = True) -> str:
    res = registry.get(resource)
    items, offset = [], 0
    while True:
        page = res.list(conn, registry, {"limit": "1000", "offset": str(offset),
                                         "sample": "all" if include_sample else "real", "sort": "id", "order": "asc"})
        items.extend(page["items"])
        offset += len(page["items"])
        if not page["items"] or offset >= page["total"]:
            break
    buf = io.StringIO()
    columns = ["id", "uid"] + [f.name for f in res.fields] + ["is_sample", "created_at", "updated_at"]
    header = ["ID", "UID"] + [f.label for f in res.fields] + ["サンプル", "作成日時", "更新日時"]
    writer = csv.writer(buf)
    writer.writerow(header)
    for item in items:
        row = []
        for c in columns:
            v = item.get(c)
            f = res.by_name.get(c)
            if f is not None and f.type == "ref":
                v = item.get(f"{c}__title") or ""
            elif isinstance(v, list):
                v = ", ".join(v)
            elif isinstance(v, bool):
                v = "はい" if v else ""
            row.append("" if v is None else v)
        writer.writerow(row)
    return "\ufeff" + buf.getvalue()  # Excel で文字化けしないよう BOM 付き UTF-8
