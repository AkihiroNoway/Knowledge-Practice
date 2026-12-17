"""HTTP サーバ(標準ライブラリ http.server)と JSON API。

既定では 127.0.0.1 のみで待ち受ける(外部公開しない)。
DNS リバインディング対策として Host ヘッダを検査し、
状態変更リクエストでは Origin ヘッダが同一オリジンであることを確認する。
"""
from __future__ import annotations

import argparse
import json
import mimetypes
import os
import re
import sys
import traceback
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, urlparse

from . import APP_NAME, __version__, builder, quality, stats
from .backup import BackupManager
from .db import Database
from .export_service import build_export
from .exporters import csv_io
from .master import seed_master
from .repository import STATUSES, NotFound, Repository, ValidationError

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATIC_DIR = os.path.join(BASE_DIR, "static")
SAMPLE_PATH = os.path.join(BASE_DIR, "sample", "sample_questions.json")
MAX_BODY = 30 * 1024 * 1024


class App:
    """アプリケーション本体(HTTP 非依存。テストから直接利用できる)。"""

    def __init__(self, data_dir: str):
        self.data_dir = os.path.abspath(data_dir)
        os.makedirs(self.data_dir, exist_ok=True)
        self.db = Database(os.path.join(self.data_dir, "studio.db"))
        seed_master(self.db)
        self.repo = Repository(self.db)
        self.backups = BackupManager(self.repo, os.path.join(self.data_dir, "backups"))
        self.export_dir = os.path.join(self.data_dir, "exports")

    # ---- 複合ビュー
    def meta(self) -> dict:
        return {
            "app": APP_NAME, "version": __version__, "exams": self.repo.exams(), "syllabus": self.repo.syllabus(),
            "statuses": STATUSES, "settings": self.repo.settings(), "checks": {k: {"severity": v[0], "title": v[1]}
                                                                               for k, v in quality.CHECK_CATALOG.items()},
            "levels": stats.LEVEL_LABELS, "data_dir": self.data_dir,
        }

    def question_detail(self, qid: int) -> dict:
        q = self.repo.get_question(qid)
        settings = self.repo.settings()
        st = stats.compute_item_stats(self.db, settings, [qid])[qid]
        issues = self.repo.question_issues(q, settings, st)
        issues += [i for i in quality.check_bank(self.repo.all_questions(), settings)
                   if i["question_id"] == qid or q["public_id"] in i["related"]]
        return {
            "question": q, "issues": issues, "stats": st,
            "distractor_flags": stats.distractor_flags(q["choices"], st["choice_counts"], st["n"],
                                                       int(settings.get("min_sample_size", 10))),
            "usage": self.repo.usage_history(qid), "revisions": [
                {k: v for k, v in r.items() if k != "snapshot_json"} for r in self.repo.revisions(qid)],
            "review_logs": self.repo.review_logs(qid),
        }

    def preview_check(self, q: dict) -> list[dict]:
        settings = self.repo.settings()
        q = {**q, "id": q.get("id"), "public_id": q.get("public_id") or "(編集中)"}
        issues = self.repo.question_issues(q, settings)
        others = [o for o in self.repo.all_questions() if o["id"] != q.get("id")]
        for i in quality.check_bank(others + [q], settings):
            if i["public_id"] == q["public_id"] or q["public_id"] in i["related"]:
                issues.append(i)
        return issues

    def quality_report(self, include_info: bool = True) -> dict:
        settings = self.repo.settings()
        qs = self.repo.all_questions()
        st = stats.compute_item_stats(self.db, settings, [q["id"] for q in qs])
        issues = []
        for q in qs:
            issues += self.repo.question_issues(q, settings, st.get(q["id"]))
        issues += quality.check_bank(qs, settings)
        if not include_info:
            issues = [i for i in issues if i["severity"] != quality.INFO]
        return {"issues": issues, "summary": quality.summarize(issues), "checked": len(qs)}

    def analytics(self) -> dict:
        settings = self.repo.settings()
        qs = self.repo.all_questions()
        st = stats.compute_item_stats(self.db, settings, [q["id"] for q in qs])
        syl = {s["id"]: s for s in self.repo.syllabus()}
        min_n = int(settings.get("min_sample_size", 10))
        rows = []
        for q in qs:
            t = st[q["id"]]
            s = syl.get(q["syllabus_item_id"]) or {}
            rows.append({
                "id": q["id"], "public_id": q["public_id"], "exam_code": q["exam_code"], "is_sample": q["is_sample"],
                "syllabus": f"{s.get('code', '')} {s.get('title', '')}".strip(), "field": s.get("field", ""),
                "estimated": q["estimated_difficulty"], "measured": t["measured_level"], "p": t["p"], "n": t["n"],
                "n_app": t["n_app"], "n_import": t["n_import"], "discrimination": t["discrimination"],
                "gap": (t["measured_level"] - q["estimated_difficulty"]) if (t["measured_level"] and q["estimated_difficulty"]) else None,
                "flags": stats.distractor_flags(q["choices"], t["choice_counts"], t["n"], min_n),
            })
        pairs = [(r["estimated"], r["measured"]) for r in rows if r["estimated"] and r["measured"]]
        matrix = {f"{e}-{m}": 0 for e in range(1, 6) for m in range(1, 6)}
        for e, m in pairs:
            matrix[f"{e}-{m}"] += 1
        exact = sum(1 for e, m in pairs if e == m)
        within1 = sum(1 for e, m in pairs if abs(e - m) <= 1)
        return {"rows": rows, "matrix": matrix, "compared": len(pairs),
                "exact_rate": exact / len(pairs) if pairs else None,
                "within1_rate": within1 / len(pairs) if pairs else None, "min_sample_size": min_n}

    def duplicate(self, qid: int) -> dict:
        q = self.repo.get_question(qid)
        data = {k: q[k] for k in ("exam_code", "syllabus_item_id", "syllabus_detail", "learning_objective", "stem",
                                  "choices", "explanation", "estimated_difficulty", "prerequisites", "author",
                                  "originality_basis", "tags")}
        data["stem"] = data["stem"] + "\n(複製: 内容を変更してください)"
        data["originality_declared"] = False
        return self.repo.create_question(data, is_sample=q["is_sample"])

    def take_view(self, mid: int) -> dict:
        m = self.repo.get_mock_exam(mid)
        return {"id": m["id"], "title": m["title"], "time_limit_min": m["time_limit_min"], "exam_code": m["exam_code"],
                "questions": [{"id": q["id"], "stem": q["stem"],
                               "choices": [{"label": c["label"], "text": c["text"]} for c in q["choices"]]}
                              for q in m["questions"]]}

    def attempt_review(self, mid: int, result: dict) -> dict:
        m = self.repo.get_mock_exam(mid)
        qmap = {q["id"]: q for q in m["questions"]}
        for r in result["results"]:
            q = qmap[r["question_id"]]
            r["correct"] = [c["label"] for c in q["choices"] if c["is_correct"]]
            r["explanation"] = q["explanation"]
            r["choices"] = q["choices"]
            r["public_id"] = q["public_id"]
        return result


