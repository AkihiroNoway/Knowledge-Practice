"""利用者データ(マイコード・学習記録・設定)の保存、エクスポート、バックアップと復元。

- 保存先は data/userdata.json(既定)。書き込みは一時ファイル経由の置き換えで行い、途中で壊れないようにする。
- インポート・復元・削除などの重要な変更の前には、自動で data/backups/ にバックアップを作成する。
- 同梱サンプル(origin = "sample")とは別に、利用者データには origin = "user" を付ける。
"""

import copy
import json
import os
import re
import threading
import uuid
from datetime import datetime, timezone

SCHEMA = "pev-userdata"
VERSION = 1
MAX_SNIPPETS = 500
MAX_CODE = 20000
MAX_TITLE = 100
MAX_STDIN = 10000
MAX_BACKUPS = 30
ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
BACKUP_RE = re.compile(r"^userdata-\d{8}-\d{6}-\d{6}(-[a-z-]+)?\.json$")
PROGRESS_STATUSES = ("correct", "incorrect", "passed", "failed", "viewed")


class ValidationError(ValueError):
    pass


def now_iso():
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def empty_data():
    return {"schema": SCHEMA, "version": VERSION, "snippets": [], "progress": {}, "settings": {}}


class UserStore:
    def __init__(self, data_dir):
        self.data_dir = data_dir
        self.path = os.path.join(data_dir, "userdata.json")
        self.backup_dir = os.path.join(data_dir, "backups")
        self.lock = threading.RLock()
        os.makedirs(self.backup_dir, exist_ok=True)
        self.data = self._load()

    # ---- 読み書き ------------------------------------------------------
    def _load(self):
        if not os.path.exists(self.path):
            return empty_data()
        try:
            with open(self.path, encoding="utf-8") as fp:
                data = json.load(fp)
            return validate(data)
        except (OSError, ValueError) as e:
            # 壊れたファイルは消さずに退避し、空の状態で起動する
            broken = self.path + f".broken-{datetime.now().strftime('%Y%m%d%H%M%S')}"
            try:
                os.replace(self.path, broken)
            except OSError:
                pass
            print(f"[警告] userdata.json を読み込めませんでした({e})。{broken} に退避しました。")
            return empty_data()

    def _save(self):
        tmp = self.path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fp:
            json.dump(self.data, fp, ensure_ascii=False, indent=2)
            fp.flush()
            os.fsync(fp.fileno())
        os.replace(tmp, self.path)

    def snapshot(self):
        with self.lock:
            return copy.deepcopy(self.data)

    # ---- マイコード -------------------------------------------------------
    def save_snippet(self, payload):
        with self.lock:
            snippet = _validate_snippet(payload, partial=True)
            sid = payload.get("id")
            existing = None
            if sid:
                if not isinstance(sid, str) or not ID_RE.match(sid):
                    raise ValidationError("id の形式が不正です。")
                existing = next((s for s in self.data["snippets"] if s["id"] == sid), None)
            if existing:
                existing.update({k: v for k, v in snippet.items() if k in ("title", "code", "stdin", "language", "tags")})
                existing["updated"] = now_iso()
                result = existing
            else:
                if len(self.data["snippets"]) >= MAX_SNIPPETS:
                    raise ValidationError(f"マイコードは最大 {MAX_SNIPPETS} 件までです。")
                result = {
                    "id": "u-" + uuid.uuid4().hex[:12], "origin": "user", "title": snippet.get("title") or "無題",
                    "language": snippet.get("language", "python"), "code": snippet.get("code", ""),
                    "stdin": snippet.get("stdin", ""), "tags": snippet.get("tags", []),
                    "created": now_iso(), "updated": now_iso(),
                }
                self.data["snippets"].append(result)
            self._save()
            return copy.deepcopy(result)

    def delete_snippet(self, sid):
        with self.lock:
            before = len(self.data["snippets"])
            target = [s for s in self.data["snippets"] if s["id"] == sid]
            if not target:
                return False
            self.create_backup("before-delete")
            self.data["snippets"] = [s for s in self.data["snippets"] if s["id"] != sid]
            self._save()
            return len(self.data["snippets"]) < before

    # ---- 学習記録・設定 ---------------------------------------------------
    def record_progress(self, item_id, status, answer=None):
        if not isinstance(item_id, str) or not ID_RE.match(item_id):
            raise ValidationError("item_id の形式が不正です。")
        if status not in PROGRESS_STATUSES:
            raise ValidationError("status の値が不正です。")
        with self.lock:
            entry = self.data["progress"].get(item_id, {"attempts": 0})
            entry["attempts"] = int(entry.get("attempts", 0)) + (0 if status == "viewed" else 1)
            if status != "viewed" or "status" not in entry:
                entry["status"] = status
            if answer is not None:
                entry["last_answer"] = str(answer)[:MAX_CODE]
            entry["updated"] = now_iso()
            self.data["progress"][item_id] = entry
            self._save()
            return dict(entry)

    def update_settings(self, settings):
        if not isinstance(settings, dict) or len(json.dumps(settings)) > 5000:
            raise ValidationError("設定の形式が不正です。")
        with self.lock:
            self.data["settings"].update(settings)
            self._save()
            return dict(self.data["settings"])

    def reset_progress(self):
        with self.lock:
            self.create_backup("before-reset")
            self.data["progress"] = {}
            self._save()

    # ---- エクスポート・インポート -------------------------------------------
    def export(self):
        data = self.snapshot()
        data["exported_at"] = now_iso()
        return data

    def import_data(self, incoming, mode="merge"):
        if mode not in ("merge", "replace"):
            raise ValidationError("mode は merge か replace を指定してください。")
        incoming = validate(incoming)
        with self.lock:
            backup = self.create_backup("before-import")
            if mode == "replace":
                self.data = incoming
            else:
                ids = {s["id"]: s for s in self.data["snippets"]}
                for s in incoming["snippets"]:
                    if s["id"] in ids:
                        if s.get("updated", "") >= ids[s["id"]].get("updated", ""):
                            ids[s["id"]].update(s)
                    else:
                        if len(self.data["snippets"]) >= MAX_SNIPPETS:
                            raise ValidationError(f"マイコードは最大 {MAX_SNIPPETS} 件までです。")
                        self.data["snippets"].append(s)
                for k, v in incoming["progress"].items():
                    cur = self.data["progress"].get(k)
                    if cur is None or v.get("updated", "") >= cur.get("updated", ""):
                        self.data["progress"][k] = v
                self.data["settings"].update(incoming["settings"])
            self._save()
            return {"backup": backup, "snippets": len(self.data["snippets"]),
                    "progress": len(self.data["progress"])}

    # ---- バックアップ -----------------------------------------------------
    def create_backup(self, reason="manual"):
        with self.lock:
            stamp = datetime.now().strftime("%Y%m%d-%H%M%S-%f")
            reason = re.sub(r"[^a-z-]", "", reason.lower())[:30] or "manual"
            name = f"userdata-{stamp}-{reason}.json"
            with open(os.path.join(self.backup_dir, name), "w", encoding="utf-8") as fp:
                json.dump(self.data, fp, ensure_ascii=False, indent=2)
            self._prune_backups()
            return name

    def list_backups(self):
        result = []
        for name in sorted(os.listdir(self.backup_dir), reverse=True):
            if BACKUP_RE.match(name):
                path = os.path.join(self.backup_dir, name)
                result.append({"name": name, "size": os.path.getsize(path)})
        return result

    def restore_backup(self, name):
        if not BACKUP_RE.match(name or ""):
            raise ValidationError("バックアップ名が不正です。")
        path = os.path.join(self.backup_dir, name)
        if not os.path.isfile(path):
            raise ValidationError("指定したバックアップが見つかりません。")
        with open(path, encoding="utf-8") as fp:
            data = validate(json.load(fp))
        with self.lock:
            before = self.create_backup("before-restore")
            self.data = data
            self._save()
            return {"restored": name, "backup": before}

    def _prune_backups(self):
        names = sorted(n for n in os.listdir(self.backup_dir) if BACKUP_RE.match(n))
        for name in names[:-MAX_BACKUPS]:
            try:
                os.remove(os.path.join(self.backup_dir, name))
            except OSError:
                pass


