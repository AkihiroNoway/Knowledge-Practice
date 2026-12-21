"""ローカル Web サーバー(標準ライブラリのみ)。画面(static/)と JSON API を提供する。

起動: python -m pev [--mode samples|custom] [--port 8765] [--host 127.0.0.1]
"""

import argparse
import ipaddress
import json
import mimetypes
import os
import re
import secrets
import sys
import threading
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote, urlparse

from . import __version__, languages
from .content import ContentStore
from .core.sandbox import Limits
from .storage import UserStore, ValidationError

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATIC_DIR = os.path.join(BASE_DIR, "static")
MAX_BODY = 2 * 1024 * 1024
MAX_STDIN = 10000

MODES = {
    "samples": "サンプル限定モード: 同梱の登録済みコード(サンプル・予測問題・演習の模範解答)だけを実行します。",
    "custom": "自由入力モード: 任意のコードを、静的検査・時間/メモリ制限・ファイル/ネットワーク遮断のもとで実行します。",
}


class AppState:
    def __init__(self, mode, data_dir, limits, allowed_hosts):
        self.mode = mode
        self.token = secrets.token_urlsafe(24)
        self.content = ContentStore()
        self.store = UserStore(data_dir)
        self.limits = limits
        self.allowed_hosts = allowed_hosts

    def config(self):
        return {
            "version": __version__, "mode": self.mode, "mode_description": MODES[self.mode],
            "languages": languages.all_info(), "limits": self.limits.to_dict(),
            "custom_mode_available": custom_mode_supported(),
        }


def custom_mode_supported():
    """自由入力モードに必要なリソース制限(POSIX の resource モジュール)が使えるか。"""
    try:
        import resource  # noqa: F401
        return True
    except ImportError:
        return False