# ---------------------------------------------------------------- HTTP
ROUTES: list[tuple[str, re.Pattern, str]] = []


def route(method: str, pattern: str):
    def deco(fn):
        ROUTES.append((method, re.compile("^" + pattern + "$"), fn.__name__))
        return fn
    return deco


class Handler(BaseHTTPRequestHandler):
    app: App = None  # type: ignore
    server_version = "EQS/" + __version__
    allowed_hosts: set[str] = set()

    def log_message(self, fmt, *args):  # 標準エラーへの冗長なアクセスログを抑制
        if os.environ.get("EQS_ACCESS_LOG"):
            super().log_message(fmt, *args)

    # ---- 共通
    def _send(self, status: int, body: bytes, ctype: str, extra: dict | None = None):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, obj, status=200):
        self._send(status, json.dumps(obj, ensure_ascii=False, default=str).encode("utf-8"),
                   "application/json; charset=utf-8")

    def _error(self, status: int, errors):
        if isinstance(errors, str):
            errors = [errors]
        self._json({"ok": False, "errors": errors}, status)

    def _host_ok(self) -> bool:
        host = (self.headers.get("Host") or "").lower()
        return host in self.allowed_hosts

    def _origin_ok(self) -> bool:
        origin = self.headers.get("Origin")
        if not origin:
            return True
        return urlparse(origin).netloc.lower() in self.allowed_hosts

    def _body(self) -> bytes:
        n = int(self.headers.get("Content-Length") or 0)
        if n > MAX_BODY:
            raise ValidationError(["リクエストが大きすぎます(上限 30MB)。"])
        return self.rfile.read(n) if n else b""

    def _jbody(self) -> dict:
        raw = self._body()
        if not raw:
            return {}
        try:
            return json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            raise ValidationError(["JSON の形式が不正です。"])

    def _dispatch(self, method: str):
        if not self._host_ok():
            return self._error(403, "許可されていない Host ヘッダです。")
        if method != "GET" and not self._origin_ok():
            return self._error(403, "異なるオリジンからの変更要求は拒否されました。")
        url = urlparse(self.path)
        path = url.path
        self.query = {k: v[-1] for k, v in parse_qs(url.query).items()}
        if not path.startswith("/api/"):
            return self._static(path) if method in ("GET", "HEAD") else self._error(405, "Method Not Allowed")
        for m, pat, name in ROUTES:
            if m != method:
                continue
            mo = pat.match(path)
            if mo:
                try:
                    return getattr(self, name)(*mo.groups())
                except ValidationError as e:
                    return self._json({"ok": False, "errors": e.errors}, 400)
                except NotFound as e:
                    return self._error(404, str(e))
                except (ValueError, KeyError, TypeError) as e:
                    return self._error(400, f"入力が不正です: {e}")
                except Exception:  # pragma: no cover - 予期しない障害
                    traceback.print_exc()
                    return self._error(500, "内部エラーが発生しました。ログを確認してください。")
        return self._error(404, "API が見つかりません。")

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

    def _static(self, path: str):
        if path in ("/", "/index.html"):
            path = "/index.html"
        rel = os.path.normpath(path.lstrip("/"))
        full = os.path.join(STATIC_DIR, rel)
        if rel.startswith("..") or not os.path.abspath(full).startswith(STATIC_DIR) or not os.path.isfile(full):
            return self._error(404, "Not Found")
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript",):
            ctype += "; charset=utf-8"
        with open(full, "rb") as f:
            body = f.read()
        csp = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'"
        self._send(200, body, ctype, {"Content-Security-Policy": csp})

    def _download(self, fname: str, ctype: str, data: bytes):
        disp = f"attachment; filename=\"export\"; filename*=UTF-8''{quote(fname)}"
        self._send(200, data, ctype, {"Content-Disposition": disp})

    # ---- API
    A = property(lambda self: self.app)

    @route("GET", r"/api/meta")
    def api_meta(self):
        self._json(self.A.meta())

    @route("GET", r"/api/dashboard")
    def api_dashboard(self):
        d = self.A.repo.dashboard()
        q = self.A.quality_report(include_info=False)
        d["quality"] = q["summary"]
        self._json(d)

    @route("GET", r"/api/questions")
    def api_questions(self):
        self._json({"items": self.A.repo.list_questions(self.query)})

    @route("POST", r"/api/questions")
    def api_create(self):
        b = self._jbody()
        q = self.A.repo.create_question(b, is_sample=bool(b.get("is_sample")))
        self._json({"ok": True, "question": q}, 201)

    @route("GET", r"/api/questions/(\d+)")
    def api_get(self, qid):
        self._json(self.A.question_detail(int(qid)))

    @route("PUT", r"/api/questions/(\d+)")
    def api_update(self, qid):
        b = self._jbody()
        q = self.A.repo.update_question(int(qid), b, b.get("change_note", ""))
        self._json({"ok": True, "question": q})

    @route("POST", r"/api/questions/(\d+)/status")
    def api_status(self, qid):
        b = self._jbody()
        q = self.A.repo.set_status(int(qid), b.get("status"), b.get("reviewer", ""), b.get("comment", ""))
        self._json({"ok": True, "question": q})

    @route("POST", r"/api/questions/bulk-status")
    def api_bulk_status(self):
        b = self._jbody()
        done, failed = [], []
        for qid in b.get("ids") or []:
            try:
                self.A.repo.set_status(int(qid), b.get("status"), b.get("reviewer", ""), b.get("comment", "一括変更"))
                done.append(qid)
            except ValidationError as e:
                failed.append({"id": qid, "errors": e.errors})
        self._json({"ok": True, "done": done, "failed": failed})

    @route("POST", r"/api/questions/(\d+)/delete")
    def api_trash(self, qid):
        self.A.repo.soft_delete(int(qid))
        self._json({"ok": True})

    @route("POST", r"/api/questions/(\d+)/restore")
    def api_restore(self, qid):
        self._json({"ok": True, "question": self.A.repo.restore(int(qid))})

    @route("POST", r"/api/questions/(\d+)/purge")
    def api_purge(self, qid):
        q = self.A.repo.get_question(int(qid))
        if not q["deleted_at"]:
            raise ValidationError(["完全削除はゴミ箱内の問題のみ可能です。"])
        bk = self.A.backups.create("before-purge")
        self.A.repo.purge(int(qid))
        self._json({"ok": True, "backup": bk["name"]})

    @route("POST", r"/api/questions/(\d+)/duplicate")
    def api_duplicate(self, qid):
        self._json({"ok": True, "question": self.A.duplicate(int(qid))}, 201)

    @route("POST", r"/api/questions/(\d+)/revert")
    def api_revert(self, qid):
        b = self._jbody()
        self._json({"ok": True, "question": self.A.repo.revert(int(qid), int(b["revision_id"]))})

    @route("POST", r"/api/check/preview")
    def api_check_preview(self):
        self._json({"issues": self.A.preview_check(self._jbody())})

    @route("GET", r"/api/quality")
    def api_quality(self):
        self._json(self.A.quality_report())

    @route("GET", r"/api/analytics")
    def api_analytics(self):
        self._json(self.A.analytics())

    # シラバス・設定
    @route("POST", r"/api/syllabus")
    def api_syl_create(self):
        self._json({"ok": True, "item": self.A.repo.save_syllabus_item(self._jbody())}, 201)

    @route("PUT", r"/api/syllabus/(\d+)")
    def api_syl_update(self, sid):
        self._json({"ok": True, "item": self.A.repo.save_syllabus_item(self._jbody(), int(sid))})

    @route("DELETE", r"/api/syllabus/(\d+)")
    def api_syl_delete(self, sid):
        self.A.repo.delete_syllabus_item(int(sid))
        self._json({"ok": True})

    @route("PUT", r"/api/settings")
    def api_settings(self):
        self._json({"ok": True, "settings": self.A.repo.update_settings(self._jbody())})

    # 模擬試験
    @route("POST", r"/api/builder/preview")
    def api_build(self):
        res = builder.build(self.A.repo, self._jbody())
        self._json(res, 200 if res["ok"] else 400)

    @route("GET", r"/api/mock-exams")
    def api_mocks(self):
        self._json({"items": self.A.repo.list_mock_exams()})

    @route("POST", r"/api/mock-exams")
    def api_mock_create(self):
        b = self._jbody()
        ids = [int(x) for x in b.get("question_ids") or []]
        qs = [self.A.repo.get_question(i) for i in ids]
        is_sample = bool(qs) and all(q["is_sample"] for q in qs)
        m = self.A.repo.save_mock_exam(b.get("title", ""), b.get("exam_code", ""), int(b.get("time_limit_min") or 0),
                                       ids, b.get("conditions") or {}, b.get("report") or {}, is_sample)
        self._json({"ok": True, "mock_exam": m}, 201)

    @route("GET", r"/api/mock-exams/(\d+)")
    def api_mock_get(self, mid):
        m = self.A.repo.get_mock_exam(int(mid))
        self._json(m)

    @route("DELETE", r"/api/mock-exams/(\d+)")
    def api_mock_delete(self, mid):
        self.A.repo.delete_mock_exam(int(mid))
        self._json({"ok": True})

    @route("GET", r"/api/mock-exams/(\d+)/take")
    def api_take(self, mid):
        self._json(self.A.take_view(int(mid)))

    @route("POST", r"/api/mock-exams/(\d+)/attempts")
    def api_attempt(self, mid):
        b = self._jbody()
        res = self.A.repo.record_attempt(int(mid), b.get("answers") or {}, b.get("taker_label", ""), b.get("started_at"))
        self._json({"ok": True, **self.A.attempt_review(int(mid), res)})

    @route("POST", r"/api/results/import")
    def api_results_import(self):
        b = self._jbody()
        rows = csv_io.parse_results(b.get("csv", ""))
        if not rows:
            raise ValidationError(["取り込む行がありません。"])
        self.A.backups.create("before-results-import")
        self._json({"ok": True, **self.A.repo.import_results(rows)})

    # 出力・取込
    @route("POST", r"/api/export")
    def api_export(self):
        fname, ctype, data = build_export(self.A.repo, self._jbody(), self.A.export_dir)
        self._download(fname, ctype, data)

    @route("POST", r"/api/import/csv")
    def api_import_csv(self):
        b = self._jbody()
        items, errors = csv_io.parse_questions(b.get("csv", ""))
        if errors:
            raise ValidationError(errors)
        if not items:
            raise ValidationError(["取り込む行がありません。"])
        self._json({"ok": True, **self.A.backups.import_question_dicts(items, reason="import-csv")})

    @route("POST", r"/api/import/json")
    def api_import_json(self):
        b = self._jbody()
        self._json({"ok": True, **self.A.backups.import_questions_json(b.get("payload"))})

    # バックアップ
    @route("GET", r"/api/backups")
    def api_backups(self):
        self._json({"items": self.A.backups.list(), "dir": self.A.backups.dir})

    @route("POST", r"/api/backups")
    def api_backup_create(self):
        self._json({"ok": True, "backup": self.A.backups.create("manual")}, 201)

    @route("POST", r"/api/backups/restore")
    def api_backup_restore(self):
        self._json({"ok": True, **self.A.backups.restore(self._jbody().get("name", ""))})

    @route("POST", r"/api/backups/upload")
    def api_backup_upload(self):
        self._json({"ok": True, **self.A.backups.restore_uploaded(self._body())})

    @route("GET", r"/api/backups/json")
    def api_backup_json(self):
        data = json.dumps(self.A.backups.export_json(), ensure_ascii=False, indent=1, default=str).encode("utf-8")
        from datetime import datetime
        self._download(f"eqs-backup-{datetime.now().strftime('%Y%m%d-%H%M%S')}.json",
                       "application/json; charset=utf-8", data)

    @route("POST", r"/api/samples/load")
    def api_samples_load(self):
        self._json({"ok": True, **self.A.backups.load_samples(SAMPLE_PATH)})

    @route("POST", r"/api/samples/remove")
    def api_samples_remove(self):
        self._json({"ok": True, **self.A.backups.remove_samples()})


