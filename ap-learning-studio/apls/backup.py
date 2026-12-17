"""エクスポート・インポート・バックアップ・復元・サンプルデータ管理。

安全方針:
- インポート、復元、サンプル削除の前に必ず自動バックアップを作成する。
- インポートは検証 (dry-run) → 置換の2段階。失敗時はトランザクションを巻き戻す。
- バックアップファイルは削除しない (利用者が手動で整理する)。
"""
import json
import re
import sqlite3
from datetime import datetime
from pathlib import Path

from . import db as dbmod
from . import services as S
from . import validation as V
from .syllabus import SYLLABUS_VERSION

APP_ID = "ap-learning-studio"
FORMAT_VERSION = 1
BACKUP_NAME_RE = re.compile(r"^apls-\d{8}-\d{6}(-\d+)?-[a-z0-9_]+\.sqlite3$")


def _columns(db, table):
    return [r["name"] for r in db.query(f"PRAGMA table_info({table})")]


def export_data(db, sample="include"):
    tables = {}
    for t in dbmod.USER_TABLES:
        sql = f"SELECT * FROM {t}"
        cols = _columns(db, t)
        if "is_sample" in cols and sample == "exclude":
            sql += " WHERE is_sample = 0"
        tables[t] = db.query(sql)
    if sample == "exclude":
        # 実データのみの出力では、サンプル行を参照する関連行も除外する
        cids = {r["id"] for r in tables["concepts"]}
        qids = {r["id"] for r in tables["questions"]}
        sids = {r["id"] for r in tables["book_sections"]}
        tables["concept_prereqs"] = [r for r in tables["concept_prereqs"] if r["concept_id"] in cids and r["prereq_id"] in cids]
        tables["section_concepts"] = [r for r in tables["section_concepts"] if r["section_id"] in sids and r["concept_id"] in cids]
        tables["question_concepts"] = [r for r in tables["question_concepts"] if r["question_id"] in qids and r["concept_id"] in cids]
        bids = {r["id"] for r in tables["books"]}
        for r in tables["study_sessions"]:
            if r["book_id"] not in bids:
                r["book_id"] = None
    return {
        "app": APP_ID,
        "format_version": FORMAT_VERSION,
        "schema_version": dbmod.SCHEMA_VERSION,
        "syllabus_version": SYLLABUS_VERSION,
        "exported_at": V.now_iso(),
        "includes_sample": sample != "exclude",
        "tables": tables,
    }


def validate_import(db, data):
    """インポートデータを検証し、件数サマリを返す。問題があれば ValidationError。"""
    if not isinstance(data, dict):
        raise V.ValidationError("インポートデータの形式が不正です(JSONオブジェクトではありません)")
    if data.get("app") != APP_ID:
        raise V.ValidationError("AP Learning Studio のエクスポートファイルではありません")
    if data.get("format_version") != FORMAT_VERSION:
        raise V.ValidationError(f"対応していない形式バージョンです: {data.get('format_version')}")
    tables = data.get("tables")
    if not isinstance(tables, dict):
        raise V.ValidationError("tables がありません")
    summary = {}
    for t, rows in tables.items():
        if t not in dbmod.USER_TABLES:
            raise V.ValidationError(f"未知のテーブルが含まれています: {t}")
        if not isinstance(rows, list):
            raise V.ValidationError(f"{t} の形式が不正です")
        cols = set(_columns(db, t))
        for i, r in enumerate(rows):
            if not isinstance(r, dict):
                raise V.ValidationError(f"{t} の {i + 1} 行目の形式が不正です")
            unknown = set(r) - cols
            if unknown:
                raise V.ValidationError(f"{t} の {i + 1} 行目に未知の列があります: {', '.join(sorted(unknown))}")
            for k, v in r.items():
                if isinstance(v, (dict, list)):
                    raise V.ValidationError(f"{t} の {i + 1} 行目の {k} の値が不正です")
        summary[t] = len(rows)
    return summary


