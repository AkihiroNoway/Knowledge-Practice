"""バックアップ・復元・エクスポート・インポート。

安全方針
- バックアップは SQLite のオンラインバックアップ API で一貫したスナップショットを作る。
- 復元の直前に必ず現状の安全バックアップを作る(復元の取り消しが可能)。
- バックアップファイルは自動削除しない。
- インポートは常に「新しいテーマとして追加」し、既存データを上書きしない。
"""
import base64
import datetime as _dt
import hashlib
import json
import os
import re
import sqlite3

from .db import ValidationError
from .schema import ENTITY_ORDER, ENTITIES
from .checks import parse_id_list

EXPORT_FORMAT = "ai-research-workbench"
EXPORT_VERSION = 1
_BACKUP_NAME_RE = re.compile(r"^workbench_\d{8}_\d{6}(?:_\d+)?(?:_[a-z0-9\-]+)?\.db$")


def _stamp():
    return _dt.datetime.now().strftime("%Y%m%d_%H%M%S")


def create_backup(db, backup_dir, reason="manual"):
    os.makedirs(backup_dir, exist_ok=True)
    reason = re.sub(r"[^a-z0-9\-]", "", reason.lower())[:30] or "manual"
    base = f"workbench_{_stamp()}"
    name = f"{base}_{reason}.db"
    n = 1
    while os.path.exists(os.path.join(backup_dir, name)):
        name = f"{base}_{n}_{reason}.db"
        n += 1
    path = os.path.join(backup_dir, name)
    dest = sqlite3.connect(path)
    try:
        with db.lock:
            db.conn.backup(dest)
    finally:
        dest.close()
    return backup_info(path)


def backup_info(path):
    st = os.stat(path)
    return {"name": os.path.basename(path), "size": st.st_size,
            "created_at": _dt.datetime.fromtimestamp(st.st_mtime).replace(microsecond=0).isoformat()}


def list_backups(backup_dir):
    if not os.path.isdir(backup_dir):
        return []
    items = [backup_info(os.path.join(backup_dir, n)) for n in os.listdir(backup_dir) if _BACKUP_NAME_RE.match(n)]
    items.sort(key=lambda x: x["name"], reverse=True)
    return items


def _verify_backup(path):
    try:
        conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
        try:
            if conn.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                return "整合性検査に失敗しました"
            tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        finally:
            conn.close()
    except sqlite3.DatabaseError as e:
        return f"SQLiteファイルとして読めません: {e}"
    missing = {"projects", "meta"} - tables
    if missing:
        return "必要なテーブルがありません: " + ", ".join(sorted(missing))
    return None


def restore_backup(db, backup_dir, name):
    if not _BACKUP_NAME_RE.match(name or ""):
        raise ValidationError({"name": "バックアップ名が不正です"})
    path = os.path.join(backup_dir, name)
    if not os.path.isfile(path):
        raise ValidationError({"name": "バックアップが見つかりません"})
    err = _verify_backup(path)
    if err:
        raise ValidationError({"name": err})
    safety = create_backup(db, backup_dir, "before-restore")
    src = sqlite3.connect(path)
    try:
        with db.lock:
            src.backup(db.conn)
    finally:
        src.close()
    db.migrate()  # 古い版のバックアップでも現行スキーマの列を補う
    return {"restored": name, "safety_backup": safety["name"]}


# ---------------------------------------------------------------- JSON エクスポート
def export_data(db, files_dir, project_ids=None, include_samples=True, include_deleted=False, include_files=False):
    projects = db.list("projects", include_deleted=include_deleted)
    if project_ids is not None:
        projects = [p for p in projects if p["id"] in set(project_ids)]
    if not include_samples:
        projects = [p for p in projects if not p.get("is_sample")]
    out = {"format": EXPORT_FORMAT, "version": EXPORT_VERSION,
           "exported_at": _dt.datetime.now().replace(microsecond=0).isoformat(), "projects": [], "files": {}}
    for p in projects:
        bundle = db.project_bundle(p["id"], include_deleted=include_deleted)
        out["projects"].append(bundle)
        if include_files:
            for s in bundle["sources"]:
                fid = s.get("file_id")
                fpath = os.path.join(files_dir, f"{fid}.pdf") if fid else None
                if fid and os.path.isfile(fpath):
                    with open(fpath, "rb") as fh:
                        out["files"][fid] = base64.b64encode(fh.read()).decode("ascii")
    return out


def _strip(row, entity):
    names = {f["name"] for f in ENTITIES[entity]["fields"]}
    return {k: v for k, v in row.items() if k in names}


def import_data(db, data, files_dir, force_sample=None):
    """エクスポート JSON を新規テーマとして取り込む。戻り値は作成したテーマの id 一覧。"""
    if not isinstance(data, dict) or data.get("format") != EXPORT_FORMAT:
        raise ValidationError({"file": "AI Research Workbench のエクスポート形式ではありません"})
    if int(data.get("version", 0)) > EXPORT_VERSION:
        raise ValidationError({"file": "新しい版のアプリで作成されたファイルです"})
    bundles = data.get("projects")
    if not isinstance(bundles, list):
        raise ValidationError({"file": "projects がありません"})
    created = []
    for i, bundle in enumerate(bundles):
        try:
            created.append(_import_bundle(db, bundle, data.get("files") or {}, files_dir, force_sample))
        except ValidationError as e:
            # 途中まで作成したテーマはゴミ箱へ移し、既存データには影響させない
            for pid in getattr(e, "partial_project", []):
                db.soft_delete("projects", pid)
            errs = {f"projects[{i}].{k}": v for k, v in e.errors.items()}
            raise ValidationError(errs) from None
    return created


