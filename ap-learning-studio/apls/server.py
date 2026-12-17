"""HTTP サーバー (標準ライブラリ http.server)。JSON API と静的ファイルを提供する。

既定では 127.0.0.1 のみで待ち受け、Host ヘッダーを検証して外部からのアクセスや
DNS リバインディングを防ぐ。
"""
import argparse
import json
import mimetypes
import re
import sys
import threading
import traceback
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from . import analytics as A
from . import backup as B
from . import constants as C
from . import planner as P
from . import services as S
from . import validation as V
from .db import Database
from .syllabus import B_FIELDS, EXAM_FORMAT, SYLLABUS_SOURCE, SYLLABUS_VERSION

APP_VERSION = "1.0.0"
ROOT = Path(__file__).resolve().parent.parent
STATIC_DIR = ROOT / "static"
SAMPLE_PATH = ROOT / "samples" / "sample_data.json"
MAX_BODY = 20 * 1024 * 1024


class App:
    def __init__(self, data_dir):
        self.data_dir = Path(data_dir)
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.backups_dir = self.data_dir / "backups"
        self.db = Database(self.data_dir / "apls.sqlite3")
        self.routes = []
        self._register()

    # ------------------------------------------------------------------
    def route(self, method, pattern, fn):
        self.routes.append((method, re.compile("^" + pattern + "$"), fn))

    def _register(self):
        r = self.route
        db = self.db
        r("GET", "/api/meta", lambda q, b: self.meta())
        r("GET", "/api/syllabus", lambda q, b: S.syllabus_tree(db, q.get("sample", "include")))
        # 概念
        r("GET", "/api/concepts", lambda q, b: S.list_concepts(db, q.get("q"), q.get("syllabus_id"), q.get("level"),
                                                               q.get("sample", "include"), q.get("sort", "syllabus")))
        r("POST", "/api/concepts", lambda q, b: S.create_concept(db, b))
        r("GET", r"/api/concepts/(\d+)", lambda q, b, i: S.get_concept(db, int(i)))
        r("PUT", r"/api/concepts/(\d+)", lambda q, b, i: S.update_concept(db, int(i), b))
        r("DELETE", r"/api/concepts/(\d+)", lambda q, b, i: S.delete_concept(db, int(i)))
        r("POST", r"/api/concepts/(\d+)/understanding", lambda q, b, i: S.set_understanding(db, int(i), b))
        # 参考書
        r("GET", "/api/books", lambda q, b: S.list_books(db, q.get("sample", "include"), q.get("q")))
        r("POST", "/api/books", lambda q, b: S.create_book(db, b))
        r("GET", r"/api/books/(\d+)", lambda q, b, i: S.get_book(db, int(i)))
        r("PUT", r"/api/books/(\d+)", lambda q, b, i: S.update_book(db, int(i), b))
        r("DELETE", r"/api/books/(\d+)", lambda q, b, i: S.delete_book(db, int(i)))
        r("POST", r"/api/books/(\d+)/sections", lambda q, b, i: S.create_section(db, int(i), b))
        r("PUT", r"/api/sections/(\d+)", lambda q, b, i: S.update_section(db, int(i), b))
        r("DELETE", r"/api/sections/(\d+)", lambda q, b, i: S.delete_section(db, int(i)))
        # 問題・演習
        r("GET", "/api/questions", lambda q, b: S.list_questions(
            db, q.get("q"), q.get("exam_part"), q.get("stage"), q.get("syllabus_id"), q.get("b_field"),
            q.get("sample", "include"), q.get("sort", "id"), q.get("due") == "1"))
        r("POST", "/api/questions", lambda q, b: S.create_question(db, b))
        r("GET", r"/api/questions/(\d+)", lambda q, b, i: S.get_question(db, int(i)))
        r("PUT", r"/api/questions/(\d+)", lambda q, b, i: S.update_question(db, int(i), b))
        r("DELETE", r"/api/questions/(\d+)", lambda q, b, i: S.delete_question(db, int(i)))
        r("POST", r"/api/questions/(\d+)/attempts", lambda q, b, i: S.record_attempt(db, int(i), b))
        r("GET", "/api/attempts", lambda q, b: S.list_attempts(db, q.get("from"), q.get("to"), q.get("sample", "include")))
        r("DELETE", r"/api/attempts/(\d+)", lambda q, b, i: S.delete_attempt(db, int(i)))
        # 復習
        r("GET", "/api/reviews", lambda q, b: S.list_reviews(db, q.get("until"), q.get("sample", "include")))
        r("GET", "/api/reviews/forecast", lambda q, b: S.review_forecast(db, 14, q.get("sample", "include")))
        r("POST", r"/api/reviews/(\d+)", lambda q, b, i: S.complete_review(db, int(i), b))
        # 学習記録
        r("GET", "/api/sessions", lambda q, b: S.list_sessions(db, q.get("from"), q.get("to"), q.get("sample", "include")))
        r("POST", "/api/sessions", lambda q, b: S.create_session(db, b))
        r("PUT", r"/api/sessions/(\d+)", lambda q, b, i: S.update_session(db, int(i), b))
        r("DELETE", r"/api/sessions/(\d+)", lambda q, b, i: S.delete_session(db, int(i)))
        # 学習計画
        r("GET", "/api/plans", lambda q, b: P.list_plans(db, q.get("from"), q.get("to"), q.get("status")))
        r("POST", "/api/plans/generate", lambda q, b: P.generate(db, b))
        r("GET", r"/api/plans/(\d+)", lambda q, b, i: P.get_plan(db, int(i)))
        r("GET", r"/api/plans/(\d+)/markdown", lambda q, b, i: {"markdown": P.to_markdown(P.get_plan(db, int(i)))})
        r("PUT", r"/api/plans/(\d+)", lambda q, b, i: P.update_plan(db, int(i), b))
        r("DELETE", r"/api/plans/(\d+)", lambda q, b, i: P.delete_plan(db, int(i)))
        # 分析
        r("GET", "/api/analytics/overview", lambda q, b: A.overview(db, q.get("sample", "include")))
        r("GET", "/api/analytics/fields", lambda q, b: A.by_field(db, q.get("sample", "include")))
        r("GET", "/api/analytics/weakness", lambda q, b: A.weakness(db, q.get("sample", "include"), 5))
        r("GET", "/api/analytics/period", lambda q, b: A.by_period(db, q.get("granularity", "week"), q.get("from"),
                                                                   q.get("to"), q.get("sample", "include")))
        r("GET", "/api/analytics/errors", lambda q, b: A.error_causes(db, q.get("from"), q.get("to"),
                                                                      q.get("sample", "include")))
        r("GET", "/api/analytics/bfields", lambda q, b: A.b_fields(db, q.get("sample", "include")))
        # 設定・データ管理
        r("GET", "/api/settings", lambda q, b: S.get_settings(db))
        r("PUT", "/api/settings", lambda q, b: S.update_settings(db, b))
        r("POST", "/api/import/validate", lambda q, b: {"summary": B.validate_import(db, b)})
        r("POST", "/api/import", lambda q, b: B.import_data(db, b, self.backups_dir))
        r("GET", "/api/backups", lambda q, b: B.list_backups(self.backups_dir))
        r("POST", "/api/backups", lambda q, b: B.create_backup(db, self.backups_dir, "manual"))
        r("POST", "/api/backups/restore", lambda q, b: B.restore_backup(db, self.backups_dir, (b or {}).get("name")))
        r("GET", "/api/sample", lambda q, b: B.sample_status(db))
        r("POST", "/api/sample/load", lambda q, b: B.load_sample(db, SAMPLE_PATH))
        r("POST", "/api/sample/clear", lambda q, b: B.clear_sample(db, self.backups_dir))

    def meta(self):
        return {
            "app_version": APP_VERSION,
            "syllabus_version": SYLLABUS_VERSION,
            "syllabus_source": SYLLABUS_SOURCE,
            "exam_format": EXAM_FORMAT,
            "b_fields": B_FIELDS,
            "understanding_levels": C.UNDERSTANDING_LEVELS,
            "question_stages": C.QUESTION_STAGES,
            "results": C.RESULTS,
            "error_causes": C.ERROR_CAUSES,
            "section_statuses": C.SECTION_STATUSES,
            "activities": C.ACTIVITIES,
            "exam_parts": C.EXAM_PARTS,
            "plan_modes": C.PLAN_MODES,
            "review_ratings": C.REVIEW_RATINGS,
            "today": V.today().isoformat(),
            "nodes": S.syllabus_nodes(self.db),
        }

    def dispatch(self, method, path, query, body):
        for m, rx, fn in self.routes:
            if m != method:
                continue
            mt = rx.match(path)
            if mt:
                return fn(query, body, *mt.groups())
        raise V.NotFound("API が見つかりません")