# ---------------------------------------------------------------------------
# 入力検証
# ---------------------------------------------------------------------------

def _validate_snippet(s, partial=False):
    if not isinstance(s, dict):
        raise ValidationError("マイコードの形式が不正です。")
    out = {}
    if "title" in s or not partial:
        title = s.get("title", "")
        if not isinstance(title, str) or len(title) > MAX_TITLE:
            raise ValidationError(f"タイトルは {MAX_TITLE} 文字以内の文字列にしてください。")
        out["title"] = title.strip()
    if "code" in s or not partial:
        code = s.get("code", "")
        if not isinstance(code, str) or len(code) > MAX_CODE:
            raise ValidationError(f"コードは {MAX_CODE} 文字以内にしてください。")
        out["code"] = code
    if "stdin" in s:
        stdin = s.get("stdin") or ""
        if not isinstance(stdin, str) or len(stdin) > MAX_STDIN:
            raise ValidationError(f"標準入力は {MAX_STDIN} 文字以内にしてください。")
        out["stdin"] = stdin
    if "language" in s:
        if s["language"] not in ("python", "java"):
            raise ValidationError("language が不正です。")
        out["language"] = s["language"]
    if "tags" in s:
        tags = s["tags"]
        if not isinstance(tags, list) or len(tags) > 10 or not all(isinstance(t, str) and len(t) <= 20 for t in tags):
            raise ValidationError("タグは20文字以内の文字列を10個までにしてください。")
        out["tags"] = tags
    return out


