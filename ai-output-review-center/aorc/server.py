"""HTTPサーバー (標準ライブラリ http.server)。

- 既定で 127.0.0.1 のみにバインドする(外部公開しない)。
- 変更系リクエストには独自ヘッダー X-AORC-Request を必須とし、CSRFを防ぐ。
- Host ヘッダーを検査し、DNSリバインディングを防ぐ。
"""

import json
import mimetypes
import os
import re
import sys
import threading
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

from . import ai_assist, analytics, backup, diffing, rules, transfer
from . import constants as C
from .db import connect, init_db
from .errors import AppError, Conflict, Forbidden, NotFound, ValidationError
from .services import Store

STATIC_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")
MAX_JSON_BODY = 10 * 1024 * 1024
MAX_UPLOAD_BODY = 512 * 1024 * 1024
ROUTES = []


def route(method, pattern):
    regex = re.compile("^" + re.sub(r"\{(\w+)\}", r"(?P<\1>\\d+)", pattern) + "$")

    def deco(fn):
        ROUTES.append((method, regex, fn))
        return fn
    return deco


class App:
    def __init__(self, data_dir, sample_path=None):
        self.data_dir = os.path.abspath(data_dir)
        os.makedirs(self.data_dir, exist_ok=True)
        self.db_path = os.path.join(self.data_dir, "aorc.db")
        init_db(self.db_path)
        self.sample_path = sample_path
        self.write_lock = threading.Lock()  # 復元など、DB全体を置き換える操作の排他