def make_handler(app, allowed_hosts):
    class Handler(BaseHTTPRequestHandler):
        server_version = "APLearningStudio/" + APP_VERSION
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt, *args):  # 標準出力を静かに保つ (エラーのみ表示)
            pass

        def _host_ok(self):
            host = (self.headers.get("Host") or "").split(":")[0].lower()
            return host in allowed_hosts

        def _send(self, status, payload, ctype="application/json; charset=utf-8", extra=None):
            body = payload if isinstance(payload, bytes) else json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Security-Policy",
                             "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; "
                             "connect-src 'self'; frame-ancestors 'none'")
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)

        def _error(self, status, message, field=None):
            self._send(status, {"error": message, "field": field})

        def _handle(self, method):
            if not self._host_ok():
                return self._error(403, "許可されていないホスト名です")
            url = urlparse(self.path)
            if url.path.startswith("/api/"):
                return self._api(method, url)
            if method != "GET":
                return self._error(405, "許可されていないメソッドです")
            return self._static(url.path)

        def _api(self, method, url):
            query = {k: v[-1] for k, v in parse_qs(url.query).items()}
            body = None
            if method in ("POST", "PUT"):
                ctype = (self.headers.get("Content-Type") or "").split(";")[0].strip()
                length = int(self.headers.get("Content-Length") or 0)
                if length > MAX_BODY:
                    return self._error(413, "送信データが大きすぎます(上限20MB)")
                raw = self.rfile.read(length) if length else b""
                if raw and ctype != "application/json":
                    return self._error(415, "Content-Type は application/json を指定してください")
                try:
                    body = json.loads(raw.decode("utf-8")) if raw else {}
                except (UnicodeDecodeError, json.JSONDecodeError):
                    return self._error(400, "JSON の形式が不正です")
                if not isinstance(body, dict):
                    return self._error(400, "JSON オブジェクトを送信してください")
            try:
                if url.path == "/api/export" and method == "GET":
                    data = B.export_data(app.db, query.get("sample", "include"))
                    name = f"apls-export-{V.today().isoformat()}.json"
                    return self._send(200, data, extra={"Content-Disposition": f'attachment; filename="{name}"'})
                result = app.dispatch(method, url.path, query, body or {})
                status = 201 if method == "POST" and isinstance(result, dict) and "id" in result else 200
                return self._send(status, result)
            except V.AppError as e:
                return self._error(e.status, e.message, e.field)
            except ValueError as e:
                return self._error(400, f"入力値が不正です: {e}")
            except Exception:  # pragma: no cover - 想定外エラー
                traceback.print_exc()
                return self._error(500, "内部エラーが発生しました。サーバーのログを確認してください")

        def _static(self, path):
            if path in ("", "/"):
                path = "/index.html"
            target = (STATIC_DIR / path.lstrip("/")).resolve()
            if STATIC_DIR.resolve() not in target.parents or not target.is_file():
                return self._error(404, "ファイルが見つかりません")
            ctype = mimetypes.guess_type(str(target))[0] or "application/octet-stream"
            if ctype.startswith("text/") or ctype in ("application/javascript",):
                ctype += "; charset=utf-8"
            if target.suffix == ".js":
                ctype = "text/javascript; charset=utf-8"
            return self._send(200, target.read_bytes(), ctype)

        def do_GET(self):
            self._handle("GET")

        def do_POST(self):
            self._handle("POST")

        def do_PUT(self):
            self._handle("PUT")

        def do_DELETE(self):
            self._handle("DELETE")

    return Handler


