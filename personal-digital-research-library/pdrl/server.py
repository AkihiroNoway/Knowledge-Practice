"""ローカル専用HTTPサーバー (Python標準ライブラリのみ)。

安全対策:
- 既定で 127.0.0.1 にのみ待ち受け (LAN・インターネットに公開しない)
- Host ヘッダ検査 (DNSリバインディング対策)
- 更新系リクエストは独自ヘッダ X-PDRL-Request を必須化 (他サイトからのCSRF対策)
- PDF配信は登録済み資料のIDからのみ解決し、任意パスを受け付けない
"""

from __future__ import annotations

import json
import logging
import mimetypes
import re
import socket
import threading
import urllib.parse
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from . import APP_NAME, __version__
from . import backup as backupmod
from . import export as exportmod
from . import ocr as ocrmod
from .config import OCR_STATUSES, READING_STATUSES
from .jobs import JobManager
from .library import Library, NotFoundError, ValidationError

log = logging.getLogger(__name__)

STATIC_DIR = Path(__file__).resolve().parent / "static"
SAMPLES_DIR = Path(__file__).resolve().parent.parent / "samples" / "pdf"
MAX_JSON = 4 * 1024 * 1024
MAX_UPLOAD = 2 * 1024 * 1024 * 1024


class App:
    def __init__(self, lib: Library, host: str, port: int):
        self.lib = lib
        self.jobs = JobManager(lib)
        self.host = host
        self.port = port
        self.allowed_hosts = {f"127.0.0.1:{port}", f"localhost:{port}", f"[::1]:{port}", f"{host}:{port}"}
        self.routes: list[tuple[str, re.Pattern, callable]] = []
        self._register()

    def route(self, method: str, pattern: str):
        def deco(fn):
            self.routes.append((method, re.compile("^" + pattern + "$"), fn))
            return fn
        return deco

    # ------------------------------------------------------------------ ルート定義
    def _register(self) -> None:
        lib, jobs, r = self.lib, self.jobs, self.route

        @r("GET", r"/api/status")
        def status(req, m):
            return {
                "app": APP_NAME, "version": __version__, "data_dir": str(lib.paths.data_dir),
                "stats": lib.stats(), "ocr": ocrmod.capabilities(), "jobs_busy": jobs.busy,
                "reading_statuses": READING_STATUSES, "ocr_statuses": OCR_STATUSES,
                "samples_available": SAMPLES_DIR.is_dir(),
                "settings": {"ocr_language": lib.get_setting("ocr_language", "jpn+eng")},
            }

        @r("PUT", r"/api/settings")
        def settings(req, m):
            body = req.json()
            lang = str(body.get("ocr_language", "")).strip()
            if lang:
                if not re.match(r"^[a-z_]{3,8}(\+[a-z_]{3,8})*$", lang):
                    raise ValidationError("OCR言語は jpn+eng の形式で入力してください。")
                lib.set_setting("ocr_language", lang)
            return {"ok": True}

        # ---- 資料
        @r("GET", r"/api/documents")
        def docs(req, m):
            a = req.args
            return lib.list_documents(
                q=a.get("q", ""), tag=a.get("tag", ""), status=a.get("status", ""), ocr=a.get("ocr", ""),
                sample=a.get("sample", "all"), missing=a.get("missing", ""), sort=a.get("sort", "title"),
                order=a.get("order", "asc"), limit=_int(a.get("limit"), 200), offset=_int(a.get("offset"), 0),
            )

        @r("GET", r"/api/documents/(\d+)")
        def doc(req, m):
            return lib.get_document(int(m[1]))

        @r("PUT", r"/api/documents/(\d+)")
        def doc_update(req, m):
            return lib.update_document(int(m[1]), req.json())

        @r("DELETE", r"/api/documents/(\d+)")
        def doc_delete(req, m):
            lib.delete_document(int(m[1]))
            return {"ok": True, "message": "登録を解除しました (原本ファイルは削除していません)"}

        @r("GET", r"/api/documents/(\d+)/pages/(\d+)")
        def page(req, m):
            return lib.get_page(int(m[1]), int(m[2]), req.args.get("q", ""))

        @r("GET", r"/api/documents/(\d+)/file")
        def file(req, m):
            p = lib.resolve_file(int(m[1]), req.args.get("variant", "original"))
            req.send_file(p, "application/pdf")
            return None

        @r("PUT", r"/api/documents/(\d+)/tags")
        def tags_set(req, m):
            return {"tags": lib.set_tags(int(m[1]), req.json().get("tags", []))}

        @r("POST", r"/api/documents/(\d+)/reindex")
        def reindex(req, m):
            lib.get_document(int(m[1]), detail=False)
            return {"job_id": jobs.reindex(int(m[1]))}

        @r("POST", r"/api/documents/(\d+)/ocr")
        def ocr(req, m):
            caps = ocrmod.capabilities()
            if not caps["available"]:
                raise ValidationError(caps["help"])
            lib.resolve_file(int(m[1]))
            return {"job_id": jobs.ocr(int(m[1]), (req.json() or {}).get("language"))}

        @r("POST", r"/api/documents/(\d+)/links")
        def link_add(req, m):
            b = req.json()
            return lib.add_link(int(m[1]), b.get("target_doc"), b.get("url", ""), b.get("label", ""), b.get("note", ""))

        @r("DELETE", r"/api/links/(\d+)")
        def link_del(req, m):
            lib.delete_link(int(m[1]))
            return {"ok": True}

        # ---- タグ
        @r("GET", r"/api/tags")
        def tags(req, m):
            return lib.list_tags()

        @r("PUT", r"/api/tags/(\d+)")
        def tag_rename(req, m):
            return lib.rename_tag(int(m[1]), req.json().get("name", ""))

        @r("DELETE", r"/api/tags/(\d+)")
        def tag_delete(req, m):
            lib.delete_tag(int(m[1]))
            return {"ok": True}

        # ---- 重要箇所
        @r("GET", r"/api/highlights")
        def hl_list(req, m):
            a = req.args
            return lib.list_highlights(_int(a.get("doc_id"), None), a.get("q", ""), a.get("sample", "all") != "real")

        @r("POST", r"/api/highlights")
        def hl_add(req, m):
            b = req.json()
            return lib.add_highlight(_int(b.get("doc_id"), 0), b.get("page_no"), b.get("text", ""), b.get("note", ""),
                                     b.get("importance", 2))

        @r("PUT", r"/api/highlights/(\d+)")
        def hl_upd(req, m):
            return lib.update_highlight(int(m[1]), req.json())

        @r("DELETE", r"/api/highlights/(\d+)")
        def hl_del(req, m):
            lib.delete_highlight(int(m[1]))
            return {"ok": True}

        # ---- 引用
        @r("GET", r"/api/quotes")
        def q_list(req, m):
            a = req.args
            return {"items": lib.list_quotes(_int(a.get("doc_id"), None), a.get("q", ""), a.get("topic", ""),
                                             a.get("sample", "all") != "real"),
                    "topics": lib.quote_topics()}

        @r("POST", r"/api/quotes")
        def q_add(req, m):
            b = req.json()
            return lib.add_quote(_int(b.get("doc_id"), 0), b.get("page_start"), b.get("text", ""), b.get("page_end"),
                                 b.get("comment", ""), b.get("topic", ""))

        @r("PUT", r"/api/quotes/(\d+)")
        def q_upd(req, m):
            return lib.update_quote(int(m[1]), req.json())

        @r("DELETE", r"/api/quotes/(\d+)")
        def q_del(req, m):
            lib.delete_quote(int(m[1]))
            return {"ok": True}

        # ---- 検索
        @r("GET", r"/api/search")
        def search(req, m):
            a = req.args
            docs = [int(x) for x in a.get("docs", "").split(",") if x.strip().isdigit()]
            return lib.search(a.get("q", ""), doc_ids=docs or None, tag=a.get("tag", ""), sample=a.get("sample", "all"),
                              group=a.get("mode", "group") != "flat", limit=_int(a.get("limit"), 50),
                              offset=_int(a.get("offset"), 0))

        # ---- フォルダ・取込
        @r("GET", r"/api/folders")
        def folders(req, m):
            return lib.list_folders()

        @r("POST", r"/api/folders")
        def folder_add(req, m):
            b = req.json()
            f = lib.add_folder(b.get("path", ""), bool(b.get("recursive", True)))
            job = jobs.scan(f["id"]) if b.get("scan", True) else None
            return {"folder": f, "job_id": job}

        @r("DELETE", r"/api/folders/(\d+)")
        def folder_del(req, m):
            return lib.remove_folder(int(m[1]), req.args.get("remove_documents") == "1")

        @r("POST", r"/api/folders/(\d+)/scan")
        def folder_scan(req, m):
            lib.get_folder(int(m[1]))
            return {"job_id": jobs.scan(int(m[1]))}

        @r("POST", r"/api/scan")
        def scan_all(req, m):
            return {"job_id": jobs.scan(None)}

        @r("GET", r"/api/jobs")
        def job_list(req, m):
            return {"busy": jobs.busy, "items": lib.list_jobs()}

        # ---- 重複
        @r("GET", r"/api/duplicates")
        def dups(req, m):
            return lib.find_duplicates()

        # ---- サンプル
        @r("POST", r"/api/samples")
        def samples_load(req, m):
            if not SAMPLES_DIR.is_dir():
                raise ValidationError("サンプルフォルダが見つかりません。")
            existing = [f for f in lib.list_folders() if f["path"] == str(SAMPLES_DIR.resolve())]
            f = existing[0] if existing else lib.add_folder(str(SAMPLES_DIR), True, is_sample=True)
            return {"job_id": jobs.scan(f["id"])}

        @r("DELETE", r"/api/samples")
        def samples_remove(req, m):
            return {"removed": lib.remove_samples()}

        # ---- エクスポート
        @r("POST", r"/api/export/context")
        def export_context(req, m):
            b = req.json()
            try:
                return exportmod.build_context(
                    lib, doc_ids=[int(x) for x in b.get("doc_ids", []) if str(x).isdigit()],
                    query=str(b.get("query", "")), title=str(b.get("title", "")), purpose=str(b.get("purpose", "")),
                    include_meta=bool(b.get("include_meta", True)), include_memo=bool(b.get("include_memo", True)),
                    include_highlights=bool(b.get("include_highlights", True)),
                    include_quotes=bool(b.get("include_quotes", True)), include_hits=bool(b.get("include_hits", True)),
                    max_hits=_int(b.get("max_hits"), 60), max_chars=_int(b.get("max_chars"), 60000),
                    sample=str(b.get("sample", "all")),
                )
            except ValueError as e:
                raise ValidationError(str(e))

        @r("GET", r"/api/export/catalog")
        def export_catalog(req, m):
            fmt = req.args.get("format", "json")
            if fmt == "csv":
                req.send_bytes(exportmod.catalog_csv(lib).encode("utf-8"), "text/csv; charset=utf-8",
                               "pdrl-catalog.csv")
            else:
                req.send_bytes(exportmod.catalog_json(lib).encode("utf-8"), "application/json; charset=utf-8",
                               "pdrl-catalog.json")
            return None

        # ---- バックアップ
        @r("GET", r"/api/backups")
        def backups(req, m):
            return backupmod.list_backups(lib)

        @r("POST", r"/api/backups")
        def backup_create(req, m):
            b = req.json()
            return backupmod.create_backup(lib, b.get("note", ""), bool(b.get("include_ocr", False)))

        @r("GET", r"/api/backups/([\w.\-]+)")
        def backup_download(req, m):
            try:
                p = backupmod.resolve_backup(lib, m[1])
            except FileNotFoundError as e:
                raise NotFoundError(str(e))
            except ValueError as e:
                raise ValidationError(str(e))
            req.send_file(p, "application/zip", download=p.name)
            return None

        @r("POST", r"/api/backups/restore")
        def backup_restore(req, m):
            if jobs.busy:
                raise ValidationError("処理中のジョブがあります。完了後に復元してください。")
            name = req.json().get("name", "")
            try:
                p = backupmod.resolve_backup(lib, name)
                return backupmod.restore_backup(lib, p)
            except FileNotFoundError as e:
                raise NotFoundError(str(e))
            except ValueError as e:
                raise ValidationError(str(e))

        @r("POST", r"/api/backups/import")
        def backup_import(req, m):
            data = req.raw_body(MAX_UPLOAD)
            try:
                return backupmod.import_backup_file(lib, data)
            except ValueError as e:
                raise ValidationError(str(e))


