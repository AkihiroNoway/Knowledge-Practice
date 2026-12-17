"""HTTPサーバー(標準ライブラリのみ). 静的ファイル配信と JSON API."""

from __future__ import annotations

import argparse
import json
import mimetypes
import os
import re
import sys
import threading
import traceback
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from . import __version__, ai, backup, importers, recommend, repo
from .db import connect, init_db, transaction
from .qtypes import QTYPES, SELF_SCORES
from .validation import ValidationError, normalize_question

BASE_DIR = Path(__file__).resolve().parent.parent
STATIC_DIR = BASE_DIR / "static"
SAMPLE_FILE = BASE_DIR / "samples" / "sample_questions.json"
MAX_BODY = 8 * 1024 * 1024
ALLOWED_HOSTS = {"127.0.0.1", "localhost", "[::1]"}


class App:
    def __init__(self, data_dir: Path):
        self.data_dir = Path(data_dir)
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.db_path = self.data_dir / "ars.sqlite3"
        init_db(self.db_path)
        self.write_lock = threading.Lock()

    def conn(self):
        return connect(self.db_path)


class ApiError(Exception):
    def __init__(self, status: int, message: str, errors: list[str] | None = None):
        super().__init__(message)
        self.status = status
        self.message = message
        self.errors = errors or [message]


ROUTES: list[tuple[str, re.Pattern, str]] = []


def route(method: str, pattern: str):
    def deco(fn):
        ROUTES.append((method, re.compile("^" + pattern + "$"), fn.__name__))
        return fn

    return deco