def serve(data_dir, host="127.0.0.1", port=8765, open_browser=False, extra_hosts=()):
    app = App(data_dir)
    try:
        made = B.daily_backup(app.db, app.backups_dir)
        if made:
            print(f"[AP Learning Studio] 自動バックアップを作成しました: {made['name']}")
    except Exception as e:  # バックアップ失敗で起動を止めない
        print(f"[AP Learning Studio] 自動バックアップに失敗しました: {e}", file=sys.stderr)
    allowed = {"localhost", "127.0.0.1", host.lower(), *[h.lower() for h in extra_hosts]}
    httpd = ThreadingHTTPServer((host, port), make_handler(app, allowed))
    url = f"http://{'localhost' if host in ('127.0.0.1', '0.0.0.0') else host}:{httpd.server_address[1]}/"
    print(f"[AP Learning Studio] {url} で起動しました (データ: {app.data_dir})。終了は Ctrl+C")
    if open_browser:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n[AP Learning Studio] 終了します")
    finally:
        httpd.server_close()
        app.db.close()


def main(argv=None):
    ap = argparse.ArgumentParser(description="AP Learning Studio - 応用情報技術者試験 学習支援アプリ")
    ap.add_argument("--host", default="127.0.0.1", help="待ち受けアドレス (既定: 127.0.0.1。LAN公開は非推奨)")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--data-dir", default=str(ROOT / "data"), help="データ保存先フォルダ")
    ap.add_argument("--open", action="store_true", help="起動後にブラウザを開く")
    ap.add_argument("--allow-host", action="append", default=[], help="追加で許可する Host 名 (タブレット利用時など)")
    args = ap.parse_args(argv)
    serve(args.data_dir, args.host, args.port, args.open, args.allow_host)


if __name__ == "__main__":
    main()