def import_data(db, data, backups_dir):
    """全データを置き換える。事前に自動バックアップを作成する。"""
    summary = validate_import(db, data)
    backup = create_backup(db, backups_dir, "before_import")
    try:
        with db.transaction():
            for t in reversed(dbmod.USER_TABLES):
                db.execute(f"DELETE FROM {t}")
            for t in dbmod.USER_TABLES:
                for r in data["tables"].get(t, []):
                    cols = list(r.keys())
                    db.execute(f"INSERT INTO {t} ({','.join(cols)}) VALUES ({','.join('?' * len(cols))})",
                               [r[c] for c in cols])
            bad = db.query("PRAGMA foreign_key_check")
            if bad:
                raise V.ValidationError(f"参照整合性エラーが {len(bad)} 件あります(例: {bad[0]['table']})。取り込みを中止しました")
    except sqlite3.IntegrityError as e:
        raise V.ValidationError(f"データの整合性エラーのため取り込みを中止しました: {e}")
    return {"imported": summary, "backup": backup["name"]}


# ---------------------------------------------------------------------------
# バックアップ (SQLite オンラインバックアップ API を使用)
# ---------------------------------------------------------------------------
def create_backup(db, backups_dir, reason="manual"):
    backups_dir = Path(backups_dir)
    backups_dir.mkdir(parents=True, exist_ok=True)
    reason = re.sub(r"[^a-z0-9_]", "_", reason.lower())[:30] or "manual"
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    name = f"apls-{stamp}-{reason}.sqlite3"
    n = 1
    while (backups_dir / name).exists():
        name = f"apls-{stamp}-{n}-{reason}.sqlite3"
        n += 1
    dest = sqlite3.connect(str(backups_dir / name))
    try:
        with db.lock:
            db.conn.backup(dest)
    finally:
        dest.close()
    p = backups_dir / name
    return {"name": name, "size": p.stat().st_size, "created_at": datetime.fromtimestamp(p.stat().st_mtime).isoformat(timespec="seconds")}


def list_backups(backups_dir):
    backups_dir = Path(backups_dir)
    if not backups_dir.exists():
        return []
    out = []
    for p in sorted(backups_dir.glob("apls-*.sqlite3"), reverse=True):
        if BACKUP_NAME_RE.match(p.name):
            st = p.stat()
            out.append({"name": p.name, "size": st.st_size,
                        "created_at": datetime.fromtimestamp(st.st_mtime).isoformat(timespec="seconds")})
    return out