def make_server(app: App, host: str = "127.0.0.1", port: int = 8765) -> ThreadingHTTPServer:
    handler = type("BoundHandler", (Handler,), {"app": app})
    srv = ThreadingHTTPServer((host, port), handler)
    real_port = srv.server_address[1]
    names = {"localhost", "127.0.0.1", "[::1]"}
    if host not in ("127.0.0.1", "localhost", "::1", "0.0.0.0"):
        names.add(host)
    extra = os.environ.get("EQS_ALLOWED_HOSTS", "")
    names |= {h.strip().lower() for h in extra.split(",") if h.strip()}
    handler.allowed_hosts = {f"{n}:{real_port}" for n in names} | ({n for n in names} if real_port == 80 else set())
    return srv


def main(argv=None):
    ap = argparse.ArgumentParser(description=APP_NAME)
    ap.add_argument("--host", default=os.environ.get("EQS_HOST", "127.0.0.1"))
    ap.add_argument("--port", type=int, default=int(os.environ.get("EQS_PORT", "8765")))
    ap.add_argument("--data-dir", default=os.environ.get("EQS_DATA_DIR", os.path.join(BASE_DIR, "data")))
    ap.add_argument("--with-sample", action="store_true", help="サンプルデータが未投入なら投入する")
    ap.add_argument("--no-browser", action="store_true")
    a = ap.parse_args(argv)
    if a.host not in ("127.0.0.1", "localhost", "::1"):
        print("警告: ローカル以外のアドレスで待ち受けます。認証機能はありません。信頼できるネットワークでのみ使用してください。",
              file=sys.stderr)
    app = App(a.data_dir)
    if a.with_sample and not app.db.one("SELECT 1 FROM questions WHERE is_sample=1"):
        r = app.backups.load_samples(SAMPLE_PATH)
        print(f"サンプルデータを {r['created']} 問投入しました。")
    try:
        srv = make_server(app, a.host, a.port)
    except OSError as e:
        print(f"ポート {a.port} で待ち受けできません({e})。既に起動しているか、--port で別の番号を指定してください。",
              file=sys.stderr)
        app.db.close()
        sys.exit(2)
    url = f"http://{'127.0.0.1' if a.host in ('0.0.0.0', '127.0.0.1') else a.host}:{srv.server_address[1]}/"
    print(f"{APP_NAME} {__version__}\n  URL: {url}\n  データ: {app.data_dir}\n  終了: Ctrl+C")
    if not a.no_browser:
        try:
            webbrowser.open(url)
        except Exception:
            pass
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\n終了します。")
    finally:
        srv.server_close()
        app.db.close()


if __name__ == "__main__":
    main()