def _import_bundle(db, bundle, files, files_dir, force_sample):
    if not isinstance(bundle, dict) or not isinstance(bundle.get("project"), dict):
        raise ValidationError({"project": "テーマ情報がありません"})
    pdata = _strip(bundle["project"], "projects")
    if force_sample is not None:
        pdata["is_sample"] = 1 if force_sample else 0
    project = db.create("projects", pdata)
    pid = project["id"]
    idmap = {name: {} for name in ENTITY_ORDER}
    try:
        def rows(name):
            r = bundle.get(name) or []
            if not isinstance(r, list):
                raise ValidationError({name: "配列である必要があります"})
            return [x for x in r if isinstance(x, dict) and not x.get("deleted_at")]

        def remap(row, field, entity):
            old = row.get(field)
            if old is None:
                return None
            return idmap[entity].get(old)

        for q in rows("questions"):
            idmap["questions"][q.get("id")] = db.create("questions", _strip(q, "questions"), pid)["id"]
        hyps = rows("hypotheses")
        for h in hyps:
            d = _strip(h, "hypotheses")
            d["question_id"] = remap(h, "question_id", "questions")
            d.pop("parent_id", None)
            idmap["hypotheses"][h.get("id")] = db.create("hypotheses", d, pid)["id"]
        for h in hyps:  # 2 パス目で対抗仮説の参照を張る
            parent = remap(h, "parent_id", "hypotheses")
            if parent:
                db.update("hypotheses", idmap["hypotheses"][h.get("id")], {"parent_id": parent})
        for s in rows("sources"):
            d = _strip(s, "sources")
            fid = d.get("file_id")
            if fid:
                if not re.match(r"^[0-9a-f]{32}$", str(fid)):
                    d["file_id"] = None
                elif fid in files:
                    raw = base64.b64decode(files[fid])
                    os.makedirs(files_dir, exist_ok=True)
                    fpath = os.path.join(files_dir, f"{fid}.pdf")
                    if not os.path.exists(fpath):
                        with open(fpath, "wb") as fh:
                            fh.write(raw)
                        try:
                            db.add_file(fid, pid, d.get("file_name") or "imported.pdf", len(raw),
                                        hashlib.sha256(raw).hexdigest(), "application/pdf")
                        except sqlite3.IntegrityError:
                            pass
            idmap["sources"][s.get("id")] = db.create("sources", d, pid)["id"]
        for e in rows("evidence"):
            d = _strip(e, "evidence")
            d["source_id"] = remap(e, "source_id", "sources")
            idmap["evidence"][e.get("id")] = db.create("evidence", d, pid)["id"]
        for c in rows("claims"):
            d = _strip(c, "claims")
            d["question_id"] = remap(c, "question_id", "questions")
            d["hypothesis_id"] = remap(c, "hypothesis_id", "hypotheses")
            idmap["claims"][c.get("id")] = db.create("claims", d, pid)["id"]
        tmap = {"claim": "claims", "hypothesis": "hypotheses"}
        for l in rows("links"):
            d = _strip(l, "links")
            d["evidence_id"] = remap(l, "evidence_id", "evidence")
            d["target_id"] = idmap.get(tmap.get(l.get("target_type"), ""), {}).get(l.get("target_id"))
            if d["evidence_id"] and d["target_id"]:
                db.create("links", d, pid)
        for x in rows("challenges"):
            d = _strip(x, "challenges")
            d["source_id"] = remap(x, "source_id", "sources")
            if x.get("target_type") in tmap:
                d["target_id"] = idmap[tmap[x["target_type"]]].get(x.get("target_id"))
            else:
                d["target_id"] = None
            db.create("challenges", d, pid)
        for x in rows("conflicts"):
            d = _strip(x, "conflicts")
            d["source_a_id"] = remap(x, "source_a_id", "sources")
            d["source_b_id"] = remap(x, "source_b_id", "sources")
            db.create("conflicts", d, pid)
        for x in rows("ai_comparisons"):
            d = _strip(x, "ai_comparisons")
            d["question_id"] = remap(x, "question_id", "questions")
            idmap["ai_comparisons"][x.get("id")] = db.create("ai_comparisons", d, pid)["id"]
        for x in rows("ai_responses"):
            d = _strip(x, "ai_responses")
            d["comparison_id"] = remap(x, "comparison_id", "ai_comparisons")
            if d["comparison_id"]:
                db.create("ai_responses", d, pid)
        for x in rows("report_sections"):
            d = _strip(x, "report_sections")
            ids = [idmap["claims"].get(i) for i in parse_id_list(x.get("claim_ids"))]
            d["claim_ids"] = ", ".join(str(i) for i in ids if i) or None
            db.create("report_sections", d, pid)
    except ValidationError as e:
        e.partial_project = [pid]
        raise
    return pid