def _int(v, default):
    try:
        return int(v)
    except (TypeError, ValueError):
        return default


class Handler(BaseHTTPRequestHandler):
    server_version = "PDRL/" + __version__
    app: App = None  # type: ignore[assignment]

    def log_message(self, fmt, *args):  # 標準出力を汚さない
        log.debug("%s - %s", self.address_string(), fmt % args)

    # ---- 入出力ヘルパ
    @property
    def args(self) -> dict:
        qs = urllib.parse.urlsplit(self.path).query
        return {k: v[-1] for k, v in urllib.parse.parse_qs(qs, keep_blank_values=True).items()}

    def raw_body(self, limit: int) -> bytes:
        n = int(self.headers.get("Content-Length") or 0)
        if n > limit:
            raise ValidationError("送信データが大きすぎます。")
        return self.rfile.read(n) if n else b""

    def json(self) -> dict:
        data = self.raw_body(MAX_JSON)
        if not data:
            return {}
        try:
            v = json.loads(data.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise ValidationError("JSONの形式が不正です。")
        if not isinstance(v, dict):
            raise ValidationError("JSONオブジェクトを送信してください。")
        return v

    def _headers_common(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cache-Control", "no-store")

    def send_json(self, obj, status=200):
        body = json.dumps(obj, ensure_ascii=False, default=str).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self._headers_common()
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_bytes(self, data: bytes, ctype: str, download: str | None = None):
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        if download:
            self.send_header("Content-Disposition", "attachment; filename*=UTF-8''" + urllib.parse.quote(download))
        self._headers_common()
        self.end_headers()
        self.wfile.write(data)

    def send_file(self, path: Path, ctype: str, download: str | None = None):
        size = path.stat().st_size
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(size))
        disp = "attachment" if download else "inline"
        self.send_header("Content-Disposition", f"{disp}; filename*=UTF-8''" + urllib.parse.quote(download or path.name))
        self._headers_common()
        self.end_headers()
        with open(path, "rb") as f:  # 読み取り専用
            while True:
                b = f.read(1 << 20)
                if not b:
                    break
                try:
                    self.wfile.write(b)
                except (BrokenPipeError, ConnectionResetError):
                    return

    def _static(self, rel: str):
        if rel in ("", "/"):
            rel = "index.html"
        p = (STATIC_DIR / rel.lstrip("/")).resolve()
        if STATIC_DIR not in p.parents or not p.is_file():
            return self.send_json({"error": "見つかりません"}, 404)
        ctype = mimetypes.guess_type(p.name)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript",):
            ctype += "; charset=utf-8"
        data = p.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Content-Security-Policy",
                         "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; "
                         "frame-src 'self'; object-src 'self'; base-uri 'none'; form-action 'none'")
        self._headers_common()
        self.end_headers()
        self.wfile.write(data)

    # ---- ディスパッチ
    def _dispatch(self, method: str):
        host = (self.headers.get("Host") or "").lower()
        if host not in self.app.allowed_hosts:
            return self.send_json({"error": "許可されていないホスト名です。"}, 403)
        path = urllib.parse.unquote(urllib.parse.urlsplit(self.path).path)
        if not path.startswith("/api/"):
            if method in ("GET", "HEAD"):
                return self._static(path[len("/static"):] if path.startswith("/static/") else path)
            return self.send_json({"error": "見つかりません"}, 404)
        if method not in ("GET", "HEAD") and self.headers.get("X-PDRL-Request") != "1":
            return self.send_json({"error": "不正なリクエストです (X-PDRL-Request ヘッダがありません)。"}, 403)
        for meth, pat, fn in self.app.routes:
            if meth != method and not (method == "HEAD" and meth == "GET"):
                continue
            m = pat.match(path)
            if not m:
                continue
            try:
                result = fn(self, m)
                if result is not None:
                    self.send_json(result)
            except ValidationError as e:
                self.send_json({"error": str(e)}, 400)
            except NotFoundError as e:
                self.send_json({"error": str(e)}, 404)
            except (BrokenPipeError, ConnectionResetError):
                pass
            except Exception as e:  # 想定外: 詳細はログ、画面には概要
                log.exception("unhandled error on %s %s", method, path)
                self.send_json({"error": f"内部エラー: {type(e).__name__}: {e}"}, 500)
            return
        self.send_json({"error": "見つかりません"}, 404)

    def do_GET(self):
        self._dispatch("GET")

    def do_HEAD(self):
        self._dispatch("HEAD")

    def do_POST(self):
        self._dispatch("POST")

    def do_PUT(self):
        self._dispatch("PUT")

    def do_DELETE(self):
        self._dispatch("DELETE")


def make_server(lib: Library, host: str, port: int) -> tuple[ThreadingHTTPServer, App]:
    app = App(lib, host, port)
    handler = type("BoundHandler", (Handler,), {"app": app})
    server_cls = ThreadingHTTPServer
    if ":" in host:  # IPv6 (::1)
        server_cls = type("ThreadingHTTPServerV6", (ThreadingHTTPServer,), {"address_family": socket.AF_INET6})
    httpd = server_cls((host, port), handler)
    httpd.daemon_threads = True
    if port == 0:  # テスト用: 実際のポートでホスト許可リストを作り直す
        real = httpd.server_address[1]
        app.port = real
        app.allowed_hosts = {f"127.0.0.1:{real}", f"localhost:{real}", f"[::1]:{real}", f"{host}:{real}"}
    return httpd, app


def serve_in_thread(lib: Library, host: str = "127.0.0.1", port: int = 0):
    httpd, app = make_server(lib, host, port)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd, app