class Request:
    def __init__(self, app, handler, params, query, body):
        self.app = app
        self.handler = handler
        self.params = {k: int(v) for k, v in params.items()}
        self.query = query
        self.body = body
        self.conn = connect(app.db_path)
        self.store = Store(self.conn)
        actor = handler.headers.get("X-AORC-User", "")
        self.actor = unquote(actor)[:100] if actor else ""

    def json(self):
        if self.body is None or self.body == b"":
            return {}
        try:
            return json.loads(self.body.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise ValidationError("JSONの形式が不正です")

    def q(self, key, default=""):
        return self.query.get(key, [default])[0]


class Response:
    def __init__(self, body, status=200, content_type="application/json; charset=utf-8", filename=None):
        self.body = body
        self.status = status
        self.content_type = content_type
        self.filename = filename


def file_response(data, content_type, filename):
    if isinstance(data, str):
        data = data.encode("utf-8")
    return Response(data, content_type=content_type, filename=filename)


# ---------------------------------------------------------------------- ルート定義
@route("GET", "/api/meta")
def meta(req):
    enums = {k: [{"key": a, "label": b} for a, b in v] for k, v in C.ENUMS.items()}
    return {
        "app": C.APP_NAME, "version": C.APP_VERSION, "enums": enums,
        "criteria": req.store.list_criteria(), "defect_types": C.DEFECT_TYPE_SUGGESTIONS,
        "ai": ai_assist.status(), "settings": req.store.get_settings(),
        "sample_available": bool(req.app.sample_path and os.path.isfile(req.app.sample_path)),
        "data_dir": req.app.data_dir,
    }


@route("GET", "/api/dashboard")
def dashboard(req):
    return req.store.dashboard()


@route("GET", "/api/settings")
def get_settings(req):
    return req.store.get_settings()


@route("PUT", "/api/settings")
def put_settings(req):
    return req.store.update_settings(req.json())


# 評価基準
@route("GET", "/api/criteria")
def list_criteria(req):
    return req.store.list_criteria()


@route("POST", "/api/criteria")
def create_criterion(req):
    return req.store.create_criterion(req.json())


@route("PUT", "/api/criteria/{cid}")
def update_criterion(req):
    return req.store.update_criterion(req.params["cid"], req.json())


# 成果物
@route("GET", "/api/artifacts")
def list_artifacts(req):
    keys = ("q", "type", "status", "sample", "archived", "sort", "order")
    return req.store.list_artifacts({k: req.q(k) for k in keys if req.q(k) != ""})


@route("POST", "/api/artifacts")
def create_artifact(req):
    return req.store.create_artifact(req.json(), actor=req.actor)


@route("GET", "/api/artifacts/{aid}")
def get_artifact(req):
    return req.store.artifact_detail(req.params["aid"])


@route("PUT", "/api/artifacts/{aid}")
def update_artifact(req):
    return req.store.update_artifact(req.params["aid"], req.json(), actor=req.actor)


@route("DELETE", "/api/artifacts/{aid}")
def delete_artifact(req):
    a = req.store.get_artifact(req.params["aid"])
    data = req.json()
    if data.get("confirm_title") != a["title"]:
        raise ValidationError("削除を確定するには成果物のタイトルを正確に入力してください", {"field": "confirm_title"})
    req.conn.close()
    safety = backup.create_backup(req.app.db_path, req.app.data_dir, reason="before_delete")
    req.conn = connect(req.app.db_path)
    req.store = Store(req.conn)
    result = req.store.delete_artifact(req.params["aid"], actor=req.actor)
    result["safety_backup"] = safety["name"]
    return result


@route("GET", "/api/artifacts/{aid}/events")
def artifact_events(req):
    req.store.get_artifact(req.params["aid"])
    return req.store.events(req.params["aid"], limit=1000)


@route("GET", "/api/artifacts/{aid}/gate")
def artifact_gate(req):
    return req.store.evaluate_gate(req.params["aid"])


@route("PUT", "/api/artifacts/{aid}/criteria")
def set_criteria(req):
    return req.store.set_artifact_criteria(req.params["aid"], req.json(), actor=req.actor)


@route("POST", "/api/artifacts/{aid}/versions")
def add_version(req):
    return req.store.add_version(req.params["aid"], req.json(), actor=req.actor)


@route("GET", "/api/versions/{vid}")
def get_version(req):
    return req.store.get_version(req.params["vid"])


@route("PUT", "/api/versions/{vid}")
def update_version(req):
    return req.store.update_version(req.params["vid"], req.json(), actor=req.actor)


@route("DELETE", "/api/versions/{vid}")
def delete_version(req):
    return req.store.delete_version(req.params["vid"], actor=req.actor)


@route("POST", "/api/artifacts/{aid}/requirements")
def add_requirement(req):
    return req.store.add_requirement(req.params["aid"], req.json(), actor=req.actor)


@route("PUT", "/api/requirements/{rid}")
def update_requirement(req):
    return req.store.update_requirement(req.params["rid"], req.json(), actor=req.actor)


@route("DELETE", "/api/requirements/{rid}")
def delete_requirement(req):
    return req.store.delete_requirement(req.params["rid"], actor=req.actor)


# レビュー
@route("POST", "/api/artifacts/{aid}/reviews")
def create_review(req):
    return req.store.create_review(req.params["aid"], req.json(), actor=req.actor)


@route("GET", "/api/reviews/{rid}")
def get_review(req):
    return req.store.get_review(req.params["rid"])


@route("PUT", "/api/reviews/{rid}")
def update_review(req):
    return req.store.update_review(req.params["rid"], req.json(), actor=req.actor)


@route("POST", "/api/reviews/{rid}/complete")
def complete_review(req):
    return req.store.complete_review(req.params["rid"], actor=req.actor)


@route("POST", "/api/reviews/{rid}/reopen")
def reopen_review(req):
    return req.store.reopen_review(req.params["rid"], actor=req.actor)


@route("DELETE", "/api/reviews/{rid}")
def delete_review(req):
    return req.store.delete_review(req.params["rid"], actor=req.actor)


# 指摘
@route("GET", "/api/findings")
def list_findings(req):
    keys = ("artifact_id", "review_id", "version_id", "criterion_id", "severity", "priority", "source",
            "defect_type", "status", "sample", "q", "sort", "order", "ai_model", "artifact_type")
    params = {k: req.q(k) for k in keys if req.q(k) != ""}
    for k in ("artifact_id", "review_id", "version_id", "criterion_id"):
        if k in params and not params[k].isdigit():
            raise ValidationError(f"{k} は数値で指定してください")
    return req.store.list_findings(params)


@route("POST", "/api/reviews/{rid}/findings")
def add_finding(req):
    return req.store.add_finding(req.params["rid"], req.json(), actor=req.actor)


@route("GET", "/api/findings/{fid}")
def get_finding(req):
    return req.store.get_finding(req.params["fid"])


@route("PUT", "/api/findings/{fid}")
def update_finding(req):
    return req.store.update_finding(req.params["fid"], req.json(), actor=req.actor)


@route("POST", "/api/findings/{fid}/verify")
def verify_finding(req):
    return req.store.verify_finding(req.params["fid"], req.json(), actor=req.actor)


@route("POST", "/api/findings/{fid}/adopt")
def adopt_finding(req):
    return req.store.adopt_finding(req.params["fid"], req.json(), actor=req.actor)


@route("DELETE", "/api/findings/{fid}")
def delete_finding(req):
    return req.store.delete_finding(req.params["fid"], actor=req.actor)


# 完成判定
@route("POST", "/api/artifacts/{aid}/decisions")
def create_decision(req):
    return req.store.record_decision(req.params["aid"], req.json(), actor=req.actor)


# 差分
def _diff_versions(req):
    try:
        a_id, b_id = int(req.q("from")), int(req.q("to"))
    except ValueError:
        raise ValidationError("from と to にバージョンIDを指定してください")
    a, b = req.store.get_version(a_id), req.store.get_version(b_id)
    if a["artifact_id"] != b["artifact_id"]:
        raise ValidationError("同じ成果物のバージョン同士を比較してください")
    return a, b


@route("GET", "/api/diff")
def diff(req):
    a, b = _diff_versions(req)
    result = diffing.compute_diff(a["content"], b["content"], ignore_whitespace=req.q("ignore_ws") == "1")
    meta_keys = ("id", "version_no", "version_label", "ai_model", "generated_at", "change_note", "prompt", "created_by")
    result["from"] = {k: a[k] for k in meta_keys}
    result["to"] = {k: b[k] for k in meta_keys}
    result["prompt_changed"] = a["prompt"] != b["prompt"]
    result["findings"] = [f for f in req.store.list_findings({"artifact_id": a["artifact_id"], "sort": "no", "order": "asc"})
                          if f["found_version_no"] <= max(a["version_no"], b["version_no"])
                          and f["status"] not in ("candidate", "rejected")]
    return result


@route("GET", "/api/diff.txt")
def diff_text(req):
    a, b = _diff_versions(req)
    text = diffing.unified_text(a["content"], b["content"], a["version_label"], b["version_label"])
    return file_response(text or "(差分なし)\n", "text/plain; charset=utf-8",
                         f"diff-{a['version_label']}-{b['version_label']}.diff")


# 自動ルールチェック・AI補助
def _target_version(req, aid, data):
    vid = data.get("version_id")
    if vid in (None, ""):
        v = req.store.latest_version(aid)
        if not v:
            raise ValidationError("バージョンが登録されていません")
        return v
    try:
        v = req.store.get_version(int(vid))
    except (TypeError, ValueError):
        raise ValidationError("version_id が不正です")
    if v["artifact_id"] != aid:
        raise ValidationError("対象バージョンがこの成果物に属していません")
    return v


@route("POST", "/api/artifacts/{aid}/rule-check")
def rule_check(req):
    aid = req.params["aid"]
    req.store.get_artifact(aid)
    v = _target_version(req, aid, req.json())
    selected = req.store.selected_criteria(aid)
    keys = [c["key"] for c in selected] if selected else None
    hits = rules.run_rules(v["content"], v["content_format"], keys)
    review = req.store.create_review(aid, {"version_id": v["id"], "review_type": "rule"}, actor=req.actor)
    crit = {c["key"]: c["id"] for c in req.store.list_criteria()}
    for h in hits:
        req.store.add_finding(review["id"], {**h, "criterion_id": crit.get(h["criterion_key"])}, actor=req.actor)
    req.store.update_review(review["id"], {"summary": f"自動ルールチェック: {len(hits)}件の候補を検出(誤検出を含む可能性があります)"},
                            actor=req.actor)
    req.store.complete_review(review["id"], actor=req.actor)
    return req.store.get_review(review["id"])


@route("GET", "/api/artifacts/{aid}/ai-prompt")
def ai_prompt(req):
    aid = req.params["aid"]
    a = req.store.get_artifact(aid)
    v = _target_version(req, aid, {"version_id": req.q("version_id") or None})
    mode = "self" if req.q("mode") == "self" else "assist"
    criteria = req.store.selected_criteria(aid) or req.store.list_criteria(include_inactive=False)
    prompt = ai_assist.build_prompt(a, v, req.store.list_requirements(aid), criteria, mode)
    return {"prompt": prompt, "confidential": a["confidentiality"] == "confidential", "version_id": v["id"]}


def _apply_ai_result(req, aid, v, mode, parsed, reviewer):
    rtype = "ai_self" if mode == "self" else "ai_assist"
    review = req.store.create_review(aid, {"version_id": v["id"], "review_type": rtype, "reviewer": reviewer},
                                     actor=req.actor)
    for f in parsed["findings"]:
        req.store.add_finding(review["id"], f, actor=req.actor)
    req.store.update_review(review["id"], {"summary": parsed["summary"], "scores": parsed["scores"]}, actor=req.actor)
    req.store.complete_review(review["id"], actor=req.actor)
    result = req.store.get_review(review["id"])
    result["skipped"] = parsed["skipped"]
    return result


@route("POST", "/api/artifacts/{aid}/ai-import")
def ai_import(req):
    aid = req.params["aid"]
    req.store.get_artifact(aid)
    data = req.json()
    v = _target_version(req, aid, data)
    mode = "self" if data.get("mode") == "self" else "assist"
    criteria = req.store.list_criteria()
    parsed = ai_assist.parse_response(data.get("text", ""), criteria)
    reviewer = str(data.get("reviewer") or "").strip()[:100] or (v["ai_model"] if mode == "self" else "") or "AI(手動取込)"
    return _apply_ai_result(req, aid, v, mode, parsed, reviewer)


@route("POST", "/api/artifacts/{aid}/ai-run")
def ai_run(req):
    aid = req.params["aid"]
    a = req.store.get_artifact(aid)
    data = req.json()
    v = _target_version(req, aid, data)
    if a["confidentiality"] == "confidential" and data.get("allow_confidential") is not True:
        raise Forbidden("機密区分の成果物は外部AI APIに送信しません。送信を許可する場合は明示的に確認してください。")
    mode = "self" if data.get("mode") == "self" else "assist"
    criteria_sel = req.store.selected_criteria(aid) or req.store.list_criteria(include_inactive=False)
    prompt = ai_assist.build_prompt(a, v, req.store.list_requirements(aid), criteria_sel, mode)
    model = (req.store.get_settings().get("ai_model") or "").strip() or None
    req.conn.close()  # API呼び出し中はDB接続を保持しない
    text, used_model = ai_assist.call_api(prompt, model)
    req.conn = connect(req.app.db_path)
    req.store = Store(req.conn)
    parsed = ai_assist.parse_response(text, req.store.list_criteria())
    return _apply_ai_result(req, aid, v, mode, parsed, f"{used_model}(API)")


# 分析・改善
@route("GET", "/api/analytics")
def get_analytics(req):
    return analytics.analyze(req.conn, sample=req.q("sample", "all"), since=req.q("since"))


@route("GET", "/api/analytics.md")
def analytics_md(req):
    result = analytics.analyze(req.conn, sample=req.q("sample", "all"), since=req.q("since"))
    return file_response(analytics.to_markdown(result), "text/markdown; charset=utf-8", "aorc-analysis.md")


@route("GET", "/api/improvements")
def list_improvements(req):
    return req.store.list_improvements({k: req.q(k) for k in ("status", "target") if req.q(k)})


@route("POST", "/api/improvements")
def create_improvement(req):
    return req.store.create_improvement(req.json(), actor=req.actor)


@route("PUT", "/api/improvements/{iid}")
def update_improvement(req):
    return req.store.update_improvement(req.params["iid"], req.json(), actor=req.actor)


@route("DELETE", "/api/improvements/{iid}")
def delete_improvement(req):
    return req.store.delete_improvement(req.params["iid"], actor=req.actor)


@route("GET", "/api/events")
def all_events(req):
    return req.store.events(limit=300)


# エクスポート・インポート・バックアップ
@route("GET", "/api/export.json")
def export_json(req):
    data = transfer.export_data(req.conn, redact_confidential=req.q("redact") == "1",
                                include_samples=req.q("samples", "1") == "1")
    stamp = data["exported_at"][:19].replace(":", "").replace("-", "")
    return file_response(transfer.to_json_bytes(data), "application/json; charset=utf-8", f"aorc-export-{stamp}.json")


@route("GET", "/api/artifacts/{aid}/export.json")
def export_artifact_json(req):
    req.store.get_artifact(req.params["aid"])
    data = transfer.export_data(req.conn, redact_confidential=req.q("redact") == "1", artifact_ids=[req.params["aid"]])
    return file_response(transfer.to_json_bytes(data), "application/json; charset=utf-8",
                         f"aorc-artifact-{req.params['aid']}.json")


@route("GET", "/api/findings.csv")
def findings_csv(req):
    keys = ("artifact_id", "severity", "priority", "source", "status", "sample", "q", "criterion_id")
    rows = req.store.list_findings({k: req.q(k) for k in keys if req.q(k) != ""})
    return file_response(transfer.findings_csv(rows), "text/csv; charset=utf-8", "aorc-findings.csv")


@route("GET", "/api/artifacts/{aid}/report.md")
def artifact_report(req):
    detail = req.store.artifact_detail(req.params["aid"])
    md = transfer.artifact_report_md(detail, req.store.events(req.params["aid"], limit=1000))
    return file_response(md, "text/markdown; charset=utf-8", f"aorc-report-{req.params['aid']}.md")


@route("POST", "/api/import")
def import_json(req):
    data = req.json()
    payload = data.get("data")
    if not isinstance(payload, dict):
        raise ValidationError("取り込むデータ(data)を指定してください")
    mode = data.get("as")
    force = True if mode == "sample" else False if mode == "real" else None
    req.conn.close()
    safety = backup.create_backup(req.app.db_path, req.app.data_dir, reason="before_import")
    req.conn = connect(req.app.db_path)
    counts = transfer.import_data(req.conn, payload, force_sample=force)
    return {"imported": counts, "safety_backup": safety["name"]}


@route("POST", "/api/sample/load")
def load_sample(req):
    path = req.app.sample_path
    if not path or not os.path.isfile(path):
        raise NotFound("サンプルデータファイルが見つかりません")
    if req.conn.execute("SELECT COUNT(*) FROM artifacts WHERE is_sample=1").fetchone()[0]:
        raise Conflict("サンプルデータは既に読み込まれています。再読込する場合は先にサンプルを削除してください。")
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    return {"imported": transfer.import_data(req.conn, data, force_sample=True)}


@route("DELETE", "/api/sample")
def delete_sample(req):
    req.conn.close()
    safety = backup.create_backup(req.app.db_path, req.app.data_dir, reason="before_sample_delete")
    req.conn = connect(req.app.db_path)
    result = transfer.delete_samples(req.conn)
    result["safety_backup"] = safety["name"]
    return result


@route("GET", "/api/backups")
def list_backups(req):
    return backup.list_backups(req.app.data_dir)


@route("POST", "/api/backups")
def create_backup(req):
    req.conn.close()
    return backup.create_backup(req.app.db_path, req.app.data_dir, reason="manual")


@route("POST", "/api/backups/restore")
def restore_backup(req):
    name = req.json().get("name")
    req.conn.close()
    with req.app.write_lock:
        return backup.restore_backup(req.app.db_path, req.app.data_dir, name)


@route("GET", "/api/backups/download")
def download_backup(req):
    path = backup.resolve(req.app.data_dir, req.q("name"))
    with open(path, "rb") as f:
        return file_response(f.read(), "application/octet-stream", os.path.basename(path))


@route("POST", "/api/backups/upload")
def upload_backup(req):
    return backup.save_uploaded_backup(req.app.data_dir, req.body or b"")


# ---------------------------------------------------------------------- ハンドラー
class Handler(BaseHTTPRequestHandler):
    server_version = "AORC/" + C.APP_VERSION
    app = None  # make_server で設定
    quiet = False

    def log_message(self, fmt, *args):
        if not self.quiet:
            sys.stderr.write("[%s] %s\n" % (self.log_date_time_string(), fmt % args))

    def _host_ok(self):
        host = (self.headers.get("Host") or "").strip().lower()
        hostname = host.rsplit(":", 1)[0] if not host.startswith("[") else host.split("]")[0] + "]"
        allowed = {"localhost", "127.0.0.1", "[::1]"}
        extra = os.environ.get("AORC_ALLOWED_HOSTS", "")
        allowed |= {h.strip().lower() for h in extra.split(",") if h.strip()}
        return hostname in allowed

    def _send(self, status, body, content_type, filename=None, extra_headers=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy",
                         "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; "
                         "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
        if filename:
            from urllib.parse import quote
            self.send_header("Content-Disposition", f"attachment; filename*=UTF-8''{quote(filename)}")
        for k, v in (extra_headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _send_json(self, status, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self._send(status, body, "application/json; charset=utf-8", extra_headers={"Cache-Control": "no-store"})

    def _error(self, status, message, details=None):
        self._send_json(status, {"error": message, "details": details or {}})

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
            return self._error(403, "許可されていないHostヘッダーです")
        parsed = urlparse(self.path)
        path = parsed.path
        if not path.startswith("/api/"):
            if method != "GET":
                return self._error(405, "許可されていないメソッドです")
            return self._serve_static(path)
        if method != "GET" and self.headers.get("X-AORC-Request") != "1":
            return self._error(403, "不正なリクエストです(X-AORC-Request ヘッダーがありません)")
        for m, regex, fn in ROUTES:
            match = regex.match(path)
            if match and m == method:
                break
        else:
            if any(regex.match(path) for _, regex, _ in ROUTES):
                return self._error(405, "許可されていないメソッドです")
            return self._error(404, "APIが見つかりません")
        length = int(self.headers.get("Content-Length") or 0)
        limit = MAX_UPLOAD_BODY if path == "/api/backups/upload" else MAX_JSON_BODY
        if length > limit:
            return self._error(413, f"リクエストが大きすぎます(上限 {limit // (1024 * 1024)}MB)")
        body = self.rfile.read(length) if length else b""
        req = None
        try:
            req = Request(self.app, self, match.groupdict(), parse_qs(parsed.query), body)
            result = fn(req)
            if isinstance(result, Response):
                self._send(result.status, result.body, result.content_type, result.filename,
                           {"Cache-Control": "no-store"})
            else:
                self._send_json(201 if method == "POST" else 200, result)
        except AppError as e:
            if req is not None:
                try:
                    req.conn.rollback()
                except Exception:
                    pass
            self._error(e.status, e.message, e.details)
        except Exception:
            traceback.print_exc()
            self._error(500, "サーバー内部でエラーが発生しました。操作は保存されていない可能性があります。")
        finally:
            if req is not None:
                try:
                    req.conn.close()
                except Exception:
                    pass

    def _serve_static(self, path):
        if path in ("", "/"):
            path = "/index.html"
        rel = os.path.normpath(unquote(path).lstrip("/"))
        if rel.startswith("..") or os.path.isabs(rel):
            return self._error(404, "見つかりません")
        full = os.path.join(STATIC_DIR, rel)
        if not os.path.abspath(full).startswith(STATIC_DIR + os.sep) or not os.path.isfile(full):
            return self._error(404, "見つかりません")
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript",):
            ctype += "; charset=utf-8"
        with open(full, "rb") as f:
            data = f.read()
        self._send(200, data, ctype, extra_headers={"Cache-Control": "no-cache"})


def make_server(data_dir, host="127.0.0.1", port=8765, sample_path=None, quiet=False):
    app = App(data_dir, sample_path)
    handler = type("BoundHandler", (Handler,), {"app": app, "quiet": quiet})
    server = ThreadingHTTPServer((host, port), handler)
    server.daemon_threads = True
    return server, app
