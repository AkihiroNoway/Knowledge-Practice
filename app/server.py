"""HTTP サーバー(標準ライブラリ http.server)。

API: /api/v1/...  静的ファイル: /static/...  画面: /
セキュリティ:
- 既定で 127.0.0.1 のみで待ち受ける。
- Host ヘッダーを検証し、DNS リバインディングを防ぐ。
- 更新系リクエストには X-KC-Client ヘッダーを必須とし、他サイトからのフォーム送信(CSRF)を防ぐ。
- CSP 等のセキュリティヘッダーを付与する。
"""
from __future__ import annotations

import json
import mimetypes
import re
import sys
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

from . import config as cfgmod
from .core import App
from .resource import Conflict, NotFound, ValidationError

MAX_BODY = 5 * 1024 * 1024
MAX_IMPORT_BODY = 50 * 1024 * 1024

SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": (
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
        "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    ),
}


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str, fields: dict | None = None):
        super().__init__(message)
        self.status, self.code, self.message, self.fields = status, code, message, fields


def make_handler(app: App):
    allowed_hosts = {"127.0.0.1", "localhost", "[::1]"} | set(app.config.allowed_hosts)

    class Handler(BaseHTTPRequestHandler):
        server_version = "KnowledgeCockpit/" + cfgmod.APP_VERSION
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt, *args):  # 標準エラーへ簡潔に出力
            if getattr(self.server, "quiet", False):
                return
            sys.stderr.write("[%s] %s\n" % (self.log_date_time_string(), fmt % args))

        # ------------------------------------------------ 応答
        def _send(self, status: int, body: bytes, content_type: str, extra: dict | None = None):
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            for k, v in SECURITY_HEADERS.items():
                self.send_header(k, v)
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            if self.close_connection:
                self.send_header("Connection", "close")
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

        def _json(self, status: int, data, extra: dict | None = None):
            body = json.dumps(data, ensure_ascii=False).encode("utf-8")
            self._send(status, body, "application/json; charset=utf-8", extra)

        def _error(self, err: ApiError):
            payload = {"error": {"code": err.code, "message": err.message}}
            if err.fields:
                payload["error"]["fields"] = err.fields
            self._json(err.status, payload)

        # ------------------------------------------------ 入力
        def _check_host(self):
            host = (self.headers.get("Host") or "").strip()
            name = host.rsplit(":", 1)[0] if not host.startswith("[") else host.split("]")[0] + "]"
            if name not in allowed_hosts:
                raise ApiError(403, "forbidden_host", "許可されていないホスト名でのアクセスです。")

        def _body(self, limit: int = MAX_BODY):
            length = self.headers.get("Content-Length")
            if length is None:
                return {}
            try:
                n = int(length)
            except ValueError:
                raise ApiError(400, "bad_request", "Content-Length が不正です。")
            if n > limit:
                self.close_connection = True  # 未読の本文が残るため接続を閉じる
                raise ApiError(413, "too_large", f"送信データが大きすぎます(上限 {limit // 1024 // 1024}MB)。")
            raw = self.rfile.read(n) if n else b""
            if not raw:
                return {}
            try:
                return json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                raise ApiError(400, "invalid_json", "JSON の形式が不正です。")

        # ------------------------------------------------ ルーティング
        def do_GET(self):
            self._dispatch("GET")

        def do_HEAD(self):
            self._dispatch("GET")

        def do_POST(self):
            self._dispatch("POST")

        def do_PATCH(self):
            self._dispatch("PATCH")

        def do_PUT(self):
            self._dispatch("PATCH")

        def do_DELETE(self):
            self._dispatch("DELETE")

        def _dispatch(self, method: str):
            try:
                self._check_host()
                raw_path = self.path
                try:  # 非ASCII文字がエンコードされずに届いた場合(latin-1 解釈)を UTF-8 に戻す
                    raw_path = raw_path.encode("latin-1").decode("utf-8")
                except (UnicodeEncodeError, UnicodeDecodeError):
                    pass
                url = urlparse(raw_path)
                path = unquote(url.path)
                params = {k: v[-1] for k, v in parse_qs(url.query, keep_blank_values=True).items()}
                if path.startswith("/api/"):
                    if method != "GET" and not self.headers.get("X-KC-Client"):
                        raise ApiError(403, "csrf", "X-KC-Client ヘッダーが必要です。")
                    self._api(method, path, params)
                elif method == "GET":
                    self._static(path)
                else:
                    raise ApiError(405, "method_not_allowed", "許可されていないメソッドです。")
            except ApiError as err:
                self._error(err)
            except ValidationError as err:
                self._error(ApiError(400, "validation", err.message, err.fields))
            except NotFound as err:
                self._error(ApiError(404, "not_found", str(err)))
            except Conflict as err:
                self._error(ApiError(409, "conflict", str(err)))
            except (BrokenPipeError, ConnectionResetError):
                pass
            except Exception:  # 想定外の例外は詳細をログに出し、利用者には概要のみ返す
                traceback.print_exc()
                try:
                    self._error(ApiError(500, "internal", "サーバー内部でエラーが発生しました。ログを確認してください。"))
                except Exception:
                    pass

        def _static(self, path: str):
            if path in ("/", "/index.html"):
                file = cfgmod.STATIC_DIR / "index.html"
            elif path.startswith("/static/"):
                rel = path[len("/static/"):]
                file = (cfgmod.STATIC_DIR / rel).resolve()
                if cfgmod.STATIC_DIR.resolve() not in file.parents:
                    raise ApiError(404, "not_found", "ファイルが見つかりません。")
            elif path == "/favicon.ico":
                self._send(204, b"", "image/x-icon")
                return
            else:
                raise ApiError(404, "not_found", "ページが見つかりません。")
            if not file.is_file():
                raise ApiError(404, "not_found", "ファイルが見つかりません。")
            ctype = mimetypes.guess_type(str(file))[0] or "application/octet-stream"
            if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
                ctype += "; charset=utf-8"
            if file.suffix == ".js":
                ctype = "text/javascript; charset=utf-8"
            self._send(200, file.read_bytes(), ctype)

        def _api(self, method: str, path: str, params: dict):
            parts = [p for p in path.split("/") if p][2:]  # /api/v1/... の後ろ
            if not path.startswith("/api/v1/"):
                raise ApiError(404, "not_found", "API の版が不正です(/api/v1/ を使用してください)。")
            if not parts:
                raise ApiError(404, "not_found", "API が見つかりません。")
            head = parts[0]

            if head == "health" and method == "GET":
                return self._json(200, {"status": "ok", "version": cfgmod.APP_VERSION})
            if head == "meta" and method == "GET":
                return self._json(200, app.meta())
            if head == "dashboard" and method == "GET":
                return self._json(200, app.dashboard())
            if head == "search" and method == "GET":
                return self._json(200, {"items": app.search(params.get("q", ""))})
            if head == "reviews-summary" and method == "GET":
                return self._json(200, app.review_summary(params.get("period", ""), params.get("start", "")))
            if head == "ai":
                if len(parts) == 2 and parts[1] == "status" and method == "GET":
                    return self._json(200, app.ai.status())
                if len(parts) == 2 and parts[1] == "assist" and method == "POST":
                    return self._json(200, app.ai_assist(self._body()))
            if head == "export" and method == "GET":
                include_sample = params.get("include_sample") in ("1", "true")
                fmt = params.get("format", "json")
                if fmt == "csv":
                    resource = params.get("resource", "")
                    text = app.export_csv(resource, include_sample=params.get("include_sample", "1") in ("1", "true"))
                    return self._send(200, text.encode("utf-8"), "text/csv; charset=utf-8",
                                      {"Content-Disposition": f'attachment; filename="kc-{resource}.csv"'})
                data = app.export(include_sample=include_sample)
                stamp = data["exported_at"][:19].replace(":", "").replace("-", "").replace("T", "-")
                return self._json(200, data, {"Content-Disposition": f'attachment; filename="kc-export-{stamp}.json"'})
            if head == "import" and method == "POST":
                return self._json(200, app.import_json(self._body(MAX_IMPORT_BODY)))
            if head == "samples":
                if method == "POST":
                    return self._json(200, app.load_samples())
                if method == "DELETE":
                    return self._json(200, app.remove_samples())
            if head == "backups":
                if len(parts) == 1 and method == "GET":
                    return self._json(200, {"items": app.backups(), "dir": str(app.config.backup_dir)})
                if len(parts) == 1 and method == "POST":
                    return self._json(201, app.create_backup())
                if len(parts) == 3 and parts[2] == "restore" and method == "POST":
                    try:
                        return self._json(200, app.restore_backup(parts[1]))
                    except FileNotFoundError:
                        raise ApiError(404, "not_found", "バックアップが見つかりません。")
                    except ValueError as exc:
                        raise ApiError(400, "invalid_backup", str(exc))
                if len(parts) == 3 and parts[2] == "download" and method == "GET":
                    try:
                        p: Path = app.backup_path(parts[1])
                    except (FileNotFoundError, ValueError):
                        raise ApiError(404, "not_found", "バックアップが見つかりません。")
                    return self._send(200, p.read_bytes(), "application/vnd.sqlite3",
                                      {"Content-Disposition": f'attachment; filename="{p.name}"'})

            # ---- 汎用リソース: /api/v1/r/<resource>[/<id>[/restore]]
            if head == "r" and len(parts) >= 2:
                resource = parts[1]
                app.registry.get(resource)
                if len(parts) == 2:
                    if method == "GET":
                        return self._json(200, app.list(resource, params))
                    if method == "POST":
                        return self._json(201, app.create(resource, self._body()))
                else:
                    if not re.fullmatch(r"\d{1,12}", parts[2]):
                        raise ApiError(400, "bad_request", "ID が不正です。")
                    rid = int(parts[2])
                    if len(parts) == 3:
                        if method == "GET":
                            return self._json(200, app.get(resource, rid))
                        if method == "PATCH":
                            return self._json(200, app.update(resource, rid, self._body()))
                        if method == "DELETE":
                            if params.get("purge") in ("1", "true"):
                                app.purge(resource, rid)
                                return self._json(200, {"purged": True})
                            return self._json(200, app.delete(resource, rid))
                    if len(parts) == 4 and parts[3] == "restore" and method == "POST":
                        return self._json(200, app.restore(resource, rid))
            raise ApiError(404, "not_found", "API が見つかりません。")

    return Handler


def make_server(app: App, host: str | None = None, port: int | None = None, quiet: bool = False):
    server = ThreadingHTTPServer((host or app.config.host, app.config.port if port is None else port),
                                 make_handler(app))
    server.daemon_threads = True
    server.quiet = quiet
    return server

