"""ローカル専用の Web サーバー(標準ライブラリのみ)。

127.0.0.1 にのみ待ち受け、外部からは接続できない。データは指定した JSON
ファイルに保存され、保存のたびに .backup/ へ直前の版を残す。
"""

from __future__ import annotations

import json
import mimetypes
import urllib.parse
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from .document import FORMATS, docx_available, render
from .reports import REPORTS, generate
from .schema import AUDIENCES, COLLECTIONS, ID_PREFIX, public_schema
from .store import Store, StoreError
from .validate import SEVERITY_LABEL, validate

WEB = Path(__file__).parent / "web"


def make_handler(store: Store):
    class Handler(BaseHTTPRequestHandler):
        server_version = "CareerAssetStudio"

        def log_message(self, fmt, *args):  # 静かにする
            pass

        # ---------------- 共通 ----------------
        def _send(self, status, body: bytes, ctype="application/json; charset=utf-8", extra=None):
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)

        def _json(self, obj, status=200):
            self._send(status, json.dumps(obj, ensure_ascii=False).encode("utf-8"))

        def _error(self, msg, status=400):
            self._json({"error": msg}, status)

        def _body(self):
            n = int(self.headers.get("Content-Length") or 0)
            if not n:
                return {}
            return json.loads(self.rfile.read(n).decode("utf-8"))

        def _same_origin(self):
            # 他サイトからのリクエスト偽造(CSRF)を防ぐ。ブラウザが付ける Origin を確認する。
            origin = self.headers.get("Origin")
            if not origin:
                return True
            host = self.headers.get("Host", "")
            return urllib.parse.urlparse(origin).netloc == host

        def _route(self, method):
            url = urllib.parse.urlparse(self.path)
            path, q = url.path, urllib.parse.parse_qs(url.query)
            host = (self.headers.get("Host") or "").rsplit(":", 1)[0]
            if host not in ("127.0.0.1", "localhost", "[::1]"):
                # DNS リバインディング対策: ローカル以外の Host 名では応答しない
                return self._error("ローカルホスト以外からのアクセスは受け付けません", 403)
            if method != "GET" and not self._same_origin():
                return self._error("別オリジンからの変更は受け付けません", 403)
            try:
                if path.startswith("/api/"):
                    return self._api(method, path[5:], q)
                if method == "GET":
                    return self._static(path)
                return self._error("not found", 404)
            except (StoreError, ValueError, RuntimeError) as e:
                return self._error(str(e), 400)
            except json.JSONDecodeError:
                return self._error("JSON の形式が不正です", 400)

        def do_GET(self):
            self._route("GET")

        def do_POST(self):
            self._route("POST")

        def do_PUT(self):
            self._route("PUT")

        def do_DELETE(self):
            self._route("DELETE")

        # ---------------- 静的ファイル ----------------
        def _static(self, path):
            if path in ("", "/"):
                path = "/index.html"
            f = (WEB / path.lstrip("/")).resolve()
            if WEB.resolve() not in f.parents or not f.is_file():
                return self._error("not found", 404)
            ctype = mimetypes.guess_type(f.name)[0] or "application/octet-stream"
            if ctype.startswith("text/") or ctype in ("application/javascript",):
                ctype += "; charset=utf-8"
            self._send(200, f.read_bytes(), ctype)

        # ---------------- API ----------------
        def _api(self, method, p, q):
            parts = [x for x in p.split("/") if x]
            if method == "GET" and parts == ["schema"]:
                s = public_schema()
                s["reports"] = REPORTS
                s["id_prefix"] = {k: v for k, v in ID_PREFIX.items() if k != "links"}
                s["formats"] = [f for f in FORMATS if f != "docx" or docx_available()]
                s["data_path"] = str(store.path) if store.path else ""
                return self._json(s)
            if method == "GET" and parts == ["data"]:
                return self._json(store.data)
            if method == "GET" and parts == ["validate"]:
                findings = validate(store)
                for f in findings:
                    f["severity_label"] = SEVERITY_LABEL[f["severity"]]
                return self._json(findings)
            if parts and parts[0] == "items" and len(parts) >= 2:
                col = parts[1]
                if col not in COLLECTIONS:
                    return self._error("未知のコレクション", 404)
                if method == "POST" and len(parts) == 2:
                    it = store.create(col, self._body())
                    store.save()
                    return self._json(it, 201)
                if method == "PUT" and len(parts) == 3:
                    it = store.update(col, parts[2], self._body())
                    store.save()
                    return self._json(it)
                if method == "DELETE" and len(parts) == 3:
                    store.delete(col, parts[2])
                    store.save()
                    return self._json({"ok": True})
            if parts == ["profile"] and method == "PUT":
                store.set_profile(self._body())
                store.save()
                return self._json(store.data["profile"])
            if parts == ["links"] and method == "POST":
                b = self._body()
                ln = store.link(b.get("a"), b.get("b"), b.get("note", ""))
                store.save()
                return self._json(ln, 201)
            if parts and parts[0] == "links" and method == "DELETE" and len(parts) == 2:
                store.unlink(link_id=parts[1])
                store.save()
                return self._json({"ok": True})
            if parts == ["import"] and method == "POST":
                b = self._body()
                fresh = Store(b)
                store.data = fresh.data
                store.save()
                return self._json({"ok": True})
            if method == "GET" and len(parts) == 2 and parts[0] == "report":
                kind = parts[1]
                aud = (q.get("audience") or [None])[0]
                if aud and aud not in AUDIENCES:
                    return self._error("未知の出力区分")
                fmt = (q.get("format") or ["html"])[0]
                if fmt not in FORMATS:
                    return self._error("未知の形式")
                opts = {"job": (q.get("job") or [None])[0],
                        "include_unverified": (q.get("include_unverified") or ["0"])[0] == "1"}
                doc, warnings = generate(store, kind, aud, opts)
                body = render(doc, fmt)
                ctype, ext = FORMATS[fmt]
                fname = urllib.parse.quote(f"{doc.title}_{aud or REPORTS[kind]['default_audience']}{ext}")
                extra = {"X-CAS-Warnings": urllib.parse.quote(json.dumps(warnings, ensure_ascii=False))}
                if (q.get("download") or ["0"])[0] == "1":
                    ascii_name = f"{kind}_{aud or REPORTS[kind]['default_audience']}{ext}"
                    extra["Content-Disposition"] = (f'attachment; filename="{ascii_name}"; '
                                                    f"filename*=UTF-8''{fname}")
                return self._send(200, body, ctype, extra)
            return self._error("not found", 404)

    return Handler


def serve(store: Store, port: int = 8765, open_browser: bool = True):
    httpd = ThreadingHTTPServer(("127.0.0.1", port), make_handler(store))
    url = f"http://127.0.0.1:{httpd.server_address[1]}/"
    print(f"Career Asset Studio: {url}  (データ: {store.path})  終了は Ctrl+C")
    if open_browser:
        import webbrowser
        webbrowser.open(url)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()
    return httpd