def validate(data):
    """インポート・読み込みデータの検証。正規化したコピーを返す。"""
    if not isinstance(data, dict):
        raise ValidationError("データの形式が不正です(JSON オブジェクトではありません)。")
    if data.get("schema") != SCHEMA:
        raise ValidationError("このアプリのデータではありません(schema が一致しません)。")
    if not isinstance(data.get("version"), int) or data["version"] > VERSION:
        raise ValidationError("対応していないデータのバージョンです。")
    snippets = data.get("snippets", [])
    if not isinstance(snippets, list) or len(snippets) > MAX_SNIPPETS:
        raise ValidationError("snippets の形式が不正です。")
    clean = empty_data()
    seen = set()
    for s in snippets:
        body = _validate_snippet(s)
        sid = s.get("id")
        if not isinstance(sid, str) or not ID_RE.match(sid) or sid in seen:
            raise ValidationError("snippets に不正または重複した id があります。")
        seen.add(sid)
        clean["snippets"].append({
            "id": sid, "origin": "user", "title": body["title"] or "無題",
            "language": body.get("language", "python"), "code": body["code"], "stdin": body.get("stdin", ""),
            "tags": body.get("tags", []), "created": str(s.get("created", ""))[:40],
            "updated": str(s.get("updated", ""))[:40],
        })
    progress = data.get("progress", {})
    if not isinstance(progress, dict) or len(progress) > 5000:
        raise ValidationError("progress の形式が不正です。")
    for k, v in progress.items():
        if not ID_RE.match(k) or not isinstance(v, dict):
            raise ValidationError("progress の形式が不正です。")
        status = v.get("status")
        if status is not None and status not in PROGRESS_STATUSES:
            raise ValidationError("progress の status が不正です。")
        clean["progress"][k] = {
            "status": status, "attempts": int(v.get("attempts", 0)) if str(v.get("attempts", 0)).isdigit() else 0,
            "updated": str(v.get("updated", ""))[:40],
        }
        if "last_answer" in v:
            clean["progress"][k]["last_answer"] = str(v["last_answer"])[:MAX_CODE]
    settings = data.get("settings", {})
    if not isinstance(settings, dict) or len(json.dumps(settings)) > 5000:
        raise ValidationError("settings の形式が不正です。")
    clean["settings"] = settings
    return clean
