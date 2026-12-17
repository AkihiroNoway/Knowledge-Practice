"""アプリケーション本体(HTTP 層から独立したユースケース群)。

HTTP サーバー以外(CLI、将来の連携アプリ、テスト)からも同じ処理を呼べるよう、
業務処理はこのクラスに集約する。
"""
from __future__ import annotations

import json
import threading
from contextlib import contextmanager
from pathlib import Path

from . import config as cfgmod
from . import db
from .modules import all_migrations, build_registry
from .resource import Registry, ValidationError
from .services import dashboard as dash
from .services import transfer
from .services.ai_provider import AIProvider


class App:
    def __init__(self, config: cfgmod.Config):
        self.config = config
        self.registry: Registry = build_registry()
        self.lock = threading.RLock()  # 個人用アプリのため、要求を直列化して整合性を優先する
        self.ai = AIProvider(config.ai_provider, config.ai_model)
        self.startup_messages: list[str] = []
        self._init_db()

    # ---------------------------------------------------------------- 初期化
    def _init_db(self):
        self.config.data_dir.mkdir(parents=True, exist_ok=True)
        existed = self.config.db_path.exists()
        conn = db.connect(self.config.db_path)
        try:
            pending = db.pending_migrations(conn, all_migrations())
            if pending and existed and db.schema_versions(conn):
                # 既存データのスキーマを変更する前に必ずバックアップする
                path = db.create_backup(self.config.db_path, self.config.backup_dir, "pre-migration")
                self.startup_messages.append(f"スキーマ更新前のバックアップを作成しました: {path.name}")
            n = db.apply_migrations(conn, all_migrations())
            if n:
                self.startup_messages.append(f"マイグレーションを{n}件適用しました。")
        finally:
            conn.close()
        try:
            path = db.auto_backup(self.config.db_path, self.config.backup_dir,
                                  self.config.auto_backup_keep, self.config.auto_backup_interval_hours)
            if path:
                self.startup_messages.append(f"自動バックアップを作成しました: {path.name}")
        except OSError as exc:
            self.startup_messages.append(f"自動バックアップに失敗しました: {exc}")

    @contextmanager
    def conn(self, write: bool = False):
        with self.lock:
            c = db.connect(self.config.db_path)
            try:
                if write:
                    with db.Transaction(c):
                        yield c
                else:
                    yield c
            finally:
                c.close()

    # ---------------------------------------------------------------- メタ情報
    def meta(self) -> dict:
        with self.conn() as c:
            versions = db.schema_versions(c)
        modules = sorted(self.registry.modules, key=lambda m: m["order"])
        return {
            "app": cfgmod.APP_NAME, "version": cfgmod.APP_VERSION, "api_version": "v1",
            "schema": versions, "modules": modules,
            "resources": {name: r.meta() for name, r in self.registry.resources.items()},
            "ai": self.ai.status(),
            "data_dir": str(self.config.data_dir),
        }

    # ---------------------------------------------------------------- CRUD
    def list(self, resource: str, params: dict) -> dict:
        res = self.registry.get(resource)
        with self.conn() as c:
            return res.list(c, self.registry, params)

    def get(self, resource: str, rid: int) -> dict:
        res = self.registry.get(resource)
        with self.conn() as c:
            return res.get(c, self.registry, rid)

    def create(self, resource: str, data: dict) -> dict:
        res = self.registry.get(resource)
        with self.conn(write=True) as c:
            return res.create(c, self.registry, data)

    def update(self, resource: str, rid: int, data: dict) -> dict:
        res = self.registry.get(resource)
        expected = data.pop("_expected_updated_at", None) if isinstance(data, dict) else None
        with self.conn(write=True) as c:
            return res.update(c, self.registry, rid, data, expected)

    def delete(self, resource: str, rid: int) -> dict:
        res = self.registry.get(resource)
        with self.conn(write=True) as c:
            return res.delete(c, self.registry, rid)

    def restore(self, resource: str, rid: int) -> dict:
        res = self.registry.get(resource)
        with self.conn(write=True) as c:
            return res.restore(c, self.registry, rid)

    def purge(self, resource: str, rid: int) -> None:
        res = self.registry.get(resource)
        with self.conn(write=True) as c:
            res.purge(c, self.registry, rid)

    # ---------------------------------------------------------------- 横断機能
    def dashboard(self) -> dict:
        with self.conn() as c:
            return dash.dashboard(c, self.registry)

    def search(self, q: str) -> list[dict]:
        with self.conn() as c:
            return dash.global_search(c, self.registry, q)

    def review_summary(self, period: str, start: str) -> dict:
        from .modules.reviews import PERIODS, normalize_start
        if period not in PERIODS:
            raise ValidationError({"period": "周期は 日次 / 週次 / 月次 のいずれかです。"})
        f = self.registry.get("reviews").by_name["period_start"]
        start, err = f.clean(start)
        if err:
            raise ValidationError({"start": err})
        with self.conn() as c:
            return dash.period_summary(c, period, normalize_start(period, start))

    def ai_assist(self, payload: dict) -> dict:
        if not isinstance(payload, dict):
            raise ValidationError({"_": "JSONオブジェクトを送信してください。"})
        action = payload.get("action", "")
        try:
            return self.ai.assist(action, str(payload.get("text", "")), str(payload.get("purpose", "")),
                                  str(payload.get("title", "")))
        except ValueError as exc:
            raise ValidationError({"action": str(exc)})

    # ---------------------------------------------------------------- データ管理
    def export(self, include_sample: bool = False) -> dict:
        with self.conn() as c:
            return transfer.export_data(c, self.registry, include_sample=include_sample)

    def export_csv(self, resource: str, include_sample: bool = True) -> str:
        with self.conn() as c:
            return transfer.to_csv(c, self.registry, resource, include_sample)

    def import_json(self, payload: dict) -> dict:
        with self.lock:
            backup = db.create_backup(self.config.db_path, self.config.backup_dir, "pre-import")
            with self.conn(write=True) as c:
                summary = transfer.import_data(c, self.registry, payload)
        return {"summary": summary, "backup": backup.name}

    def load_samples(self) -> dict:
        payload = json.loads(Path(cfgmod.SAMPLE_FILE).read_text(encoding="utf-8"))
        self._shift_sample_dates(payload)
        with self.lock:
            backup = db.create_backup(self.config.db_path, self.config.backup_dir, "pre-sample")
            with self.conn(write=True) as c:
                summary = transfer.import_data(c, self.registry, payload, force_sample=True)
        return {"summary": summary, "backup": backup.name}

    def _shift_sample_dates(self, payload: dict) -> None:
        """サンプルの日付を「今日」基準にずらし、ダッシュボードで意味のある表示にする。"""
        from datetime import date, timedelta

        from .modules.reviews import normalize_start
        base = payload.get("base_date")
        if not base:
            return
        delta = timedelta(days=(date.today() - date.fromisoformat(base)).days)
        if not delta:
            return

        def shift_date(v):
            return (date.fromisoformat(v) + delta).isoformat() if v else v

        def shift_ts(v):
            return shift_date(v[:10]) + v[10:] if v else v

        for name, records in (payload.get("data") or {}).items():
            res = self.registry.resources.get(name)
            if res is None:
                continue
            date_fields = [f.name for f in res.fields if f.type == "date"]
            for rec in records:
                for k in date_fields:
                    rec[k] = shift_date(rec.get(k))
                for k in ("created_at", "updated_at", "completed_at"):
                    if rec.get(k):
                        rec[k] = shift_ts(rec[k])
                if name == "reviews" and rec.get("period") and rec.get("period_start"):
                    rec["period_start"] = normalize_start(rec["period"], rec["period_start"])
                    rec["title"] = f"{rec['period']}レビュー {rec['period_start']}"
                if name == "interests" and rec.get("activity_log"):
                    import re as _re
                    rec["activity_log"] = _re.sub(r"\d{4}-\d{2}-\d{2}", lambda m: shift_date(m.group(0)),
                                                  rec["activity_log"])

    def remove_samples(self) -> dict:
        with self.lock:
            backup = db.create_backup(self.config.db_path, self.config.backup_dir, "pre-sample")
            with self.conn(write=True) as c:
                result = transfer.remove_samples(c, self.registry)
        return {"removed": result, "backup": backup.name}

    def backups(self) -> list[dict]:
        return db.list_backups(self.config.backup_dir)

    def create_backup(self) -> dict:
        with self.lock:
            path = db.create_backup(self.config.db_path, self.config.backup_dir, "manual")
        return {"name": path.name}

    def restore_backup(self, name: str) -> dict:
        with self.lock:
            result = db.restore_backup(self.config.db_path, self.config.backup_dir, name)
            # 復元したファイルが旧スキーマの場合に備えてマイグレーションを再適用
            conn = db.connect(self.config.db_path)
            try:
                db.apply_migrations(conn, all_migrations())
            finally:
                conn.close()
        return result

    def backup_path(self, name: str) -> Path:
        return db.resolve_backup(self.config.backup_dir, name)
