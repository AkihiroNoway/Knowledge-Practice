"""アプリケーションサービス: バックアップ・復元、全体エクスポート、サンプル投入。

破壊的になり得る操作(プロジェクト削除、全体復元、サンプル再投入)は、
実行前に必ず DB ファイルの自動バックアップを取得する。
"""
from __future__ import annotations

import json
import re
import sqlite3
from datetime import datetime
from pathlib import Path

from . import constants as C
from .db import connect
from .store import NotFound, Store, ValidationError, now

SAMPLES_DIR = Path(__file__).resolve().parent.parent / "samples"
BACKUP_NAME_RE = re.compile(r"^ttm-\d{8}-\d{6}(?:-\d+)?-[a-z0-9_]+\.sqlite3$")


class App:
    def __init__(self, db_path: str | Path, backup_dir: str | Path | None = None):
        self.db_path = Path(db_path)
        self.backup_dir = Path(backup_dir) if backup_dir else self.db_path.parent / "backups"
        self.conn = connect(self.db_path)
        self.store = Store(self.conn)

    def close(self) -> None:
        with self.store.lock:
            self.conn.close()

    # ------------------------------------------------------------ バックアップ
    def create_backup(self, reason: str = "manual") -> dict:
        reason = re.sub(r"[^a-z0-9_]", "_", reason.lower())[:30] or "manual"
        self.backup_dir.mkdir(parents=True, exist_ok=True)
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        name = f"ttm-{stamp}-{reason}.sqlite3"
        n = 1
        while (self.backup_dir / name).exists():
            name = f"ttm-{stamp}-{n}-{reason}.sqlite3"
            n += 1
        dest = sqlite3.connect(str(self.backup_dir / name))
        try:
            with self.store.lock:
                self.conn.backup(dest)
            dest.execute("PRAGMA journal_mode=DELETE")
        finally:
            dest.close()
        return self._backup_info(self.backup_dir / name)

    @staticmethod
    def _backup_info(p: Path) -> dict:
        st = p.stat()
        return {"name": p.name, "size": st.st_size,
                "created_at": datetime.fromtimestamp(st.st_mtime).astimezone().isoformat(timespec="seconds")}

    def list_backups(self) -> list[dict]:
        if not self.backup_dir.exists():
            return []
        files = [p for p in self.backup_dir.iterdir() if p.is_file() and BACKUP_NAME_RE.match(p.name)]
        return [self._backup_info(p) for p in sorted(files, key=lambda p: p.name, reverse=True)]

    def restore_backup(self, name: str) -> dict:
        """バックアップから DB 全体を復元する。復元前の状態も自動でバックアップする。"""
        if not BACKUP_NAME_RE.match(name or ""):
            raise ValidationError("バックアップ名が不正です。")
        src_path = self.backup_dir / name
        if not src_path.is_file():
            raise NotFound("指定されたバックアップが見つかりません。")
        # 復元元の健全性を確認
        src = sqlite3.connect(f"file:{src_path}?mode=ro", uri=True)
        try:
            try:
                ok = src.execute("PRAGMA integrity_check").fetchone()[0]
            except sqlite3.DatabaseError as e:
                raise ValidationError(f"バックアップファイルを読み込めません: {e}") from None
            if ok != "ok":
                raise ValidationError(f"バックアップファイルが破損しています: {ok}")
            tables = {r[0] for r in src.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if not {"projects", "items", "links", "history"} <= tables:
                raise ValidationError("このアプリのバックアップファイルではありません。")
            pre = self.create_backup("before_restore")
            with self.store.lock:
                src.backup(self.conn)
                self.conn.execute("PRAGMA journal_mode=WAL")
        finally:
            src.close()
        return {"restored": name, "safety_backup": pre["name"]}

    # ------------------------------------------------------ JSON エクスポート
    def export_all(self) -> dict:
        return {"format": "ttm-full", "format_version": 1, "app_version": C.APP_VERSION, "exported_at": now(),
                "projects": [self.store.export_project(p["id"]) for p in self.store.list_projects()]}

    def import_json(self, data: dict, actor: str = "", mode: str = "add", new_code: str | None = None) -> dict:
        """JSON を取り込む。

        mode="add": プロジェクトを追加(コード重複時は new_code 指定が必要)。既存データは変更しない。
        mode="replace": 全データを置き換える(実行前に自動バックアップ)。ttm-full 形式のみ。
        """
        if not isinstance(data, dict):
            raise ValidationError("JSON の形式が不正です。")
        fmt = data.get("format")
        if mode == "replace":
            if fmt != "ttm-full":
                raise ValidationError("全体置換には全データのエクスポート(format: ttm-full)を指定してください。")
            backup = self.create_backup("before_replace")
            with self.store.tx() as c:
                c.execute("DELETE FROM projects")
                for p in data.get("projects") or []:
                    self.store.import_project(p, actor)
            return {"mode": "replace", "projects": len(data.get("projects") or []), "safety_backup": backup["name"]}
        if mode != "add":
            raise ValidationError("取込モードが不正です。")
        if fmt == "ttm-project":
            projects = [data]
        elif fmt == "ttm-full":
            projects = data.get("projects") or []
        else:
            raise ValidationError("このアプリのエクスポートファイルではありません(format が不明)。")
        if new_code and len(projects) != 1:
            raise ValidationError("新しいコードの指定は 1 プロジェクトの取込時のみ可能です。")
        created = []
        with self.store.tx():
            for p in projects:
                code = (new_code or (p.get("project") or {}).get("code") or "").upper()
                if self.store.find_project_by_code(code):
                    raise ValidationError(f"コード「{code}」は既に存在します。別のコードを指定して取り込んでください。")
                created.append(self.store.import_project(p, actor, new_code=new_code))
        return {"mode": "add", "projects": [{"id": p["id"], "code": p["code"], "name": p["name"]} for p in created]}

    # ------------------------------------------------------------ サンプル
    def load_sample_file(self, path: Path, actor: str = "サンプル投入") -> dict:
        data = json.loads(path.read_text(encoding="utf-8"))
        if data.get("format") != "ttm-sample":
            raise ValidationError(f"{path.name} はサンプル形式ではありません。")
        s = self.store
        with s.tx():
            proj = s.create_project(data["project"], actor, is_sample=True)
            keys: dict[str, int] = {}
            for it in data["items"]:
                item = s.create_item(proj["id"], it, actor)
                keys[it["key"]] = item["id"]
            for ln in data["links"]:
                a, b = ln[0], ln[1]
                kind = ln[2] if len(ln) > 2 else None
                s.create_link(proj["id"], keys[a], keys[b], kind, "", actor)
        return proj

    def sample_files(self) -> list[Path]:
        return sorted(SAMPLES_DIR.glob("sample_*.json"))

    def ensure_samples(self) -> list[dict]:
        """初回起動時のみサンプルを投入する(既にプロジェクトがあれば何もしない)。"""
        if self.store.list_projects():
            return []
        return [self.load_sample_file(p) for p in self.sample_files()]

    def reset_samples(self, actor: str = "") -> dict:
        """サンプルプロジェクトのみを作り直す。実データには触れない。"""
        backup = self.create_backup("before_sample_reset")
        sample_codes = set()
        for p in self.sample_files():
            sample_codes.add(json.loads(p.read_text(encoding="utf-8"))["project"]["code"])
        with self.store.tx() as c:
            for code in sample_codes:
                ex = self.store.find_project_by_code(code)
                if ex and not ex["is_sample"]:
                    raise ValidationError(f"コード「{code}」は実データで使用中のため、サンプルを再投入できません。")
            c.execute("DELETE FROM projects WHERE is_sample=1")
            created = [self.load_sample_file(p, actor or "サンプル投入") for p in self.sample_files()]
        return {"projects": [p["code"] for p in created], "safety_backup": backup["name"]}

    def delete_project(self, project_id: int, confirm_code: str) -> dict:
        p = self.store.get_project(project_id)
        if (confirm_code or "").upper() != p["code"]:
            raise ValidationError("確認用コードが一致しません。削除を中止しました。")
        backup = self.create_backup("before_project_delete")
        self.store.delete_project(project_id)
        return {"deleted": p["code"], "safety_backup": backup["name"]}
