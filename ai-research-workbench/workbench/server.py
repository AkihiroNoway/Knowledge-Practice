"""HTTP サーバー(標準ライブラリ http.server)と REST API。"""
import datetime as _dt
import hashlib
import json
import logging
import mimetypes
import os
import re
import traceback
import urllib.parse
import uuid
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from . import __version__
from . import ai as ai_mod
from . import backup as backup_mod
from .checks import conflict_candidates, run_checks
from .db import Database, NotFound, ValidationError, now_iso
from .linkcheck import check_many
from .report import DEFAULT_OPTIONS, build_markdown
from .schema import ENTITIES, ENTITY_ORDER, public_schema

log = logging.getLogger("workbench")

MAX_JSON_BYTES = 30 * 1024 * 1024
MAX_PDF_BYTES = 50 * 1024 * 1024
ALLOWED_HOSTS = {"127.0.0.1", "localhost", "[::1]"}


class App:
    def __init__(self, data_dir, static_dir, samples_path=None, load_samples=True, env_file=None):
        self.data_dir = os.path.abspath(data_dir)
        self.static_dir = os.path.abspath(static_dir)
        self.samples_path = samples_path
        self.files_dir = os.path.join(self.data_dir, "files")
        self.backup_dir = os.path.join(self.data_dir, "backups")
        self.export_dir = os.path.join(self.data_dir, "exports")
        for d in (self.data_dir, self.files_dir, self.backup_dir, self.export_dir):
            os.makedirs(d, exist_ok=True)
        if env_file:
            ai_mod.load_env_file(env_file)
        self.db = Database(os.path.join(self.data_dir, "workbench.db"))
        self.extra_hosts = set()
        if not self.db.get_meta("initialized"):
            if load_samples and samples_path and os.path.isfile(samples_path):
                self.load_samples()
            self.db.set_meta("initialized", now_iso())
        else:
            self.startup_backup()

    def startup_backup(self):
        """起動時に1日1回、自動バックアップを作成する(削除はしない)。"""
        today = _dt.date.today().strftime("%Y%m%d")
        if self.db.get_meta("last_startup_backup") == today:
            return None
        info = backup_mod.create_backup(self.db, self.backup_dir, "startup")
        self.db.set_meta("last_startup_backup", today)
        return info

    def load_samples(self):
        with open(self.samples_path, encoding="utf-8") as fh:
            data = json.load(fh)
        return backup_mod.import_data(self.db, data, self.files_dir, force_sample=True)

    def close(self):
        self.db.close()


class HttpError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


