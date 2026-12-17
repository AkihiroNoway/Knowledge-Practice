"""バックアップ・復元・JSON 入出力・サンプルデータ管理。

方針
- 破壊的操作(復元・サンプル削除・完全削除・取込)の前に必ず自動バックアップを作る。
- バックアップファイルは上書きしない(タイムスタンプ+連番)。
- 復元は、現在の状態を退避してから行うため、復元自体も取り消せる。
"""
from __future__ import annotations

import json
import os
import re
import sqlite3
from datetime import datetime

from .repository import ValidationError, now

SAFE_NAME = re.compile(r"^[A-Za-z0-9_.-]+\.db$")


class BackupManager:
    def __init__(self, repo, backup_dir: str):
        self.repo = repo
        self.db = repo.db
        self.dir = backup_dir
        os.makedirs(self.dir, exist_ok=True)

    def _unique_path(self, reason: str) -> str:
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        reason = re.sub(r"[^A-Za-z0-9_-]", "", reason)[:30] or "manual"
        base = f"eqs-{stamp}-{reason}"
        path = os.path.join(self.dir, base + ".db")
        i = 1
        while os.path.exists(path):
            path = os.path.join(self.dir, f"{base}-{i}.db")
            i += 1
        return path

    def create(self, reason: str = "manual") -> dict:
        path = self._unique_path(reason)
        self.db.backup_to(path)
        self.repo.audit("backup.create", os.path.basename(path))
        return self._info(path)

    def _info(self, path: str) -> dict:
        st = os.stat(path)
        info = {"name": os.path.basename(path), "size": st.st_size,
                "created_at": datetime.fromtimestamp(st.st_mtime).astimezone().isoformat(timespec="seconds")}
        con = None
        try:
            con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
            info["questions"] = con.execute("SELECT COUNT(*) FROM questions WHERE deleted_at IS NULL").fetchone()[0]
        except sqlite3.Error:
            info["questions"] = None
        finally:
            if con:
                con.close()
        return info

    def list(self) -> list[dict]:
        files = [f for f in os.listdir(self.dir) if f.endswith(".db")]
        files.sort(reverse=True)
        return [self._info(os.path.join(self.dir, f)) for f in files]

    def path_of(self, name: str) -> str:
        if not SAFE_NAME.match(name or ""):
            raise ValidationError(["バックアップ名が不正です。"])
        path = os.path.join(self.dir, name)
        if not os.path.isfile(path):
            raise ValidationError(["指定のバックアップが見つかりません。"])
        return path

    @staticmethod
    def validate_db_file(path: str) -> None:
        con = None
        try:
            con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
            ok = con.execute("PRAGMA integrity_check").fetchone()[0]
            tables = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        except sqlite3.Error as e:
            raise ValidationError([f"SQLite ファイルとして読み込めません: {e}"])
        finally:
            if con:
                con.close()
        if ok != "ok":
            raise ValidationError(["バックアップファイルの整合性チェックに失敗しました。"])
        missing = {"questions", "exams", "syllabus_items", "mock_exams"} - tables
        if missing:
            raise ValidationError([f"本アプリのデータではありません(不足テーブル: {', '.join(sorted(missing))})。"])

    def restore(self, name: str) -> dict:
        path = self.path_of(name)
        self.validate_db_file(path)
        pre = self.create("before-restore")
        self.db.replace_with(path)
        self.repo.audit("backup.restore", f"{name} (退避: {pre['name']})")
        return {"restored": name, "safety_backup": pre["name"]}

    def restore_uploaded(self, data: bytes) -> dict:
        tmp = self._unique_path("uploaded")
        with open(tmp, "wb") as f:
            f.write(data)
        try:
            self.validate_db_file(tmp)
        except ValidationError:
            os.remove(tmp)
            raise
        return self.restore(os.path.basename(tmp))

    # ------------------------------------------------------------ JSON
    def export_json(self) -> dict:
        tables = ["exams", "exam_sections", "syllabus_items", "questions", "question_revisions", "review_logs",
                  "mock_exams", "mock_exam_items", "attempts", "responses", "result_imports", "settings"]
        out = {"format": "eqs-backup", "version": 1, "exported_at": now(), "tables": {}}
        for t in tables:
            out["tables"][t] = [dict(r) for r in self.db.query(f"SELECT * FROM {t}")]
        return out

    def import_questions_json(self, payload: dict, as_sample: bool = False) -> dict:
        """問題の追加取込(既存 ID は上書きせずスキップ)。"""
        if isinstance(payload, dict) and payload.get("format") == "eqs-backup":
            items = []
            syl = {r["id"]: r for r in payload["tables"].get("syllabus_items", [])}
            for r in payload["tables"].get("questions", []):
                if r.get("deleted_at"):
                    continue
                q = dict(r)
                q["choices"] = json.loads(q.pop("choices_json", "[]"))
                s = syl.get(q.get("syllabus_item_id"))
                q["syllabus_code"] = s["code"] if s else ""
                items.append(q)
        elif isinstance(payload, dict) and isinstance(payload.get("questions"), list):
            items = payload["questions"]
        elif isinstance(payload, list):
            items = payload
        else:
            raise ValidationError(["JSON の形式が認識できません。"])
        return self.import_question_dicts(items, as_sample=as_sample, reason="import-json")

    def import_question_dicts(self, items: list[dict], as_sample: bool = False, reason: str = "import") -> dict:
        backup = self.create(reason)
        created, skipped, errors = [], [], []
        for i, it in enumerate(items, 1):
            pid = (it.get("public_id") or "").strip() or None
            if pid and self.repo.get_by_public_id(pid):
                skipped.append(pid)
                continue
            data = dict(it)
            if not data.get("syllabus_item_id") or data.get("syllabus_code"):
                code = str(data.get("syllabus_code") or "").strip()
                row = self.db.one("SELECT id FROM syllabus_items WHERE exam_code=? AND code=?",
                                  (data.get("exam_code"), code)) if code else None
                data["syllabus_item_id"] = row["id"] if row else None
            status = data.pop("review_status", "draft") or "draft"
            sample = as_sample or bool(data.get("is_sample"))
            if pid and sample and not pid.startswith("SMP-"):
                pid = None  # サンプルは SMP- 系列で採番し、実データ ID と混在させない
            if pid and not sample and pid.startswith("SMP-"):
                pid = None
            try:
                q = self.repo.create_question({**data, "review_status": "draft"}, is_sample=sample, public_id=pid)
                if status != "draft":
                    try:
                        self.repo.set_status(q["id"], status, data.get("reviewer", ""), "取込時の状態", force=sample)
                    except ValidationError as e:
                        errors.append(f"{q['public_id']}: 状態 {status} に設定できず作成中のまま取込({e.errors[0]})")
                created.append(q["public_id"])
            except ValidationError as e:
                errors.append(f"{i}件目: {'; '.join(e.errors)}")
        return {"created": len(created), "created_ids": created, "skipped": skipped, "errors": errors,
                "backup": backup["name"]}

    # ------------------------------------------------------------ samples
    def load_samples(self, sample_path: str) -> dict:
        with open(sample_path, encoding="utf-8") as f:
            payload = json.load(f)
        res = self.import_question_dicts(payload["questions"], as_sample=True, reason="load-sample")
        # サンプルの外部実施結果(実測難易度のデモ用)
        rows = payload.get("results", [])
        if rows and res["created"]:
            self.repo.import_results(rows, is_sample=True)
        return res

    def remove_samples(self) -> dict:
        backup = self.create("before-remove-sample")
        sample_ids = [r["id"] for r in self.db.query("SELECT id FROM questions WHERE is_sample=1")]
        blocked = []
        removed = 0
        with self.db.tx() as c:
            # サンプル模擬試験と付随データ
            mids = [r[0] for r in c.execute("SELECT id FROM mock_exams WHERE is_sample=1").fetchall()]
            for mid in mids:
                aids = [r[0] for r in c.execute("SELECT id FROM attempts WHERE mock_exam_id=?", (mid,)).fetchall()]
                for aid in aids:
                    c.execute("DELETE FROM responses WHERE attempt_id=?", (aid,))
                c.execute("DELETE FROM attempts WHERE mock_exam_id=?", (mid,))
                c.execute("DELETE FROM mock_exam_items WHERE mock_exam_id=?", (mid,))
                c.execute("DELETE FROM mock_exams WHERE id=?", (mid,))
            c.execute("DELETE FROM result_imports WHERE is_sample=1")
            for qid in sample_ids:
                used = c.execute("SELECT (SELECT COUNT(*) FROM mock_exam_items WHERE question_id=?) + "
                                 "(SELECT COUNT(*) FROM responses WHERE question_id=?) + "
                                 "(SELECT COUNT(*) FROM result_imports WHERE question_id=?)", (qid, qid, qid)).fetchone()[0]
                if used:
                    pid = c.execute("SELECT public_id FROM questions WHERE id=?", (qid,)).fetchone()[0]
                    blocked.append(pid)
                    continue
                c.execute("DELETE FROM question_revisions WHERE question_id=?", (qid,))
                c.execute("DELETE FROM review_logs WHERE question_id=?", (qid,))
                c.execute("DELETE FROM questions WHERE id=?", (qid,))
                removed += 1
        self.repo.audit("sample.remove", f"removed={removed} blocked={len(blocked)}")
        return {"removed": removed, "blocked": blocked, "backup": backup["name"]}
