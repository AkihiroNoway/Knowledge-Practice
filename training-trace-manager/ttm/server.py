"""HTTP サーバ(REST API + 静的ファイル配信)。標準ライブラリのみで動作する。"""
from __future__ import annotations

import json
import mimetypes
import re
import sys
import traceback
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable
from urllib.parse import parse_qs, quote, unquote, urlparse

from . import analysis as A
from . import constants as C
from .exporter import build_workbook
from .service import App
from .store import AppError, NotFound, ValidationError, now

STATIC_DIR = Path(__file__).resolve().parent / "static"
MAX_BODY = 20 * 1024 * 1024
CSRF_HEADER = "X-TTM-Request"


class Response:
    def __init__(self, body: bytes, content_type: str, status: int = 200, filename: str | None = None):
        self.body, self.content_type, self.status, self.filename = body, content_type, status, filename


def json_response(data: Any, status: int = 200) -> Response:
    return Response(json.dumps(data, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8", status)


Route = tuple[str, re.Pattern, Callable]


class Api:
    """ルーティングとハンドラ。HTTP 層から独立させ、テストしやすくしている。"""

    def __init__(self, app: App):
        self.app = app
        self.s = app.store
        self.routes: list[Route] = []
        r = self._route
        r("GET", r"/api/meta", self.meta)
        r("GET", r"/api/projects", self.projects)
        r("POST", r"/api/projects", self.create_project)
        r("GET", r"/api/projects/(\d+)", self.project)
        r("PUT", r"/api/projects/(\d+)", self.update_project)
        r("DELETE", r"/api/projects/(\d+)", self.delete_project)
        r("GET", r"/api/projects/(\d+)/items", self.items)
        r("POST", r"/api/projects/(\d+)/items", self.create_item)
        r("GET", r"/api/projects/(\d+)/links", self.links)
        r("POST", r"/api/projects/(\d+)/links", self.create_link)
        r("GET", r"/api/projects/(\d+)/dashboard", self.dashboard)
        r("GET", r"/api/projects/(\d+)/matrix", self.matrix)
        r("GET", r"/api/projects/(\d+)/analysis", self.analysis)
        r("GET", r"/api/projects/(\d+)/impact", self.impact)
        r("GET", r"/api/projects/(\d+)/history", self.history)
        r("GET", r"/api/projects/(\d+)/baselines", self.baselines)
        r("POST", r"/api/projects/(\d+)/baselines", self.create_baseline)
        r("GET", r"/api/baselines/(\d+)/diff", self.baseline_diff)
        r("GET", r"/api/projects/(\d+)/export\.xlsx", self.export_xlsx)
        r("GET", r"/api/projects/(\d+)/export\.json", self.export_project_json)
        r("GET", r"/api/items/(\d+)", self.item)
        r("PUT", r"/api/items/(\d+)", self.update_item)
        r("DELETE", r"/api/items/(\d+)", self.delete_item)
        r("POST", r"/api/items/(\d+)/restore", self.restore_item)
        r("POST", r"/api/items/(\d+)/approval", self.approval)
        r("POST", r"/api/items/bulk-approval", self.bulk_approval)
        r("POST", r"/api/items/(\d+)/revert", self.revert_item)
        r("PUT", r"/api/links/(\d+)", self.update_link)
        r("DELETE", r"/api/links/(\d+)", self.delete_link)
        r("GET", r"/api/export\.json", self.export_all)
        r("POST", r"/api/import", self.import_json)
        r("GET", r"/api/backups", self.backups)
        r("POST", r"/api/backups", self.create_backup)
        r("POST", r"/api/backups/restore", self.restore_backup)
        r("POST", r"/api/samples/reset", self.reset_samples)

    def _route(self, method: str, pattern: str, fn: Callable) -> None:
        self.routes.append((method, re.compile(f"^{pattern}$"), fn))

    def dispatch(self, method: str, path: str, query: dict, body: Any, actor: str) -> Response:
        allowed = False
        for m, pat, fn in self.routes:
            mt = pat.match(path)
            if mt:
                allowed = True
                if m == method:
                    args = [int(a) for a in mt.groups()]
                    return fn(*args, q=query, body=body, actor=actor)
        if allowed:
            return json_response({"error": "このメソッドは使用できません。"}, 405)
        raise NotFound("API が見つかりません。")

    # -------------------------------------------------------------- handlers
    @staticmethod
    def _body(body: Any) -> dict:
        if not isinstance(body, dict):
            raise ValidationError("リクエスト本文は JSON オブジェクトで指定してください。")
        return body

    def meta(self, **_):
        d = C.meta()
        d["rules"] = A.RULES
        d["matrix_presets"] = A.MATRIX_PRESETS
        return json_response(d)

    def projects(self, **_):
        return json_response(self.s.list_projects())

    def project(self, pid, **_):
        return json_response(self.s.get_project(pid))

    def create_project(self, body, actor, **_):
        return json_response(self.s.create_project(self._body(body), actor), 201)

    def update_project(self, pid, body, actor, **_):
        return json_response(self.s.update_project(pid, self._body(body), actor))

    def delete_project(self, pid, q, **_):
        return json_response(self.app.delete_project(pid, (q.get("confirm") or [""])[0]))

    def items(self, pid, q, **_):
        self.s.get_project(pid)
        inc = (q.get("include_deleted") or ["0"])[0] == "1"
        items = self.s.list_items(pid, include_deleted=inc)
        counts: dict[int, int] = {}
        for l in self.s.list_links(pid):
            counts[l["source_id"]] = counts.get(l["source_id"], 0) + 1
            counts[l["target_id"]] = counts.get(l["target_id"], 0) + 1
        for i in items:
            i["link_count"] = counts.get(i["id"], 0)
        return json_response(items)

    def create_item(self, pid, body, actor, **_):
        return json_response(self.s.create_item(pid, self._body(body), actor), 201)

    def item(self, iid, **_):
        item = self.s.get_item(iid)
        links = [l for l in self.s.list_links(item["project_id"], include_deleted_items=True)
                 if iid in (l["source_id"], l["target_id"])]
        related = []
        for l in links:
            other_id = l["target_id"] if l["source_id"] == iid else l["source_id"]
            o = self.s.get_item(other_id)
            related.append({"link_id": l["id"], "kind": l["kind"], "note": l["note"],
                            "direction": "down" if l["source_id"] == iid else "up",
                            "item": {k: o[k] for k in ("id", "uid", "type", "title", "status", "progress", "deleted")}})
        hist = self.s.list_history(item["project_id"], "item", iid, limit=500)
        return json_response({"item": item, "related": related, "history": hist,
                              "link_history": self.s.item_link_history(item)})

    def update_item(self, iid, body, actor, **_):
        b = self._body(body)
        ev = b.pop("expected_version", None)
        return json_response(self.s.update_item(iid, b, actor, expected_version=ev))

    def delete_item(self, iid, actor, q, **_):
        return json_response(self.s.delete_item(iid, actor, (q.get("comment") or [""])[0]))

    def restore_item(self, iid, actor, **_):
        return json_response(self.s.restore_item(iid, actor))

    def approval(self, iid, body, actor, **_):
        b = self._body(body)
        return json_response(self.s.approval(iid, b.get("action", ""), actor, b.get("comment", "")))

    def bulk_approval(self, body, actor, **_):
        b = self._body(body)
        ids = b.get("ids") or []
        if not isinstance(ids, list) or not ids or len(ids) > 500:
            raise ValidationError("対象項目を1〜500件指定してください。")
        done, failed = [], []
        for iid in ids:
            try:
                done.append(self.s.approval(int(iid), b.get("action", ""), actor, b.get("comment", ""))["uid"])
            except AppError as e:
                failed.append({"id": iid, "error": str(e)})
        return json_response({"done": done, "failed": failed})

    def revert_item(self, iid, body, actor, **_):
        b = self._body(body)
        try:
            hid = int(b.get("history_id"))
        except (TypeError, ValueError):
            raise ValidationError("履歴IDを指定してください。") from None
        return json_response(self.s.revert_item(iid, hid, actor))

    def links(self, pid, **_):
        self.s.get_project(pid)
        return json_response(self.s.list_links(pid))

    def create_link(self, pid, body, actor, **_):
        b = self._body(body)
        return json_response(self.s.create_link(pid, b.get("source_id"), b.get("target_id"), b.get("kind"),
                                                b.get("note", ""), actor), 201)

    def update_link(self, lid, body, actor, **_):
        return json_response(self.s.update_link(lid, self._body(body), actor))

    def delete_link(self, lid, actor, **_):
        self.s.delete_link(lid, actor)
        return json_response({"deleted": lid})

    def _graph(self, pid):
        p = self.s.get_project(pid)
        return p, self.s.list_items(pid), self.s.list_links(pid)

    def dashboard(self, pid, **_):
        p, items, links = self._graph(pid)
        d = A.dashboard(items, links, p)
        d["recent_history"] = self.s.list_history(pid, limit=10)
        return json_response(d)

    def matrix(self, pid, q, **_):
        p, items, links = self._graph(pid)
        g = A.Graph(items, links)
        preset = (q.get("preset") or [""])[0]
        if preset:
            if preset not in A.MATRIX_PRESETS:
                raise ValidationError("対応表の種類が不正です。")
            return json_response(A.preset_matrix(g, preset))
        rows = [t for t in (q.get("rows") or [""])[0].split(",") if t]
        cols = [t for t in (q.get("cols") or [""])[0].split(",") if t]
        if not rows or not cols or any(t not in C.TYPE_MAP for t in rows + cols):
            raise ValidationError("行・列の種別を正しく指定してください。")
        indirect = (q.get("indirect") or ["1"])[0] == "1"
        via = ["TR", "OBJ", "CUR", "MAT", "EX"] if indirect else []
        m = A.matrix(g, rows, cols, via)
        m.update({"key": "custom", "title": "カスタム対応表",
                  "legend": "● 直接関連" + (" / ○ 間接(上流→下流の単調な経路で追跡)" if indirect else "")})
        return json_response(m)

    def analysis(self, pid, **_):
        p, items, links = self._graph(pid)
        return json_response(A.analyze(items, links, p))

    def impact(self, pid, q, **_):
        p, items, links = self._graph(pid)
        try:
            iid = int((q.get("item_id") or [""])[0])
        except ValueError:
            raise ValidationError("項目を指定してください。") from None
        g = A.Graph(items, links)
        if iid not in g.items:
            raise NotFound("指定された項目が見つからないか、削除済みです。")
        return json_response(A.impact(g, iid))

    def history(self, pid, q, **_):
        self.s.get_project(pid)
        limit = int((q.get("limit") or ["300"])[0])
        offset = int((q.get("offset") or ["0"])[0])
        return json_response({"total": self.s.count_history(pid),
                              "rows": self.s.list_history(pid, limit=limit, offset=offset)})

    def baselines(self, pid, **_):
        self.s.get_project(pid)
        return json_response(self.s.list_baselines(pid))

    def create_baseline(self, pid, body, actor, **_):
        b = self._body(body)
        return json_response(self.s.create_baseline(pid, b.get("name", ""), b.get("note", ""), actor), 201)

    def baseline_diff(self, bid, q, **_):
        other = (q.get("other") or [""])[0]
        return json_response(self.s.diff_baseline(bid, int(other) if other else None))

    def export_xlsx(self, pid, **_):
        data, name = build_workbook(self.s, pid)
        return Response(data, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", filename=name)

    def export_project_json(self, pid, **_):
        d = self.s.export_project(pid)
        prefix = "SAMPLE_" if d["project"]["is_sample"] else ""
        stamp = now()[:19].replace(":", "").replace("-", "").replace("T", "_")
        return Response(json.dumps(d, ensure_ascii=False, indent=1).encode("utf-8"), "application/json; charset=utf-8",
                        filename=f"{prefix}{d['project']['code']}_{stamp}.json")

    def export_all(self, **_):
        stamp = now()[:19].replace(":", "").replace("-", "").replace("T", "_")
        return Response(json.dumps(self.app.export_all(), ensure_ascii=False, indent=1).encode("utf-8"),
                        "application/json; charset=utf-8", filename=f"ttm_all_{stamp}.json")

    def import_json(self, body, actor, q, **_):
        mode = (q.get("mode") or ["add"])[0]
        code = (q.get("code") or [""])[0] or None
        return json_response(self.app.import_json(self._body(body), actor, mode, code), 201)

    def backups(self, **_):
        return json_response(self.app.list_backups())

    def create_backup(self, **_):
        return json_response(self.app.create_backup("manual"), 201)

    def restore_backup(self, body, **_):
        return json_response(self.app.restore_backup(self._body(body).get("name", "")))

    def reset_samples(self, actor, **_):
        return json_response(self.app.reset_samples(actor))


def make_handler(api: Api, allowed_hosts: set[str] | None):
    class Handler(BaseHTTPRequestHandler):
        server_version = "TTM/" + C.APP_VERSION
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt, *args):  # アクセスログは簡潔に
            if getattr(self.server, "quiet", False):
                return
            sys.stderr.write("[%s] %s\n" % (self.log_date_time_string(), fmt % args))

        def _send(self, resp: Response) -> None:
            self.send_response(resp.status)
            self.send_header("Content-Type", resp.content_type)
            self.send_header("Content-Length", str(len(resp.body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("X-Frame-Options", "DENY")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Content-Security-Policy",
                             "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; "
                             "object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
            if resp.filename:
                ascii_name = re.sub(r"[^A-Za-z0-9._-]", "_", resp.filename)
                self.send_header("Content-Disposition",
                                 f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(resp.filename)}")
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(resp.body)

        def _error(self, status: int, msg: str) -> None:
            self._send(json_response({"error": msg}, status))

        def _host_ok(self) -> bool:
            if allowed_hosts is None:
                return True
            host = (self.headers.get("Host") or "").lower()
            host = re.sub(r":\d+$", "", host)
            return host in allowed_hosts

        def _handle(self, method: str) -> None:
            if not self._host_ok():
                self._error(403, "許可されていないホスト名です。")
                return
            url = urlparse(self.path)
            path = url.path
            if not path.startswith("/api/"):
                if method not in ("GET", "HEAD"):
                    self._error(405, "このメソッドは使用できません。")
                    return
                self._static(path)
                return
            if method in ("POST", "PUT", "DELETE") and self.headers.get(CSRF_HEADER) != "1":
                self._error(403, "不正なリクエストです(CSRF対策ヘッダーがありません)。")
                return
            body = None
            length = int(self.headers.get("Content-Length") or 0)
            if length > MAX_BODY:
                self._error(413, "リクエストが大きすぎます(上限20MB)。")
                return
            if length:
                raw = self.rfile.read(length)
                try:
                    body = json.loads(raw.decode("utf-8"))
                except (UnicodeDecodeError, json.JSONDecodeError):
                    self._error(400, "JSON の形式が不正です。")
                    return
            actor = unquote(self.headers.get("X-TTM-Actor") or "").strip()[:100]
            try:
                resp = api.dispatch(method, path, parse_qs(url.query), body, actor)
            except AppError as e:
                self._error(e.status, str(e))
                return
            except Exception:  # 想定外の例外は詳細をログに出し、利用者には簡潔に返す
                traceback.print_exc()
                self._error(500, "サーバ内部でエラーが発生しました。ログを確認してください。")
                return
            self._send(resp)

        def _static(self, path: str) -> None:
            if path in ("/", ""):
                path = "/index.html"
            target = (STATIC_DIR / unquote(path).lstrip("/")).resolve()
            if STATIC_DIR not in target.parents or not target.is_file():
                self._error(404, "ファイルが見つかりません。")
                return
            ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
            if ctype.startswith("text/") or ctype in ("application/javascript",):
                ctype += "; charset=utf-8"
            self._send(Response(target.read_bytes(), ctype))

        def do_GET(self):
            self._handle("GET")

        def do_HEAD(self):
            self._handle("HEAD")

        def do_POST(self):
            self._handle("POST")

        def do_PUT(self):
            self._handle("PUT")

        def do_DELETE(self):
            self._handle("DELETE")

    return Handler


def make_server(app: App, host: str = "127.0.0.1", port: int = 8765, quiet: bool = False) -> ThreadingHTTPServer:
    allowed = {"localhost", "127.0.0.1", "[::1]"}
    if host not in ("127.0.0.1", "localhost", "::1"):
        allowed = None  # 明示的に外部公開した場合はホスト名検査を行わない(README 参照)
    mimetypes.add_type("application/javascript", ".js")
    mimetypes.add_type("text/css", ".css")
    srv = ThreadingHTTPServer((host, port), make_handler(Api(app), allowed))
    srv.daemon_threads = True
    srv.quiet = quiet  # type: ignore[attr-defined]
    return srv