def make_handler(app):
    class Handler(BaseHTTPRequestHandler):
        server_version = "AIResearchWorkbench/" + __version__
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt, *args):  # 標準エラーへの冗長出力を抑制
            log.debug("%s - %s", self.address_string(), fmt % args)

        # -------------------------------------------------- 共通
        def _send(self, status, body, content_type="application/json; charset=utf-8", headers=None):
            if isinstance(body, (dict, list)):
                body = json.dumps(body, ensure_ascii=False).encode("utf-8")
            elif isinstance(body, str):
                body = body.encode("utf-8")
            if int(self.headers.get("Content-Length") or 0) > 0 and not getattr(self, "_body_read", False):
                # 本文を読まずに応答する場合、残った本文が次の要求と誤認されないよう接続を閉じる
                self.close_connection = True
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("X-Frame-Options", "DENY")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Content-Security-Policy",
                             "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; "
                             "object-src 'self'; frame-src 'self'; frame-ancestors 'none'")
            for k, v in (headers or {}).items():
                self.send_header(k, v)
            if self.close_connection:
                self.send_header("Connection", "close")
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

        def _check_host(self):
            host = (self.headers.get("Host") or "").rsplit(":", 1)[0]
            if host.startswith("["):
                host = self.headers.get("Host").split("]")[0] + "]"
            if host not in ALLOWED_HOSTS and host not in app.extra_hosts:
                raise HttpError(403, "許可されていないホスト名です")

        def _read_body(self, limit):
            length = int(self.headers.get("Content-Length") or 0)
            if length > limit:
                raise HttpError(413, f"データが大きすぎます(上限 {limit // (1024 * 1024)}MB)")
            self._body_read = True
            return self.rfile.read(length) if length else b""

        def _json_body(self):
            raw = self._read_body(MAX_JSON_BYTES)
            if not raw:
                return {}
            try:
                data = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                raise HttpError(400, "JSON を解釈できません")
            if not isinstance(data, dict):
                raise HttpError(400, "JSON オブジェクトを送信してください")
            return data

        def _dispatch(self, method):
            self._body_read = False  # 持続接続では同じインスタンスが複数の要求を処理するため毎回初期化
            try:
                self._check_host()
                parsed = urllib.parse.urlparse(self.path)
                path = parsed.path
                query = {k: v[-1] for k, v in urllib.parse.parse_qs(parsed.query).items()}
                if path.startswith("/api/"):
                    if method not in ("GET", "HEAD") and self.headers.get("X-Workbench") != "1":
                        raise HttpError(403, "不正なリクエストです(X-Workbench ヘッダーが必要)")
                    return self._api(method, path[5:].strip("/").split("/"), query)
                if method not in ("GET", "HEAD"):
                    raise HttpError(405, "許可されていないメソッドです")
                return self._static(path)
            except HttpError as e:
                self._send(e.status, {"error": e.message})
            except ValidationError as e:
                self._send(422, {"error": str(e), "errors": e.errors})
            except NotFound as e:
                self._send(404, {"error": str(e)})
            except Exception:  # noqa: BLE001
                log.error("Unhandled error\n%s", traceback.format_exc())
                self._send(500, {"error": "内部エラーが発生しました。ログを確認してください"})

        def do_GET(self):
            self._dispatch("GET")

        def do_HEAD(self):
            self._dispatch("HEAD")

        def do_POST(self):
            self._dispatch("POST")

        def do_PATCH(self):
            self._dispatch("PATCH")

        def do_PUT(self):
            self._dispatch("PATCH")

        def do_DELETE(self):
            self._dispatch("DELETE")

        # -------------------------------------------------- 静的ファイル
        def _static(self, path):
            if path in ("/", "/index.html"):
                path = "/index.html"
            rel = os.path.normpath(urllib.parse.unquote(path).lstrip("/"))
            full = os.path.abspath(os.path.join(app.static_dir, rel))
            if not full.startswith(app.static_dir + os.sep) or not os.path.isfile(full):
                raise HttpError(404, "見つかりません")
            ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
            if ctype.startswith("text/") or ctype in ("application/javascript",):
                ctype += "; charset=utf-8"
            with open(full, "rb") as fh:
                self._send(200, fh.read(), ctype)

        # -------------------------------------------------- API
        def _api(self, method, parts, query):
            db = app.db
            n = len(parts)
            head = parts[0] if parts else ""

            if head == "schema" and method == "GET":
                return self._send(200, public_schema())

            if head == "status" and method == "GET":
                projects = db.list("projects")
                return self._send(200, {
                    "version": __version__, "data_dir": app.data_dir,
                    "projects": len(projects), "sample_projects": sum(1 for p in projects if p.get("is_sample")),
                    "ai": ai_mod.provider_status(), "time": now_iso(),
                })

            if head == "projects":
                if n == 1:
                    if method == "GET":
                        items = []
                        for p in db.list("projects"):
                            p["counts"] = db.project_counts(p["id"])
                            items.append(p)
                        return self._send(200, items)
                    if method == "POST":
                        return self._send(201, db.create("projects", self._json_body()))
                pid = self._int(parts[1])
                if n == 2:
                    if method == "GET":
                        bundle = db.project_bundle(pid)
                        bundle["files"] = db.list_files(pid)
                        return self._send(200, bundle)
                    if method == "PATCH":
                        return self._send(200, db.update("projects", pid, self._json_body()))
                    if method == "DELETE":
                        return self._send(200, db.soft_delete("projects", pid))
                db.get("projects", pid)
                sub = parts[2]
                if n == 3 and sub in ENTITIES and sub != "projects":
                    if method == "GET":
                        return self._send(200, db.list(sub, project_id=pid))
                    if method == "POST":
                        return self._send(201, db.create(sub, self._json_body(), project_id=pid))
                if n == 3 and sub == "checks" and method == "GET":
                    return self._send(200, run_checks(db.project_bundle(pid)))
                if n == 3 and sub == "conflict-candidates" and method == "GET":
                    return self._send(200, conflict_candidates(db.project_bundle(pid)))
                if n == 3 and sub == "linkcheck" and method == "POST":
                    return self._send(200, self._linkcheck(pid, self._json_body()))
                if n == 3 and sub == "report" and method in ("GET", "POST"):
                    if method == "POST":
                        opts = self._json_body()
                    else:
                        opts = {k: query[k] == "1" for k in DEFAULT_OPTIONS if k in query}
                    md = build_markdown(db.project_bundle(pid), opts)
                    if query.get("download") == "1" or opts.get("save"):
                        fname = self._report_filename(db.get("projects", pid))
                        with open(os.path.join(app.export_dir, fname), "w", encoding="utf-8") as fh:
                            fh.write(md)
                        if query.get("download") == "1":
                            return self._send(200, md, "text/markdown; charset=utf-8", self._attachment(fname))
                        return self._send(200, {"markdown": md, "saved_as": os.path.join(app.export_dir, fname)})
                    return self._send(200, {"markdown": md})
                if n == 3 and sub == "files" and method == "POST":
                    return self._send(201, self._upload_pdf(pid))
                if n == 3 and sub == "trash" and method == "GET":
                    return self._send(200, db.trash(pid))
                if n == 3 and sub == "search" and method == "GET":
                    return self._send(200, self._search(pid, query.get("q", "")))
                raise HttpError(404, "API が見つかりません")

            if head == "files" and n == 2 and method in ("GET", "HEAD"):
                fid = parts[1]
                if not re.match(r"^[0-9a-f]{32}$", fid):
                    raise HttpError(404, "見つかりません")
                meta = db.get_file(fid)
                fpath = os.path.join(app.files_dir, f"{fid}.pdf")
                if not os.path.isfile(fpath):
                    raise HttpError(404, "ファイル本体が見つかりません")
                with open(fpath, "rb") as fh:
                    disp = "inline; filename*=UTF-8''" + urllib.parse.quote(meta["original_name"])
                    return self._send(200, fh.read(), "application/pdf", {"Content-Disposition": disp})

            if head == "ai":
                if n == 2 and parts[1] == "status" and method == "GET":
                    return self._send(200, ai_mod.provider_status())
                if n == 2 and parts[1] == "run" and method == "POST":
                    return self._send(201, self._ai_run(self._json_body()))
                if n == 3 and parts[1] == "analysis" and method == "GET":
                    cid = self._int(parts[2])
                    comp = db.get("ai_comparisons", cid)
                    responses = [r for r in db.list("ai_responses", project_id=comp["project_id"]) if r["comparison_id"] == cid]
                    urls = [s["url"] for s in db.list("sources", project_id=comp["project_id"]) if s.get("url")]
                    return self._send(200, ai_mod.analyze_responses(responses, urls))
                raise HttpError(404, "API が見つかりません")

            if head == "export" and method == "GET":
                ids = None
                if query.get("project_id"):
                    ids = [self._int(query["project_id"])]
                data = backup_mod.export_data(
                    db, app.files_dir, project_ids=ids,
                    include_samples=query.get("include_samples", "1") == "1",
                    include_files=query.get("include_files") == "1",
                )
                fname = f"workbench_export_{_dt.datetime.now().strftime('%Y%m%d_%H%M%S')}.json"
                return self._send(200, json.dumps(data, ensure_ascii=False, indent=1),
                                  "application/json; charset=utf-8", self._attachment(fname))

            if head == "import" and method == "POST":
                data = self._json_body()
                safety = backup_mod.create_backup(db, app.backup_dir, "before-import")
                ids = backup_mod.import_data(db, data, app.files_dir,
                                             force_sample=None if query.get("as_sample") is None else query["as_sample"] == "1")
                return self._send(201, {"created_project_ids": ids, "safety_backup": safety["name"]})

            if head == "backups":
                if n == 1 and method == "GET":
                    return self._send(200, backup_mod.list_backups(app.backup_dir))
                if n == 1 and method == "POST":
                    return self._send(201, backup_mod.create_backup(db, app.backup_dir, "manual"))
                if n == 2 and parts[1] == "restore" and method == "POST":
                    return self._send(200, backup_mod.restore_backup(db, app.backup_dir, self._json_body().get("name")))
                raise HttpError(404, "API が見つかりません")

            if head == "trash" and method == "GET":
                return self._send(200, db.trash())

            if head == "samples" and n == 2 and method == "POST":
                if parts[1] == "load":
                    if not app.samples_path or not os.path.isfile(app.samples_path):
                        raise HttpError(404, "サンプルデータファイルがありません")
                    return self._send(201, {"created_project_ids": app.load_samples()})
                if parts[1] == "remove":
                    safety = backup_mod.create_backup(db, app.backup_dir, "before-sample-remove")
                    removed = []
                    for p in db.list("projects"):
                        if p.get("is_sample"):
                            db.soft_delete("projects", p["id"])
                            removed.append(p["id"])
                    return self._send(200, {"removed_project_ids": removed, "safety_backup": safety["name"]})

            # 個別レコード: /api/{entity}/{id}[/restore]
            if head in ENTITIES and n in (2, 3):
                rid = self._int(parts[1])
                if n == 2:
                    if method == "GET":
                        return self._send(200, db.get(head, rid))
                    if method == "PATCH":
                        return self._send(200, db.update(head, rid, self._json_body()))
                    if method == "DELETE":
                        return self._send(200, db.soft_delete(head, rid))
                if n == 3 and parts[2] == "restore" and method == "POST":
                    return self._send(200, db.restore(head, rid))
            raise HttpError(404, "API が見つかりません")

        # -------------------------------------------------- 補助
        @staticmethod
        def _int(value):
            try:
                v = int(value)
                if v < 1:
                    raise ValueError
                return v
            except (TypeError, ValueError):
                raise HttpError(400, "ID が不正です") from None

        @staticmethod
        def _attachment(fname):
            return {"Content-Disposition": "attachment; filename*=UTF-8''" + urllib.parse.quote(fname)}

        @staticmethod
        def _report_filename(project):
            safe = re.sub(r'[\\/:*?"<>|\s]+', "_", project["title"])[:60]
            return f"report_{safe}_{_dt.datetime.now().strftime('%Y%m%d_%H%M%S')}.md"

        def _linkcheck(self, pid, body):
            db = app.db
            sources = [s for s in db.list("sources", project_id=pid) if s.get("url")]
            ids = body.get("source_ids")
            if ids:
                try:
                    ids = {int(i) for i in ids}
                except (TypeError, ValueError):
                    raise HttpError(400, "source_ids が不正です") from None
                sources = [s for s in sources if s["id"] in ids]
            try:
                timeout = float(body.get("timeout", 8))
            except (TypeError, ValueError):
                raise HttpError(400, "timeout は数値で指定してください") from None
            timeout = min(max(timeout, 1.0), 30.0)
            results = check_many([s["url"] for s in sources], timeout=timeout)
            ts = now_iso()
            out = []
            for s in sources:
                status, detail = results[s["url"]]
                db.update("sources", s["id"], {"link_status": status, "link_detail": detail, "link_checked_at": ts})
                out.append({"id": s["id"], "title": s["title"], "url": s["url"], "status": status, "detail": detail})
            summary = {}
            for r in out:
                summary[r["status"]] = summary.get(r["status"], 0) + 1
            return {"checked": len(out), "summary": summary, "results": out}

        def _upload_pdf(self, pid):
            raw = self._read_body(MAX_PDF_BYTES)
            if not raw:
                raise HttpError(400, "ファイルが空です")
            if not raw.startswith(b"%PDF-"):
                raise HttpError(415, "PDF ファイルではありません(先頭が %PDF- ではありません)")
            name = urllib.parse.unquote(self.headers.get("X-File-Name") or "document.pdf")
            name = re.sub(r"[\x00-\x1f\\/]", "_", os.path.basename(name))[:200] or "document.pdf"
            fid = uuid.uuid4().hex
            with open(os.path.join(app.files_dir, f"{fid}.pdf"), "wb") as fh:
                fh.write(raw)
            sha = hashlib.sha256(raw).hexdigest()
            app.db.add_file(fid, pid, name, len(raw), sha, "application/pdf")
            dup = [f for f in app.db.list_files(pid) if f["sha256"] == sha and f["id"] != fid]
            return {"file_id": fid, "file_name": name, "size": len(raw), "sha256": sha,
                    "duplicate_of": [f["id"] for f in dup]}

        def _ai_run(self, body):
            db = app.db
            cid = self._int(body.get("comparison_id"))
            provider = body.get("provider")
            comp = db.get("ai_comparisons", cid)
            try:
                model, text = ai_mod.call_provider(provider, comp["prompt"])
            except ai_mod.AIError as e:
                raise HttpError(502, str(e)) from None
            return db.create("ai_responses", {
                "comparison_id": cid, "provider": provider, "model": model, "response": text,
                "obtained_at": _dt.date.today().isoformat(), "method": "API",
            }, project_id=comp["project_id"])

        def _search(self, pid, q):
            q = (q or "").strip().lower()
            if not q:
                return []
            terms = q.split()
            hits = []
            for name in ENTITY_ORDER[1:]:
                text_fields = [f["name"] for f in ENTITIES[name]["fields"] if f["type"] in ("text", "longtext", "url", "enum")]
                for row in app.db.list(name, project_id=pid):
                    hay = " ".join(str(row.get(f) or "") for f in text_fields).lower()
                    if all(t in hay for t in terms):
                        tf = ENTITIES[name]["title_field"]
                        hits.append({"entity": name, "entity_label": ENTITIES[name]["label"], "id": row["id"],
                                     "title": str(row.get(tf) or "")[:140]})
                        if len(hits) >= 200:
                            return hits
            return hits

    return Handler


def make_server(app, host="127.0.0.1", port=8765):
    if host not in ("127.0.0.1", "localhost", "::1"):
        app.extra_hosts.add(host)
    server = ThreadingHTTPServer((host, port), make_handler(app))
    server.daemon_threads = True
    return server