class Handler(BaseHTTPRequestHandler):
    server_version = "PEV/" + __version__
    app: AppState = None  # type: ignore[assignment]

    # ---- 共通 -----------------------------------------------------------
    def log_message(self, fmt, *args):  # 標準エラーへの冗長なログを抑える
        if os.environ.get("PEV_ACCESS_LOG"):
            super().log_message(fmt, *args)

    def _host_ok(self):
        host = (self.headers.get("Host") or "").strip().lower()
        if host.startswith("["):
            name = host[1:host.find("]")] if "]" in host else host
        else:
            name = host.split(":")[0]
        if name in ("localhost", "127.0.0.1", "::1") or name in self.app.allowed_hosts:
            return True
        try:
            return ipaddress.ip_address(name).is_loopback
        except ValueError:
            return False

    def _send(self, status, body, content_type="application/json; charset=utf-8", extra=None):
        if isinstance(body, (dict, list)):
            body = json.dumps(body, ensure_ascii=False).encode("utf-8")
        elif isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy",
                         "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
                         "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _error(self, status, message, **extra):
        self._send(status, {"error": message, **extra})

    def _read_json(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length > MAX_BODY:
            raise ValidationError("リクエストが大きすぎます。")
        raw = self.rfile.read(length) if length else b"{}"
        try:
            return json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            raise ValidationError("JSON の形式が不正です。")

    def _check_write_request(self):
        """状態を変更するリクエストは、画面に埋め込んだトークンが必要(他サイトからの送信を防ぐ)。"""
        token = self.headers.get("X-PEV-Token", "")
        return secrets.compare_digest(token, self.app.token)

    # ---- ルーティング -----------------------------------------------------
    def do_GET(self):
        self._dispatch("GET")

    def do_HEAD(self):
        self._dispatch("GET")

    def do_POST(self):
        self._dispatch("POST")

    def do_PUT(self):
        self._dispatch("PUT")

    def do_DELETE(self):
        self._dispatch("DELETE")

    def _dispatch(self, method):
        if not self._host_ok():
            return self._error(HTTPStatus.FORBIDDEN, "許可されていないホスト名です。")
        path = urlparse(self.path).path
        if not path.startswith("/api/"):
            if method != "GET":
                return self._error(HTTPStatus.METHOD_NOT_ALLOWED, "許可されていない操作です。")
            return self._static(path)
        if method != "GET" and not self._check_write_request():
            return self._error(HTTPStatus.FORBIDDEN, "トークンが不正です。画面を再読み込みしてください。")
        try:
            for pattern, m, func in ROUTES:
                match = re.fullmatch(pattern, path)
                if match and m == method:
                    return func(self, *match.groups())
            return self._error(HTTPStatus.NOT_FOUND, "API が見つかりません。")
        except ValidationError as e:
            return self._error(HTTPStatus.BAD_REQUEST, str(e))
        except Exception as e:  # noqa: BLE001
            print(f"[エラー] {method} {path}: {e!r}", file=sys.stderr)
            return self._error(HTTPStatus.INTERNAL_SERVER_ERROR, "サーバー内部でエラーが発生しました。")

    def _static(self, path):
        if path in ("", "/"):
            path = "/index.html"
        rel = os.path.normpath(unquote(path).lstrip("/"))
        full = os.path.realpath(os.path.join(STATIC_DIR, rel))
        if not full.startswith(os.path.realpath(STATIC_DIR) + os.sep) or not os.path.isfile(full):
            return self._error(HTTPStatus.NOT_FOUND, "ファイルが見つかりません。")
        with open(full, "rb") as fp:
            body = fp.read()
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        if full.endswith(".js"):
            ctype = "text/javascript"
        if rel == "index.html":
            body = body.replace(b"__PEV_TOKEN__", self.app.token.encode("ascii"))
        if ctype.startswith("text/") or ctype.endswith("javascript"):
            ctype += "; charset=utf-8"
        self._send(HTTPStatus.OK, body, ctype)

    # ---- API ------------------------------------------------------------
    def api_config(self):
        self._send(HTTPStatus.OK, self.app.config())

    def api_content(self):
        self._send(HTTPStatus.OK, self.app.content.public())

    def api_run(self):
        req = self._read_json()
        language = req.get("language", "python")
        code = req.get("code")
        stdin = req.get("stdin") or ""
        if not isinstance(code, str) or not code.strip():
            raise ValidationError("コードが空です。")
        if not isinstance(stdin, str) or len(stdin) > MAX_STDIN:
            raise ValidationError(f"標準入力は {MAX_STDIN} 文字以内にしてください。")
        adapter = languages.get(language)
        if adapter is None:
            raise ValidationError("未対応の言語です。")
        if not adapter.available:
            return self._send(HTTPStatus.OK, adapter.run(code, stdin, self.app.limits))
        registered = self.app.content.lookup(code)
        if self.app.mode == "samples" and registered is None:
            return self._send(HTTPStatus.OK, {
                "schema": "pev-trace", "version": 1, "language": language, "source": code, "status": "rejected",
                "steps": [], "stdout": "", "meta": {"step_count": 0},
                "error": {"type": "Rejected", "line": None,
                          "message": "サンプル限定モードのため、登録済みのコード以外は実行できません。"
                                     "編集したコードを実行するには、自由入力モード(--mode custom)で起動してください。"}})
        trace = adapter.run(code, stdin, self.app.limits)
        trace["registered"] = registered
        self._send(HTTPStatus.OK, trace)

    def api_check_exercise(self, item_id):
        item = self.app.content.find("exercises", item_id)
        if item is None:
            return self._error(HTTPStatus.NOT_FOUND, "演習が見つかりません。")
        req = self._read_json()
        code = req.get("code")
        if not isinstance(code, str) or not code.strip():
            raise ValidationError("コードが空です。")
        if self.app.mode == "samples" and self.app.content.lookup(code) is None:
            return self._send(HTTPStatus.OK, {"status": "rejected", "message":
                              "サンプル限定モードでは、自分で書いたコードの判定はできません。"
                              "模範解答の実行と解説の確認は利用できます。"})
        adapter = languages.get(item.get("language", "python"))
        results = []
        for i, test in enumerate(item["tests"]):
            trace = adapter.run(code, test.get("stdin", ""), self.app.limits)
            actual = trace.get("stdout", "")
            ok = trace["status"] == "ok" and _normalize_output(actual) == _normalize_output(test["expected_stdout"])
            results.append({"index": i, "passed": ok, "status": trace["status"], "stdin": test.get("stdin", ""),
                            "expected": test["expected_stdout"], "actual": actual, "error": trace.get("error")})
        passed = all(r["passed"] for r in results)
        progress = self.app.store.record_progress(item_id, "passed" if passed else "failed", code)
        self._send(HTTPStatus.OK, {"status": "passed" if passed else "failed", "results": results,
                                   "progress": progress})

    def api_userdata(self):
        self._send(HTTPStatus.OK, self.app.store.snapshot())

    def api_save_snippet(self):
        self._send(HTTPStatus.OK, self.app.store.save_snippet(self._read_json()))

    def api_delete_snippet(self, sid):
        if self.app.store.delete_snippet(sid):
            return self._send(HTTPStatus.OK, {"deleted": sid})
        self._error(HTTPStatus.NOT_FOUND, "マイコードが見つかりません。")

    def api_progress(self):
        req = self._read_json()
        self._send(HTTPStatus.OK, self.app.store.record_progress(req.get("item_id"), req.get("status"),
                                                                  req.get("answer")))

    def api_reset_progress(self):
        self.app.store.reset_progress()
        self._send(HTTPStatus.OK, {"reset": True})

    def api_settings(self):
        self._send(HTTPStatus.OK, self.app.store.update_settings(self._read_json()))

    def api_export(self):
        data = self.app.store.export()
        self._send(HTTPStatus.OK, data, extra={
            "Content-Disposition": 'attachment; filename="pev-userdata.json"'})

    def api_import(self):
        req = self._read_json()
        result = self.app.store.import_data(req.get("data"), req.get("mode", "merge"))
        self._send(HTTPStatus.OK, result)

    def api_backups(self):
        self._send(HTTPStatus.OK, {"backups": self.app.store.list_backups()})

    def api_create_backup(self):
        self._send(HTTPStatus.OK, {"backup": self.app.store.create_backup("manual")})

    def api_restore_backup(self, name):
        self._send(HTTPStatus.OK, self.app.store.restore_backup(unquote(name)))


def _normalize_output(text):
    return "\n".join(line.rstrip() for line in text.replace("\r\n", "\n").split("\n")).rstrip("\n")


ROUTES = [
    (r"/api/config", "GET", Handler.api_config),
    (r"/api/content", "GET", Handler.api_content),
    (r"/api/run", "POST", Handler.api_run),
    (r"/api/exercises/([A-Za-z0-9_-]+)/check", "POST", Handler.api_check_exercise),
    (r"/api/userdata", "GET", Handler.api_userdata),
    (r"/api/snippets", "POST", Handler.api_save_snippet),
    (r"/api/snippets/([A-Za-z0-9_-]+)", "DELETE", Handler.api_delete_snippet),
    (r"/api/progress", "POST", Handler.api_progress),
    (r"/api/progress/reset", "POST", Handler.api_reset_progress),
    (r"/api/settings", "PUT", Handler.api_settings),
    (r"/api/export", "GET", Handler.api_export),
    (r"/api/import", "POST", Handler.api_import),
    (r"/api/backups", "GET", Handler.api_backups),
    (r"/api/backups", "POST", Handler.api_create_backup),
    (r"/api/backups/([A-Za-z0-9_.%-]+)/restore", "POST", Handler.api_restore_backup),
]


def make_server(host="127.0.0.1", port=8765, mode="samples", data_dir=None, limits=None, allowed_hosts=()):
    if mode not in MODES:
        raise ValueError(f"mode は {', '.join(MODES)} のいずれかです。")
    data_dir = data_dir or os.path.join(BASE_DIR, "data")
    app = AppState(mode, data_dir, limits or Limits(), set(h.lower() for h in allowed_hosts))
    if host not in ("127.0.0.1", "localhost", "::1"):
        app.allowed_hosts.add(host.lower())
    handler = type("BoundHandler", (Handler,), {"app": app})
    httpd = ThreadingHTTPServer((host, port), handler)
    httpd.daemon_threads = True
    return httpd, app


def main(argv=None):
    parser = argparse.ArgumentParser(prog="pev", description="Programming Execution Visualizer")
    parser.add_argument("--host", default="127.0.0.1", help="待ち受けアドレス(既定: 127.0.0.1 = この PC のみ)")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--mode", choices=list(MODES), default="samples",
                        help="samples: 登録済みコードのみ実行(既定) / custom: 任意コードを制限付きで実行")
    parser.add_argument("--data-dir", default=None, help="利用者データの保存先(既定: ./data)")
    parser.add_argument("--allow-host", action="append", default=[], help="追加で許可する Host 名(タブレット接続用)")
    parser.add_argument("--max-steps", type=int, default=1000)
    parser.add_argument("--timeout", type=int, default=5, help="1回の実行の時間上限(秒)")
    parser.add_argument("--open", action="store_true", help="起動後にブラウザを開く")
    args = parser.parse_args(argv)

    mode = args.mode
    if mode == "custom" and not custom_mode_supported():
        print("[警告] この OS ではリソース制限(resource モジュール)が使えないため、自由入力モードは利用できません。"
              "サンプル限定モードで起動します。")
        mode = "samples"
    loopback = args.host in ("127.0.0.1", "localhost", "::1")
    if mode == "custom" and not loopback:
        print("[エラー] 自由入力モードは安全のため 127.0.0.1(この PC)でのみ起動できます。")
        return 2
    limits = Limits(max_steps=max(10, min(args.max_steps, 5000)), cpu_seconds=max(1, min(args.timeout, 30)),
                    wall_seconds=max(1, min(args.timeout, 30)))
    httpd, app = make_server(args.host, args.port, mode, args.data_dir, limits, args.allow_host)
    url = f"http://{'127.0.0.1' if loopback else args.host}:{args.port}/"
    print(f"Programming Execution Visualizer {__version__}")
    print(f"  モード : {MODES[mode]}")
    print(f"  URL    : {url}")
    print(f"  データ : {app.store.data_dir}")
    if not loopback:
        print("[注意] この PC 以外からも接続できる設定です。信頼できるネットワークでのみ使用してください。")
    print("  終了するには Ctrl+C を押してください。")
    if args.open:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n終了しました。")
    finally:
        httpd.server_close()
    return 0
