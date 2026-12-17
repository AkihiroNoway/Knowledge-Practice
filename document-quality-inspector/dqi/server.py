"""ローカル Web UI サーバー(Python 標準ライブラリのみ)。

既定では 127.0.0.1 のみで待ち受け、外部公開しない。
"""
from __future__ import annotations

import json
import mimetypes
import re
import shutil
import tempfile
import threading
import traceback
import urllib.parse
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from . import APP_NAME, __version__
from .render import find_soffice
from .rules import RuleError, describe_checks, parse_ruleset
from .service import fix_apply as svc_fix_apply, fix_preview as svc_fix_preview, report_path, run_and_store
from .storage import Storage

WEB = Path(__file__).resolve().parent / "web"
SAMPLES = Path(__file__).resolve().parent.parent / "samples"
MAX_UPLOAD = 200 * 1024 * 1024
_LOCK = threading.Lock()  # 検査・修正・復元は直列実行(LibreOffice の同時起動を避ける)


class ApiError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


class Handler(BaseHTTPRequestHandler):
    storage: Storage = None
    server_version = f"DQI/{__version__}"

    def log_message(self, fmt, *args):  # 静かに
        pass

    # ------------------------------------------------ 共通
    def _send(self, status: int, body: bytes, ctype: str, extra: dict | None = None):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, data, status=200):
        self._send(status, json.dumps(data, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")

    def _file(self, path: Path, download_name: str | None = None):
        ctype = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/json", "application/javascript"):
            ctype += "; charset=utf-8"
        extra = {}
        if download_name:
            extra["Content-Disposition"] = "attachment; filename*=UTF-8''" + urllib.parse.quote(download_name)
        self._send(200, path.read_bytes(), ctype, extra)

    def _body(self) -> bytes:
        n = int(self.headers.get("Content-Length") or 0)
        if n > MAX_UPLOAD:
            raise ApiError(413, f"ファイルが大きすぎます(上限 {MAX_UPLOAD // 1024 // 1024}MB)")
        return self.rfile.read(n) if n else b""

    def _jbody(self) -> dict:
        b = self._body()
        if not b:
            return {}
        try:
            return json.loads(b.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as e:
            raise ApiError(400, f"JSON が不正です: {e}") from e

    def _guard(self):
        """DNS リバインディング・他サイトからの要求を拒否(ローカル利用前提)。"""
        host = (self.headers.get("Host") or "").split(":")[0]
        if self.server.server_address[0] in ("127.0.0.1", "localhost", "::1") and host not in ("127.0.0.1", "localhost", "[::1]", "::1"):
            raise ApiError(403, "許可されていないホスト名です")
        origin = self.headers.get("Origin")
        if origin and self.command not in ("GET", "HEAD"):
            o = urllib.parse.urlparse(origin)
            if (o.hostname or "") not in ("127.0.0.1", "localhost", "::1") or (o.port and o.port != self.server.server_address[1]):
                raise ApiError(403, "別サイトからの操作は拒否されました")

    def _ruleset(self, name: str | None):
        st = self.storage
        name = name or st.settings().get("ruleset", "default")
        try:
            return name, st.load_ruleset(name)
        except FileNotFoundError as e:
            raise ApiError(404, f"ルールセット「{name}」がありません") from e

    def _dispatch(self):
        try:
            self._guard()
            u = urllib.parse.urlparse(self.path)
            path = urllib.parse.unquote(u.path)
            qs = {k: v[0] for k, v in urllib.parse.parse_qs(u.query).items()}
            for method, pat, fn in ROUTES:
                if method == self.command:
                    m = re.fullmatch(pat, path)
                    if m:
                        return fn(self, qs, *m.groups())
            raise ApiError(404, "見つかりません")
        except ApiError as e:
            self._json({"error": str(e)}, e.status)
        except RuleError as e:
            self._json({"error": str(e)}, 422)
        except (FileNotFoundError, KeyError) as e:
            self._json({"error": f"見つかりません: {e}"}, 404)
        except (ValueError, FileExistsError) as e:
            self._json({"error": str(e)}, 400)
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            self._json({"error": f"内部エラー: {type(e).__name__}: {e}"}, 500)

    do_GET = do_POST = do_PUT = do_DELETE = do_HEAD = _dispatch

    # ------------------------------------------------ 画面
    def static(self, qs, name="index.html"):
        p = (WEB / (name or "index.html")).resolve()
        if WEB not in p.parents or not p.is_file():
            raise ApiError(404, "見つかりません")
        self._file(p)

    def info(self, qs):
        self._json({"app": APP_NAME, "version": __version__, "renderer": bool(find_soffice()),
                    "data_dir": str(self.storage.root), "settings": self.storage.settings()})

    def settings_put(self, qs):
        self._json(self.storage.save_settings(self._jbody()))

    # ------------------------------------------------ 検査
    def results(self, qs):
        self._json(self.storage.list_results())

    def result(self, qs, rid):
        data = self.storage.load_result(rid)
        data["meta"] = self.storage.load_meta(rid)
        self._json(data)

    def result_delete(self, qs, rid):
        self._json({"moved_to_trash": self.storage.delete_result(rid)})

    def inspect_upload(self, qs):
        name = Path(qs.get("name") or "").name
        if not name:
            raise ApiError(400, "ファイル名(name)が必要です")
        body = self._body()
        if not body:
            raise ApiError(400, "ファイルが空です")
        rsname, rs = self._ruleset(qs.get("ruleset"))
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / name
            src.write_bytes(body)
            with _LOCK:
                data = run_and_store(self.storage, src, name, rs, rsname, visual=qs.get("visual", "1") == "1",
                                     is_sample=None)
        self._json(data)

    def samples(self, qs):
        self._json([{"name": p.name, "size": p.stat().st_size} for p in sorted(SAMPLES.glob("SAMPLE_*")) if p.is_file()])

    def sample_inspect(self, qs, name):
        p = (SAMPLES / Path(name).name)
        if not p.is_file() or not p.name.startswith("SAMPLE_"):
            raise ApiError(404, "サンプルがありません")
        rsname, rs = self._ruleset(qs.get("ruleset"))
        with _LOCK:
            data = run_and_store(self.storage, p, p.name, rs, rsname, visual=qs.get("visual", "1") == "1", is_sample=True)
        self._json(data)

    def report(self, qs, rid, fmt):
        if fmt not in ("md", "html", "xlsx", "json"):
            raise ApiError(400, "未対応の形式です")
        p = report_path(self.storage, rid, fmt)
        if qs.get("view") == "1" and fmt == "html":
            return self._file(p)
        self._file(p, p.name)

    def page_image(self, qs, rid, n):
        p = self.storage.result_dir(rid) / "render" / f"page-{int(n)}.png"
        if not p.exists():
            # pdftoppm はページ数により 0 埋めする
            hits = [x for x in (self.storage.result_dir(rid) / "render").glob("page-*.png") if int(re.findall(r"\d+", x.stem)[-1]) == int(n)]
            if not hits:
                raise ApiError(404, "画像がありません")
            p = hits[0]
        self._file(p)

    def original(self, qs, rid):
        p = self.storage.original_file(rid)
        self._file(p, p.name)

    # ------------------------------------------------ 修正
    def fix_preview(self, qs, rid):
        body = self._jbody()
        _, rs = self._ruleset(body.get("ruleset") or self.storage.load_meta(rid).get("ruleset"))
        self._json(svc_fix_preview(self.storage, rid, rs))

    def fix_apply(self, qs, rid):
        body = self._jbody()
        if body.get("approved") is not True:
            raise ApiError(400, "承認(approved: true)がありません")
        ids = body.get("ids") or []
        if not isinstance(ids, list) or not all(isinstance(x, str) for x in ids):
            raise ApiError(400, "ids は文字列の配列で指定してください")
        _, rs = self._ruleset(body.get("ruleset") or self.storage.load_meta(rid).get("ruleset"))
        with _LOCK:
            res = svc_fix_apply(self.storage, rid, ids, rs)
        self._json(res)

    def fixed_file(self, qs, rid, name):
        p = (self.storage.result_dir(rid) / "fixed" / Path(name).name)
        if not p.is_file():
            raise ApiError(404, "修正ファイルがありません")
        self._file(p, p.name)

    # ------------------------------------------------ ルール
    def rulesets(self, qs):
        out = []
        for r in self.storage.list_rulesets():
            try:
                rs = self.storage.load_ruleset(r["name"])
                r.update({"title": rs.name, "version": rs.version, "rules": len(rs.rules), "exceptions": len(rs.exceptions), "valid": True})
            except RuleError as e:
                r.update({"valid": False, "error": str(e)})
            r.pop("path", None)
            out.append(r)
        self._json(out)

    def ruleset_get(self, qs, name):
        text = self.storage.read_ruleset_text(name)
        rs = parse_ruleset(text, source=name)
        self._json({"name": name, "text": text, "builtin": name == "default",
                    "rules": [{"id": r.id, "target": r.target, "check": r.check, "category": r.category, "severity": r.severity,
                               "title": r.title, "enabled": r.enabled, "method": r.method} for r in rs.rules],
                    "exceptions": [{"id": e.id, "rules": e.rules, "reason": e.reason, "files": e.files, "where": e.where} for e in rs.exceptions]})

    def ruleset_validate(self, qs):
        text = self._body().decode("utf-8")
        try:
            rs = parse_ruleset(text)
            self._json({"valid": True, "name": rs.name, "rules": len(rs.rules), "exceptions": len(rs.exceptions), "warnings": rs.warnings})
        except RuleError as e:
            self._json({"valid": False, "error": str(e)})

    def ruleset_put(self, qs, name):
        self._json(self.storage.save_ruleset(name, self._body().decode("utf-8")))

    def ruleset_delete(self, qs, name):
        self._json({"moved_to_trash": self.storage.delete_ruleset(name)})

    def checks(self, qs):
        self._json(describe_checks())

    # ------------------------------------------------ データ管理
    def backup(self, qs):
        with _LOCK:
            p = self.storage.backup(include_originals=qs.get("originals", "1") == "1")
        self._json({"name": p.name, "size": p.stat().st_size})

    def backups(self, qs):
        d = self.storage.root / "backups"
        self._json([{"name": p.name, "size": p.stat().st_size} for p in sorted(d.glob("*.zip"), reverse=True)])

    def backup_get(self, qs, name):
        p = self.storage.root / "backups" / Path(name).name
        if not p.is_file():
            raise ApiError(404, "バックアップがありません")
        self._file(p, p.name)

    def restore(self, qs):
        if qs.get("confirm") != "1":
            raise ApiError(400, "復元には確認(confirm=1)が必要です")
        body = self._body()
        with tempfile.TemporaryDirectory() as tmp:
            z = Path(tmp) / "restore.zip"
            z.write_bytes(body)
            with _LOCK:
                self._json(self.storage.restore(z))

    def trash(self, qs):
        self._json(self.storage.list_trash())

    def trash_restore(self, qs, name):
        self._json({"restored": self.storage.restore_from_trash(name)})


ROUTES = [
    ("GET", r"/", lambda h, qs: h.static(qs)),
    ("HEAD", r"/", lambda h, qs: h.static(qs)),
    ("GET", r"/static/([\w.\-]+)", Handler.static),
    ("GET", r"/api/info", Handler.info),
    ("PUT", r"/api/settings", Handler.settings_put),
    ("GET", r"/api/results", Handler.results),
    ("GET", r"/api/results/([\w]+)", Handler.result),
    ("DELETE", r"/api/results/([\w]+)", Handler.result_delete),
    ("POST", r"/api/inspect", Handler.inspect_upload),
    ("GET", r"/api/samples", Handler.samples),
    ("POST", r"/api/samples/([^/]+)/inspect", Handler.sample_inspect),
    ("GET", r"/api/results/([\w]+)/report/(\w+)", Handler.report),
    ("GET", r"/api/results/([\w]+)/page/(\d+)", Handler.page_image),
    ("GET", r"/api/results/([\w]+)/original", Handler.original),
    ("POST", r"/api/results/([\w]+)/fix/preview", Handler.fix_preview),
    ("POST", r"/api/results/([\w]+)/fix/apply", Handler.fix_apply),
    ("GET", r"/api/results/([\w]+)/fixed/([^/]+)", Handler.fixed_file),
    ("GET", r"/api/rulesets", Handler.rulesets),
    ("POST", r"/api/rulesets/validate", Handler.ruleset_validate),
    ("GET", r"/api/rulesets/([^/]+)", Handler.ruleset_get),
    ("PUT", r"/api/rulesets/([^/]+)", Handler.ruleset_put),
    ("DELETE", r"/api/rulesets/([^/]+)", Handler.ruleset_delete),
    ("GET", r"/api/checks", Handler.checks),
    ("POST", r"/api/backup", Handler.backup),
    ("GET", r"/api/backups", Handler.backups),
    ("GET", r"/api/backups/([^/]+)", Handler.backup_get),
    ("POST", r"/api/restore", Handler.restore),
    ("GET", r"/api/trash", Handler.trash),
    ("POST", r"/api/trash/([^/]+)/restore", Handler.trash_restore),
]


def make_server(host: str = "127.0.0.1", port: int = 8765, data_dir: Path | None = None) -> ThreadingHTTPServer:
    handler = type("BoundHandler", (Handler,), {"storage": Storage(data_dir)})
    return ThreadingHTTPServer((host, port), handler)


def serve(host: str = "127.0.0.1", port: int = 8765, data_dir: Path | None = None, open_browser: bool = False):
    srv = make_server(host, port, data_dir)
    url = f"http://{'127.0.0.1' if host in ('0.0.0.0', '') else host}:{srv.server_address[1]}/"
    print(f"{APP_NAME} v{__version__} を起動しました: {url}")
    print(f"データ保存先: {srv.RequestHandlerClass.storage.root}")
    if host not in ("127.0.0.1", "localhost"):
        print("注意: ローカル以外からの接続を受け付ける設定です。社外秘資料を扱う場合はネットワークを確認してください")
    print("終了するには Ctrl+C を押してください")
    if open_browser:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\n終了しました")
    finally:
        srv.server_close()