class Handler(BaseHTTPRequestHandler):
    server_version = "ActiveRecallStudio/" + __version__
    app: App = None  # type: ignore[assignment]
    quiet = False

    # ------------------------------------------------------------ 共通
    def log_message(self, fmt, *args):
        if not self.quiet:
            sys.stderr.write("[%s] %s\n" % (self.log_date_time_string(), fmt % args))

    def _send(self, status: int, body: bytes, ctype: str, extra: dict | None = None):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cache-Control", "no-store")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
        )
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_json(self, data, status: int = 200):
        self._send(status, json.dumps(data, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")

    def send_download(self, text: str, filename: str, ctype: str):
        self._send(200, text.encode("utf-8"), ctype, {"Content-Disposition": f'attachment; filename="{filename}"'})

    def _host_ok(self) -> bool:
        host = (self.headers.get("Host") or "").strip()
        hostname = host.rsplit(":", 1)[0] if not host.startswith("[") else host.split("]")[0] + "]"
        return hostname in ALLOWED_HOSTS or getattr(self.server, "allow_any_host", False)

    def read_json(self) -> dict:
        length = int(self.headers.get("Content-Length") or 0)
        if length > MAX_BODY:
            raise ApiError(413, "リクエストが大きすぎます(上限8MB)。")
        raw = self.rfile.read(length) if length else b"{}"
        try:
            data = json.loads(raw.decode("utf-8") or "{}")
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise ApiError(400, "JSONの形式が不正です。")
        if not isinstance(data, dict):
            raise ApiError(400, "JSONオブジェクトを送信してください。")
        return data

    def do_GET(self):
        self.dispatch("GET")

    def do_HEAD(self):
        self.dispatch("GET")

    def do_POST(self):
        self.dispatch("POST")

    def do_PUT(self):
        self.dispatch("PUT")

    def do_DELETE(self):
        self.dispatch("DELETE")

    def dispatch(self, method: str):
        if not self._host_ok():
            return self._send(403, "Forbidden host".encode(), "text/plain; charset=utf-8")
        url = urlparse(self.path)
        path = url.path
        if not path.startswith("/api/"):
            if method != "GET":
                return self._send(405, b"Method Not Allowed", "text/plain")
            return self.serve_static(path)
        # CSRF対策: 変更系APIは独自ヘッダー必須(他サイトからの送信はプリフライトで拒否される)
        if method != "GET" and self.headers.get("X-ARS-Client") != "1":
            return self.send_json({"error": "不正なリクエストです(X-ARS-Client ヘッダーが必要)。"}, 403)
        params = {k: v[-1] for k, v in parse_qs(url.query).items()}
        for m, pat, name in ROUTES:
            if m != method:
                continue
            mt = pat.match(path)
            if mt:
                conn = self.app.conn()
                try:
                    args = [int(g) if g.isdigit() else g for g in mt.groups()]
                    if method == "GET":
                        result = getattr(self, name)(conn, params, *args)
                    else:
                        with self.app.write_lock:
                            result = getattr(self, name)(conn, params, *args)
                    if result is not None:
                        self.send_json(result)
                except ApiError as e:
                    self.send_json({"error": e.message, "errors": e.errors}, e.status)
                except ValidationError as e:
                    self.send_json({"error": "入力内容を確認してください。", "errors": e.errors}, 422)
                except repo.NotFound as e:
                    self.send_json({"error": str(e)}, 404)
                except (importers.ImportFormatError, backup.BackupError) as e:
                    self.send_json({"error": str(e)}, 400)
                except ai.AIUnavailable as e:
                    self.send_json({"error": str(e)}, 503)
                except Exception as e:  # 予期しないエラー
                    traceback.print_exc()
                    self.send_json({"error": f"サーバー内部エラー: {type(e).__name__}"}, 500)
                finally:
                    conn.close()
                return
        self.send_json({"error": "APIが見つかりません。"}, 404)

    def serve_static(self, path: str):
        if path in ("", "/"):
            path = "/index.html"
        target = (STATIC_DIR / path.lstrip("/")).resolve()
        if STATIC_DIR.resolve() not in target.parents or not target.is_file():
            target = STATIC_DIR / "index.html"  # SPA
        ctype = mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript",):
            ctype += "; charset=utf-8"
        self._send(200, target.read_bytes(), ctype)

    # ------------------------------------------------------------ メタ・統計
    @route("GET", "/api/meta")
    def api_meta(self, conn, p):
        return {
            "version": __version__,
            "qtypes": QTYPES,
            "self_scores": SELF_SCORES,
            "tags": repo.all_tags(conn),
            "concepts": repo.all_concepts(conn),
            "data_dir": str(self.app.data_dir),
        }

    @route("GET", "/api/stats")
    def api_stats(self, conn, p):
        s = repo.stats(conn)
        s["recommendations"] = recommend.overview(conn)["items"]
        return s

    # ------------------------------------------------------------ 分野
    @route("GET", "/api/domains")
    def api_domains(self, conn, p):
        return {"items": repo.list_domains(conn)}

    @route("POST", "/api/domains")
    def api_domain_create(self, conn, p):
        d = self.read_json()
        return repo.create_domain(conn, d.get("name"), d.get("description", ""))

    @route("PUT", r"/api/domains/(\d+)")
    def api_domain_update(self, conn, p, did):
        return repo.update_domain(conn, did, self.read_json())

    # ------------------------------------------------------------ 問題
    @route("GET", "/api/questions")
    def api_questions(self, conn, p):
        return repo.search_questions(conn, p)

    @route("GET", r"/api/questions/(\d+)")
    def api_question(self, conn, p, qid):
        return repo.get_question(conn, qid, hide_answer=p.get("study") == "1")

    @route("POST", "/api/questions")
    def api_question_create(self, conn, p):
        return repo.create_question(conn, self.read_json())

    @route("PUT", r"/api/questions/(\d+)")
    def api_question_update(self, conn, p, qid):
        return repo.update_question(conn, qid, self.read_json())

    @route("POST", r"/api/questions/(\d+)/archive")
    def api_question_archive(self, conn, p, qid):
        d = self.read_json()
        return repo.set_question_archived(conn, qid, bool(d.get("archived", True)))

    @route("GET", "/api/study/queue")
    def api_queue(self, conn, p):
        mode = p.get("mode") or "mixed"
        if mode not in ("mixed", "due", "new", "weak", "random"):
            raise ApiError(400, "学習モードが不正です。")
        return {"ids": repo.study_queue(conn, mode, p.get("domain"), p.get("type"), int(p.get("limit") or 20), p.get("sample") or "all")}

    @route("GET", r"/api/recommendations/(\d+)")
    def api_recommend(self, conn, p, qid):
        score = p.get("score")
        return recommend.for_question(conn, qid, int(score) if score not in (None, "") else None)

    # ------------------------------------------------------------ 解答
    @route("POST", "/api/attempts")
    def api_attempt_create(self, conn, p):
        return repo.create_attempt(conn, self.read_json())

    @route("GET", "/api/attempts")
    def api_attempts(self, conn, p):
        return repo.list_attempts(conn, p)

    @route("GET", r"/api/attempts/(\d+)")
    def api_attempt(self, conn, p, aid):
        return repo.get_attempt(conn, aid)

    @route("PUT", r"/api/attempts/(\d+)/self")
    def api_attempt_rate(self, conn, p, aid):
        d = self.read_json()
        with transaction(conn):
            res = repo.rate_attempt(conn, aid, d)
        res["recommendations"] = recommend.for_question(conn, res["attempt"]["question_id"], res["attempt"]["self_score"])
        return res

    @route("POST", r"/api/attempts/(\d+)/ai")
    def api_attempt_ai(self, conn, p, aid):
        a = repo.get_attempt(conn, aid)
        q = repo.get_question(conn, a["question_id"])
        settings = repo.get_settings(conn)
        result = ai.evaluate(q, a, settings, self.app.data_dir)
        return repo.save_ai_eval(conn, aid, result)

    # ------------------------------------------------------------ 設定
    @route("GET", "/api/settings")
    def api_settings(self, conn, p):
        s = repo.get_settings(conn)
        return {"settings": s, "ai": ai.status(self.app.data_dir, s)}

    @route("PUT", "/api/settings")
    def api_settings_update(self, conn, p):
        s = repo.update_settings(conn, self.read_json())
        return {"settings": s, "ai": ai.status(self.app.data_dir, s)}

    @route("PUT", "/api/settings/api-key")
    def api_key_set(self, conn, p):
        key = str(self.read_json().get("api_key") or "").strip()
        if key and (len(key) > 300 or not re.match(r"^[A-Za-z0-9_\-]+$", key)):
            raise ApiError(422, "APIキーの形式が不正です。")
        ai.save_api_key(self.app.data_dir, key or None)
        s = repo.get_settings(conn)
        return {"settings": s, "ai": ai.status(self.app.data_dir, s)}

    # ------------------------------------------------------------ 一括登録
    def _import_input(self):
        d = self.read_json()
        fmt = d.get("format") or importers.detect_format(d.get("filename", ""))
        content = d.get("content")
        if not isinstance(content, str) or not content.strip():
            raise ApiError(400, "取り込む内容が空です。")
        return d, fmt, content

    @route("POST", "/api/import/preview")
    def api_import_preview(self, conn, p):
        d, fmt, content = self._import_input()
        results = importers.analyze(fmt, content, (d.get("default_domain") or "").strip())
        seen = set()
        for r in results:
            key = (r["data"]["domain"].lower(), r["data"]["title"], r["data"]["prompt"])
            r["duplicate"] = None
            if not r["errors"]:
                if repo.find_duplicate(conn, *key):
                    r["duplicate"] = "existing"
                elif key in seen:
                    r["duplicate"] = "in_file"
                seen.add(key)
        return {
            "format": fmt,
            "total": len(results),
            "valid": sum(1 for r in results if not r["errors"]),
            "invalid": sum(1 for r in results if r["errors"]),
            "duplicates": sum(1 for r in results if r["duplicate"]),
            "items": results,
        }

    @route("POST", "/api/import/commit")
    def api_import_commit(self, conn, p):
        d, fmt, content = self._import_input()
        results = importers.analyze(fmt, content, (d.get("default_domain") or "").strip())
        invalid = [r for r in results if r["errors"]]
        if invalid and not d.get("skip_invalid"):
            raise ApiError(422, f"{len(invalid)}件にエラーがあります。修正するか、エラー行を除外して登録してください。")
        bk = backup.create_backup(conn, self.app.data_dir, "before-import")
        created, skipped = [], 0
        seen = set()
        with transaction(conn):
            for r in results:
                if r["errors"]:
                    continue
                key = (r["data"]["domain"].lower(), r["data"]["title"], r["data"]["prompt"])
                if d.get("skip_duplicates", True) and (key in seen or repo.find_duplicate(conn, *key)):
                    skipped += 1
                    continue
                seen.add(key)
                created.append(repo.create_question(conn, r["data"], is_sample=bool(d.get("as_sample")))["id"])
        return {"created": len(created), "skipped_duplicates": skipped, "skipped_invalid": len(invalid), "ids": created, "backup": bk}

    # ------------------------------------------------------------ エクスポート・バックアップ
    @route("GET", "/api/export")
    def api_export(self, conn, p):
        scope = p.get("scope") or "all"
        if scope not in ("all", "real", "sample"):
            raise ApiError(400, "scope は all / real / sample のいずれかです。")
        data = backup.dump(conn, scope)
        from datetime import datetime

        name = f"active-recall-studio-{scope}-{datetime.now().strftime('%Y%m%d-%H%M%S')}.json"
        self.send_download(json.dumps(data, ensure_ascii=False, indent=1), name, "application/json; charset=utf-8")

    @route("GET", "/api/export/questions")
    def api_export_questions(self, conn, p):
        fmt = p.get("format") or "json"
        params = {"archived": "0", "sample": p.get("scope") or "real", "domain": p.get("domain"), "sort": "domain", "order": "asc", "limit": 1000}
        items, offset = [], 0
        while True:
            res = repo.search_questions(conn, {**params, "offset": offset})
            items += [repo.get_question(conn, q["id"]) for q in res["items"]]
            offset += len(res["items"])
            if offset >= res["total"] or not res["items"]:
                break
        if fmt == "json":
            self.send_download(importers.export_json(items), "questions.json", "application/json; charset=utf-8")
        elif fmt == "csv":
            self.send_download(importers.export_csv(items), "questions.csv", "text/csv; charset=utf-8")
        elif fmt == "md":
            self.send_download(importers.export_markdown(items), "questions.md", "text/markdown; charset=utf-8")
        else:
            raise ApiError(400, "format は json / csv / md のいずれかです。")

    @route("GET", "/api/backups")
    def api_backups(self, conn, p):
        return {"items": backup.list_backups(self.app.data_dir), "dir": str(backup.backup_dir(self.app.data_dir))}

    @route("POST", "/api/backups")
    def api_backup_create(self, conn, p):
        return backup.create_backup(conn, self.app.data_dir, "manual")

    @route("POST", "/api/restore")
    def api_restore(self, conn, p):
        d = self.read_json()
        if d.get("name"):
            data = backup.read_backup(self.app.data_dir, d["name"])
        elif isinstance(d.get("content"), str):
            try:
                data = json.loads(d["content"])
            except json.JSONDecodeError:
                raise ApiError(400, "バックアップファイルのJSONが不正です。")
        else:
            raise ApiError(400, "復元するバックアップを指定してください。")
        backup.validate_dump(data)
        bk = backup.create_backup(conn, self.app.data_dir, "before-restore")
        counts = backup.restore(conn, data)
        return {"restored": counts, "backup": bk}

    # ------------------------------------------------------------ サンプル
    @route("POST", "/api/samples/load")
    def api_samples_load(self, conn, p):
        items = json.loads(SAMPLE_FILE.read_text(encoding="utf-8"))["questions"]
        created = skipped = 0
        with transaction(conn):
            for raw in items:
                q, errors, _ = normalize_question(raw)
                if errors:
                    raise ApiError(500, "サンプルデータに不備があります: " + "; ".join(errors))
                if repo.find_duplicate(conn, q["domain"], q["title"], q["prompt"]):
                    skipped += 1
                    continue
                repo.create_question(conn, raw, is_sample=True)
                created += 1
        return {"created": created, "skipped": skipped}

    @route("POST", "/api/samples/remove")
    def api_samples_remove(self, conn, p):
        if self.read_json().get("confirm") != "サンプル削除":
            raise ApiError(400, "確認文字列が一致しません。")
        bk = backup.create_backup(conn, self.app.data_dir, "before-sample-removal")
        with transaction(conn):
            ids = "SELECT id FROM questions WHERE is_sample=1"
            n_att = conn.execute(f"DELETE FROM attempts WHERE question_id IN ({ids})").rowcount
            conn.execute(f"DELETE FROM review_state WHERE question_id IN ({ids})")
            n_q = conn.execute("DELETE FROM questions WHERE is_sample=1").rowcount
            n_d = conn.execute(
                "DELETE FROM domains WHERE is_sample=1 AND NOT EXISTS (SELECT 1 FROM questions q WHERE q.domain_id=domains.id)"
            ).rowcount
            # 実データが残った分野は実データの分野として扱う
            conn.execute("UPDATE domains SET is_sample=0 WHERE is_sample=1")
        return {"removed_questions": n_q, "removed_attempts": n_att, "removed_domains": n_d, "backup": bk}


def make_server(data_dir: Path, host: str = "127.0.0.1", port: int = 8765, quiet: bool = False) -> ThreadingHTTPServer:
    app = App(data_dir)
    handler = type("BoundHandler", (Handler,), {"app": app, "quiet": quiet})
    srv = ThreadingHTTPServer((host, port), handler)
    srv.daemon_threads = True
    srv.allow_any_host = host not in ("127.0.0.1", "localhost", "::1")  # type: ignore[attr-defined]
    return srv


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Active Recall Studio を起動します。")
    parser.add_argument("--host", default=os.environ.get("ARS_HOST", "127.0.0.1"), help="待受アドレス(既定: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=int(os.environ.get("ARS_PORT", "8765")), help="ポート番号(既定: 8765)")
    parser.add_argument("--data-dir", default=os.environ.get("ARS_DATA_DIR", str(BASE_DIR / "data")), help="データ保存先")
    parser.add_argument("--no-browser", action="store_true", help="ブラウザを自動で開かない")
    args = parser.parse_args(argv)
    if sys.version_info < (3, 10):
        print("Python 3.10 以上が必要です。", file=sys.stderr)
        return 1
    if args.host not in ("127.0.0.1", "localhost", "::1"):
        print("警告: ローカル以外のアドレスで待ち受けます。認証機能はないため、信頼できるネットワークでのみ使用してください。", file=sys.stderr)
    try:
        srv = make_server(Path(args.data_dir), args.host, args.port)
    except OSError as e:
        print(f"起動できません(ポート {args.port} が使用中の可能性があります): {e}", file=sys.stderr)
        return 1
    url = f"http://{'localhost' if args.host in ('127.0.0.1', '::1') else args.host}:{args.port}/"
    print(f"Active Recall Studio {__version__} を起動しました: {url}")
    print(f"データ保存先: {Path(args.data_dir).resolve()}")
    print("終了するには Ctrl+C を押してください。")
    if not args.no_browser:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\n終了しました。")
    finally:
        srv.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