def restore_backup(db, backups_dir, name):
    if not isinstance(name, str) or not BACKUP_NAME_RE.match(name):
        raise V.ValidationError("バックアップ名が不正です")
    src_path = Path(backups_dir) / name
    if not src_path.is_file():
        raise V.NotFound("バックアップが見つかりません")
    # 復元元の健全性を確認
    src = sqlite3.connect(f"file:{src_path}?mode=ro", uri=True)
    try:
        try:
            ok = src.execute("PRAGMA integrity_check").fetchone()[0]
        except sqlite3.DatabaseError as e:
            raise V.ValidationError(f"バックアップファイルを読み込めません(破損または形式違い): {e}")
        if ok != "ok":
            raise V.ValidationError(f"バックアップが破損しています: {ok}")
        tables = {r[0] for r in src.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if "concepts" not in tables or "meta" not in tables:
            raise V.ValidationError("AP Learning Studio のバックアップではありません")
        pre = create_backup(db, backups_dir, "before_restore")
        with db.lock:
            src.backup(db.conn)
    finally:
        src.close()
    db.reopen()
    S._node_cache.clear()
    return {"restored": name, "backup": pre["name"]}


def daily_backup(db, backups_dir):
    """起動時に当日分の自動バックアップがなければ作成する。"""
    today = datetime.now().strftime("%Y%m%d")
    for b in list_backups(backups_dir):
        if b["name"].startswith(f"apls-{today}-") and b["name"].endswith("-daily.sqlite3"):
            return None
    has_data = db.scalar("SELECT (SELECT COUNT(*) FROM concepts) + (SELECT COUNT(*) FROM questions) + "
                         "(SELECT COUNT(*) FROM books)")
    if not has_data:
        return None
    return create_backup(db, backups_dir, "daily")


# ---------------------------------------------------------------------------
# サンプルデータ
# ---------------------------------------------------------------------------
def sample_status(db):
    counts = {}
    for t in ("concepts", "books", "questions", "attempts", "study_sessions"):
        counts[t] = db.scalar(f"SELECT COUNT(*) FROM {t} WHERE is_sample=1")
    return {"loaded": any(counts.values()), "counts": counts}


def load_sample(db, sample_path):
    from datetime import date, timedelta
    if sample_status(db)["loaded"]:
        raise V.Conflict("サンプルデータは読み込み済みです。再読み込みする場合は先にサンプルデータを削除してください")
    data = json.loads(Path(sample_path).read_text(encoding="utf-8"))
    today = V.today()

    def day(offset):
        return (today - timedelta(days=int(offset))).isoformat()

    keymap = {}
    with db.transaction():
        for c in data["concepts"]:
            row = S.create_concept(db, {k: c[k] for k in ("name", "syllabus_id", "summary", "detail", "keywords") if k in c},
                                   is_sample=1)
            keymap[c["key"]] = row["id"]
        for c in data["concepts"]:
            if c.get("prereqs"):
                S._set_prereqs(db, keymap[c["key"]], [keymap[p] for p in c["prereqs"]])
        for c in data["concepts"]:
            for step in c.get("history", []):
                S.set_understanding(db, keymap[c["key"]], {"level": step["level"], "note": step.get("note", ""),
                                                          "my_explanation": step.get("my_explanation"),
                                                          "date": day(step["days_ago"])} if step.get("my_explanation")
                                    else {"level": step["level"], "note": step.get("note", ""), "date": day(step["days_ago"])})
        # 復習の実施履歴を模擬し、期限を分散させる (サンプルの見た目を現実的にするため)
        for i, c in enumerate(data["concepts"]):
            hist = c.get("history", [])
            if not hist:
                continue
            level = hist[-1]["level"]
            rating = {1: 1, 2: 2, 3: 2, 4: 3}.get(level, 1)
            S.apply_review(db, "concept", keymap[c["key"]], rating, day(1 + i % 7), 1, log=True)
        for b in data["books"]:
            book = S.create_book(db, {k: v for k, v in b.items() if k != "sections"}, is_sample=1)
            for i, s in enumerate(b.get("sections", [])):
                payload = {k: v for k, v in s.items() if k not in ("concepts",)}
                payload["concept_ids"] = [keymap[k] for k in s.get("concepts", [])]
                payload["sort_order"] = i
                S.create_section(db, book["id"], payload, is_sample=1)
        for q in data["questions"]:
            payload = {k: v for k, v in q.items() if k not in ("concepts", "attempts")}
            payload["concept_ids"] = [keymap[k] for k in q.get("concepts", [])]
            row = S.create_question(db, payload, is_sample=1)
            for a in q.get("attempts", []):
                ap = {k: v for k, v in a.items() if k != "days_ago"}
                ap["attempted_on"] = day(a["days_ago"])
                S.record_attempt(db, row["id"], ap)
        for s in data.get("sessions", []):
            payload = {k: v for k, v in s.items() if k != "days_ago"}
            payload["studied_on"] = day(s["days_ago"])
            if "book_index" in payload:
                idx = payload.pop("book_index")
                books = db.query("SELECT id FROM books WHERE is_sample=1 ORDER BY id")
                payload["book_id"] = books[idx]["id"] if idx < len(books) else None
            S.create_session(db, payload, is_sample=1)
    return sample_status(db)


def clear_sample(db, backups_dir):
    status = sample_status(db)
    if not status["loaded"]:
        return {"deleted": {}, "backup": None}
    backup = create_backup(db, backups_dir, "before_sample_clear")
    deleted = {}
    with db.transaction():
        sample_c = [r["id"] for r in db.query("SELECT id FROM concepts WHERE is_sample=1")]
        sample_q = [r["id"] for r in db.query("SELECT id FROM questions WHERE is_sample=1")]
        for t in ("review_logs", "review_items", "attempts", "understanding_logs", "study_sessions"):
            deleted[t] = db.execute(f"DELETE FROM {t} WHERE is_sample=1").rowcount
        if sample_c:
            ph = ",".join("?" * len(sample_c))
            db.execute(f"DELETE FROM review_items WHERE item_type='concept' AND item_id IN ({ph})", sample_c)
        if sample_q:
            ph = ",".join("?" * len(sample_q))
            db.execute(f"DELETE FROM review_items WHERE item_type='question' AND item_id IN ({ph})", sample_q)
        for t in ("book_sections", "questions", "books", "concepts"):
            deleted[t] = db.execute(f"DELETE FROM {t} WHERE is_sample=1").rowcount
    return {"deleted": deleted, "backup": backup["name"]}
