"""HTTPサーバー(Python標準ライブラリのみ)。

- 既定で 127.0.0.1 のみで待ち受ける(外部公開しない)。
- Host ヘッダーを検査し、DNSリバインディングを防ぐ。
- 状態を変更する要求には独自ヘッダー X-AISAM を必須とし、他サイトからの要求(CSRF)を防ぐ。
- 画面(web/)と JSON API(/api/...)を提供する。
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import mimetypes
import os
import re
import sys
import traceback
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, unquote, urlparse

from . import APP_NAME, __version__, autocheck, backup, checks, exporter, frontmatter, sample
from .platforms import ENTRY_BY_KIND, KIND_LABELS, load_profiles, staleness_days
from .store import CATEGORIES, VERDICTS, Store, StoreError
from .zipsafe import analyze_zip, build_zip

APP_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB_DIR = os.path.join(APP_ROOT, "web")
MAX_BODY = 60 * 1024 * 1024

TEMPLATES = {
    "skill": "---\nname: {name}\ndescription: {description}\n---\n\n# {title}\n\n## 手順\n\n1. \n\n## 出力形式\n\n- \n",
    "agent": "---\nname: {title}\ndescription: {description}\n---\n\n# {title}\n\nあなたは…です。\n\n- 情報が不足している場合は作業前に質問する。\n",
    "instruction": "---\ndescription: {description}\n---\n\n# {title}\n\n- \n",
    "prompt": "---\ndescription: {description}\n---\n\n{title}\n\n1. \n",
}


class App:
    def __init__(self, data_dir: str, config_dir: str | None = None):
        self.data_dir = os.path.abspath(data_dir)
        os.makedirs(self.data_dir, exist_ok=True)
        self.backup_dir = os.path.join(self.data_dir, "backups")
        self.store = Store(os.path.join(self.data_dir, "aisam.db"))
        self.config_dir = config_dir
        self.profiles = load_profiles(config_dir)

    def reload_profiles(self):
        self.profiles = load_profiles(self.config_dir)


def _bool(v):
    return str(v).lower() in ("1", "true", "yes", "on")


def _files_for(app: App, pid: int, version: str | None):
    s = app.store
    if version == "draft":
        d = s.get_draft(pid)
        if not d:
            raise StoreError("下書きがありません。", 404)
        return d["manifest"], {"kind": "draft", "label": "下書き", "base_version_id": d["base_version_id"]}
    if version in (None, "", "latest"):
        m, kind, obj = s.working_manifest(pid)
        if kind == "draft":
            return m, {"kind": "draft", "label": "下書き", "base_version_id": obj["base_version_id"]}
        return m, {"kind": "version", "label": f"版{obj['number']}", "id": obj["id"], "number": obj["number"]}
    v = s.get_version(int(version), pid)
    return v["manifest"], {"kind": "version", "label": f"版{v['number']}", "id": v["id"], "number": v["number"]}


def detect_from_files(files: dict):
    """取り込んだファイルから種別・名前の候補を推定する(推定であることを明示して返す)。"""
    kind = next((k for k, e in ENTRY_BY_KIND.items() if e in files), None)
    name = ""
    desc = ""
    if kind:
        t = checks.decode(files[ENTRY_BY_KIND[kind]])
        if t:
            fm = frontmatter.parse(t)
            name = str(fm.data.get("name", "") or "")
            desc = str(fm.data.get("description", "") or "")
    return {"kind": kind, "name": name, "description": desc}


def slugify(s: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", (s or "").lower()).strip("-")
    return re.sub(r"-{2,}", "-", s)[:64].strip("-")


class Handler(BaseHTTPRequestHandler):
    server_version = f"AISAM/{__version__}"
    app: App = None  # type: ignore
    allowed_hosts: set = set()
    quiet = False

    # ---------- 共通処理 ----------
    def log_message(self, fmt, *args):
        if not self.quiet:
            sys.stderr.write("%s - %s\n" % (self.log_date_time_string(), fmt % args))

    def _security_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy",
                         "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'")
        self.send_header("Cache-Control", "no-store")

    def _send(self, status, body: bytes, ctype="application/json; charset=utf-8", extra=None):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self._security_headers()
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def json(self, obj, status=200):
        self._send(status, json.dumps(obj, ensure_ascii=False, default=str).encode("utf-8"))

    def error(self, status, message):
        self.json({"error": message}, status)

    def download(self, data: bytes, filename: str, ctype="application/zip"):
        ascii_name = re.sub(r"[^A-Za-z0-9._-]", "_", filename)
        self._send(200, data, ctype, {"Content-Disposition": f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(filename)}"})

    def body_bytes(self) -> bytes:
        n = int(self.headers.get("Content-Length") or 0)
        if n > MAX_BODY:
            raise StoreError(f"送信データが大きすぎます(上限 {MAX_BODY // 1024 // 1024}MB)。", 413)
        return self.rfile.read(n) if n else b""

    def body_json(self) -> dict:
        raw = self.body_bytes()
        if not raw:
            return {}
        try:
            d = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise StoreError("JSONの形式が不正です。")
        if not isinstance(d, dict):
            raise StoreError("JSONオブジェクトを送信してください。")
        return d

    def _host_ok(self) -> bool:
        host = (self.headers.get("Host") or "").split(":")[0].strip("[]").lower()
        return host in self.allowed_hosts

    def _dispatch(self):
        if not self._host_ok():
            return self.error(403, "許可されていないホスト名です。")
        url = urlparse(self.path)
        path = url.path
        q = {k: v[-1] for k, v in parse_qs(url.query, keep_blank_values=True).items()}
        try:
            if path.startswith("/api/"):
                if self.command in ("POST", "PUT", "PATCH", "DELETE") and self.headers.get("X-AISAM") != "1":
                    return self.error(403, "不正な要求です(X-AISAM ヘッダーがありません)。")
                # SQLite接続は1本を共有するため、API処理は直列化する(ローカル単一利用者向けで十分な性能)
                with self.app.store.lock:
                    return self.route(self.command, path[4:], q)
            if self.command in ("GET", "HEAD"):
                return self.static(path)
            return self.error(405, "許可されていないメソッドです。")
        except StoreError as e:
            return self.error(e.status, str(e))
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            return self.error(500, f"内部エラーが発生しました: {type(e).__name__}")

    do_GET = do_POST = do_PUT = do_PATCH = do_DELETE = do_HEAD = lambda self: self._dispatch()  # noqa: E731

    def static(self, path):
        if path in ("/", ""):
            path = "/index.html"
        rel = unquote(path).lstrip("/")
        full = os.path.realpath(os.path.join(WEB_DIR, rel))
        if not full.startswith(os.path.realpath(WEB_DIR) + os.sep) or not os.path.isfile(full):
            return self.error(404, "見つかりません。")
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript",):
            ctype += "; charset=utf-8"
        with open(full, "rb") as f:
            self._send(200, f.read(), ctype)

    # ---------- ルーティング ----------
    def route(self, method, path, q):
        app, s = self.app, self.app.store
        parts = [p for p in path.split("/") if p]
        M = method

        if parts == ["health"]:
            return self.json({"ok": True, "app": APP_NAME, "version": __version__})
        if parts == ["meta"]:
            return self.json({"app": APP_NAME, "version": __version__, "kinds": KIND_LABELS, "entry_by_kind": ENTRY_BY_KIND,
                              "categories": CATEGORIES, "verdicts": VERDICTS, "data_dir": app.data_dir, "stats": s.stats()})
        if parts == ["platforms"]:
            app.reload_profiles()
            out = []
            for p in app.profiles.values():
                out.append({k: v for k, v in p.items() if not k.startswith("_")} |
                           {"config_errors": p["_config_errors"], "file": p["_file"], "stale_days": staleness_days(p)})
            return self.json(out)
        if parts == ["audit"]:
            return self.json(s.audit(int(q.get("limit", 200))))
        if parts == ["autocheck"] and M == "POST":
            d = self.body_json()
            return self.json(autocheck.evaluate(d.get("response", ""), d.get("expected", []), d.get("forbidden", [])))

        # インポート(解析のみ)
        if parts == ["import", "analyze"] and M == "POST":
            rep = analyze_zip(self.body_bytes())
            out = rep.to_dict()
            if rep.ok:
                det = detect_from_files(rep.files)
                if not det["name"] and rep.stripped_root:
                    det["name"] = slugify(rep.stripped_root)
                det["name_valid"] = bool(re.fullmatch(r"[a-z0-9]+(-[a-z0-9]+)*", det["name"] or "")) and len(det["name"]) <= 64
                det["name_exists"] = bool(det["name"]) and s.conn.execute("SELECT 1 FROM packages WHERE name=?", (det["name"],)).fetchone() is not None
                out["detected"] = det
                out["check"] = checks.run_all(rep.files, det["kind"] or "skill", det["name"] or "", app.profiles)
            return self.json(out)

        if parts == ["packages"]:
            if M == "GET":
                return self.json(s.list_packages(q.get("q", ""), q.get("kind", ""), q.get("tag", ""), q.get("sample", "all"),
                                                 _bool(q.get("archived", "0")), q.get("sort", "updated_desc")))
            if M == "POST":  # テンプレートから新規作成
                d = self.body_json()
                kind = d.get("kind", "skill")
                if kind not in TEMPLATES:
                    raise StoreError("種別が不正です。")
                name = (d.get("name") or "").strip()
                title = (d.get("display_name") or name).strip()
                desc = (d.get("description") or "").strip() or "(用途と使う場面を記入)"
                body = TEMPLATES[kind].format(name=name, title=title, description=desc.replace("\n", " "))
                pkg = s.create_package(name, kind, {ENTRY_BY_KIND[kind]: body.encode("utf-8")}, title, d.get("description", ""),
                                       d.get("tags", []), source="template", reason="テンプレートから新規作成")
                return self.json(pkg, 201)
        if parts == ["packages", "import"] and M == "POST":
            rep = analyze_zip(self.body_bytes())
            if not rep.ok:
                return self.json({"error": "安全でない、または読み込めないZIPのため登録しませんでした。", "report": rep.to_dict()}, 400)
            tags = [t for t in q.get("tags", "").split(",") if t.strip()]
            pkg = s.create_package(q.get("name", ""), q.get("kind", ""), rep.files, q.get("display_name", ""),
                                   q.get("description", ""), tags, is_sample=_bool(q.get("is_sample", "0")),
                                   source="import", reason=q.get("reason") or "ZIPから登録(原本)",
                                   import_report=rep.to_dict() | {"files": None})
            return self.json(pkg, 201)

        if parts == ["stats"]:
            return self.json(s.stats())

        if parts[:1] == ["backups"]:
            if parts == ["backups"] and M == "GET":
                return self.json(backup.list_backups(app.backup_dir))
            if parts == ["backups"] and M == "POST":
                r = backup.create_backup(s, app.backup_dir, self.body_json().get("label", "manual"))
                return self.json({k: v for k, v in r.items() if k != "path"}, 201)
            if parts == ["backups", "restore"] and M == "POST":
                return self.json(backup.restore_backup(s, self.body_bytes(), app.backup_dir))
            if len(parts) == 2 and M == "GET":
                return self.download(backup.read_backup_file(app.backup_dir, parts[1]), parts[1])
            if len(parts) == 3 and parts[2] == "restore" and M == "POST":
                return self.json(backup.restore_backup(s, backup.read_backup_file(app.backup_dir, parts[1]), app.backup_dir))

        if parts == ["samples", "load"] and M == "POST":
            return self.json(sample.load_samples(s))
        if parts == ["samples", "remove"] and M == "POST":
            b = backup.create_backup(s, app.backup_dir, "before-remove-samples")
            return self.json({"removed": sample.remove_samples(s), "backup": b["filename"]})

        if len(parts) >= 2 and parts[0] == "packages":
            try:
                pid = int(parts[1])
            except ValueError:
                raise StoreError("パッケージIDが不正です。", 404)
            return self.package_route(M, pid, parts[2:], q)
        return self.error(404, "APIが見つかりません。")

    def package_route(self, M, pid, rest, q):
        app, s = self.app, self.app.store
        if not rest:
            if M == "GET":
                return self.json(s.get_package(pid))
            if M == "PATCH":
                d = self.body_json()
                return self.json(s.update_package_meta(pid, d.get("display_name"), d.get("description"), d.get("tags")))
        r0 = rest[0]
        if r0 == "archive" and M == "POST":
            return self.json(s.set_archived(pid, bool(self.body_json().get("archived", True))))
        if r0 == "delete" and M == "POST":
            d = self.body_json()
            pkg = s.get_package(pid)
            if d.get("confirm_name") != pkg["name"]:
                raise StoreError("確認用のパッケージ名が一致しません。")
            b = backup.create_backup(s, app.backup_dir, f"before-delete-{pkg['name']}")
            s.delete_package(pid, d.get("confirm_name"))
            return self.json({"deleted": pkg["name"], "backup": b["filename"]})
        if r0 == "tree" and M == "GET":
            m, info = _files_for(app, pid, q.get("version"))
            items = []
            for p, v in sorted(m.items()):
                items.append({"path": p, "size": v["size"], "sha": v["sha"], "is_text": checks.is_text_path(p)})
            return self.json({"source": info, "files": items, "has_draft": s.get_draft(pid) is not None})
        if r0 == "file" and M == "GET":
            m, info = _files_for(app, pid, q.get("version"))
            p = q.get("path", "")
            if p not in m:
                raise StoreError("ファイルが見つかりません。", 404)
            content = s.read_blob(m[p]["sha"])
            text = checks.decode(content)
            if _bool(q.get("raw", "0")):
                return self.download(content, os.path.basename(p), "application/octet-stream")
            return self.json({"path": p, "sha": m[p]["sha"], "size": m[p]["size"], "source": info,
                              "text": text, "binary": text is None})
        if r0 == "draft":
            sub = rest[1] if len(rest) > 1 else ""
            if sub == "" and M == "GET":
                return self.json(s.get_draft(pid))
            if sub == "file" and M == "PUT":
                d = self.body_json()
                content = d.get("content")
                if not isinstance(content, str):
                    raise StoreError("内容(content)が必要です。")
                r = s.draft_put_file(pid, d.get("path", ""), content.encode("utf-8"), d.get("expected_sha"))
                return self.json(r)
            if sub == "upload" and M == "POST":  # バイナリを含む任意ファイルの追加
                r = s.draft_put_file(pid, q.get("path", ""), self.body_bytes(), None)
                return self.json(r)
            if sub == "delete" and M == "POST":
                s.draft_delete_file(pid, self.body_json().get("path", ""))
                return self.json({"ok": True})
            if sub == "rename" and M == "POST":
                d = self.body_json()
                s.draft_rename_file(pid, d.get("from", ""), d.get("to", ""))
                return self.json({"ok": True})
            if sub == "discard" and M == "POST":
                s.discard_draft(pid)
                return self.json({"ok": True})
            if sub == "commit" and M == "POST":
                return self.json(s.commit_draft(pid, self.body_json().get("reason", "")))
        if r0 == "versions":
            if len(rest) == 1 and M == "GET":
                return self.json(s.list_versions(pid))
            if len(rest) == 3 and rest[2] == "restore" and M == "POST":
                return self.json(s.restore_version(pid, int(rest[1]), self.body_json().get("reason", "")))
            if len(rest) == 2 and M == "GET":
                v = s.get_version(int(rest[1]), pid)
                return self.json(v)
        if r0 == "import-version" and M == "POST":
            rep = analyze_zip(self.body_bytes())
            if not rep.ok:
                return self.json({"error": "安全でない、または読み込めないZIPのため取り込みませんでした。", "report": rep.to_dict()}, 400)
            v = s.add_version_from_files(pid, rep.files, q.get("reason", ""), "import", rep.to_dict() | {"files": None})
            return self.json(v, 201)
        if r0 == "diff" and M == "GET":
            return self.json(s.diff_versions(pid, int(q["old"]), q.get("new") or None))
        if r0 == "check" and M == "GET":
            pkg = s.get_package(pid)
            m, info = _files_for(app, pid, q.get("version"))
            files = s.files_of(m)
            ids = [x for x in q.get("platforms", "").split(",") if x] or None
            res = checks.run_all(files, pkg["kind"], pkg["name"], app.profiles, ids)
            res["source"] = info
            return self.json(res)
        if r0 == "download" and M == "GET":
            pkg = s.get_package(pid)
            m, info = _files_for(app, pid, q.get("version"))
            files = s.files_of(m)
            root = pkg["name"] if _bool(q.get("root", "1")) else ""
            suffix = "draft" if info["kind"] == "draft" else f"v{info['number']}"
            return self.download(build_zip(files, root), f"{pkg['name']}_{suffix}.zip")
        if r0 == "export" and M in ("GET", "POST"):
            pkg = s.get_package(pid)
            prof = app.profiles.get(q.get("platform", ""))
            if not prof:
                raise StoreError("出力先プラットフォームが不正です。")
            vid = q.get("version") or pkg["latest_version"]["id"]
            v = s.get_version(int(vid), pid)
            r = exporter.export(pkg, v, s.files_of(v["manifest"]), prof, app.profiles, _bool(q.get("allow_errors", "0")))
            if q.get("mode") == "preview" or not r["ok"]:
                return self.json({k: val for k, val in r.items() if k != "zip"}, 200 if r["ok"] else 422)
            if q.get("mode") == "report":
                return self.download(r["report"].encode("utf-8"), r["filename"].replace(".zip", "_report.md"), "text/markdown; charset=utf-8")
            s.conn.execute("INSERT INTO audit_log(at,action,package_id,detail) VALUES(datetime('now'),'export',?,?)",
                           (pid, json.dumps({"platform": prof["id"], "version": v["number"], "errors": r["error_count"]})))
            s.conn.commit()
            return self.download(r["zip"], r["filename"])
        if r0 == "scenarios":
            if len(rest) == 1:
                if M == "GET":
                    return self.json(s.list_scenarios(pid, _bool(q.get("all", "0"))))
                if M == "POST":
                    return self.json(s.create_scenario(pid, self.body_json()), 201)
            if len(rest) == 2 and rest[1] == "sheet" and M == "GET":
                return self.download(self.scenario_sheet(pid).encode("utf-8"), f"{s.get_package(pid)['name']}_test-sheet.md",
                                     "text/markdown; charset=utf-8")
            if len(rest) == 2 and M == "PUT":
                return self.json(s.update_scenario(pid, int(rest[1]), self.body_json()))
            if len(rest) == 3 and rest[2] == "active" and M == "POST":
                s.set_scenario_active(pid, int(rest[1]), bool(self.body_json().get("active", True)))
                return self.json({"ok": True})
        if r0 == "coverage" and M == "GET":
            return self.json(s.category_coverage(pid))
        if r0 == "runs":
            if len(rest) == 1 and M == "GET":
                return self.json(s.list_runs(pid))
            if len(rest) == 1 and M == "POST":
                d = self.body_json()
                return self.json(s.create_run(pid, int(d.get("version_id", 0)), d.get("platform", ""), d.get("model", ""),
                                              d.get("executor", ""), d.get("note", ""), d.get("results", [])), 201)
            if len(rest) == 2 and rest[1] == "csv" and M == "GET":
                return self.download(self.runs_csv(pid), f"{s.get_package(pid)['name']}_results.csv", "text/csv; charset=utf-8")
            if len(rest) == 2 and M == "GET":
                return self.json(s.get_run(pid, int(rest[1])))
        if r0 == "regression" and M == "GET":
            return self.json(s.regression(pid, int(q["base"]), int(q["target"]), q.get("platform") or None))
        if r0 == "audit" and M == "GET":
            return self.json(s.audit(200, pid))
        return self.error(404, "APIが見つかりません。")

    def scenario_sheet(self, pid) -> str:
        """APIを使わずに手動テストするためのシート(Markdown)。"""
        s = self.app.store
        pkg = s.get_package(pid)
        out = [f"# テストシート: {pkg['display_name']}", "", f"対象版: 版{pkg['latest_version']['number']}", "",
               "各シナリオの入力をAIに与え、応答が期待・禁止の基準を満たすか判定し、本アプリの「結果を記録」に入力してください。", ""]
        for sc in s.list_scenarios(pid):
            out += [f"## [{sc['id']}] {sc['title']}({sc['category_label']}/優先度 {sc['priority']})", "",
                    "### 入力", "", "```", sc["input"] or "(未設定)", "```", ""]
            if sc["context"]:
                out += ["### 前提・文脈", "", sc["context"], ""]
            out += ["### 期待する動作", ""] + [f"- [ ] {e}" for e in sc["expected"]] + [""]
            out += ["### 禁止する動作", ""] + [f"- [ ] {e}" for e in sc["forbidden"]] + ["", "判定: 合格 / 一部合格 / 不合格 / 実行不可", ""]
        return "\n".join(out)

    def runs_csv(self, pid) -> bytes:
        s = self.app.store
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(["実行ID", "日時", "版", "プラットフォーム", "モデル", "実施者", "シナリオID", "シナリオ", "分類", "判定", "メモ"])
        for run in s.list_runs(pid):
            full = s.get_run(pid, run["id"])
            for r in full["results"]:
                w.writerow([run["id"], run["created_at"], run["version_number"], run["platform"], run["model"], run["executor"],
                            r["scenario_id"], r["title"], r["category_label"], VERDICTS.get(r["verdict"], r["verdict"]), r["note"]])
        return ("\ufeff" + buf.getvalue()).encode("utf-8")  # Excelで文字化けしないようBOM付き


def make_server(app: App, host="127.0.0.1", port=8765, quiet=False):
    allowed = {"localhost", "127.0.0.1", "::1"}
    if host not in ("127.0.0.1", "localhost", "::1", "0.0.0.0", ""):
        allowed.add(host.lower())
    handler = type("BoundHandler", (Handler,), {"app": app, "allowed_hosts": allowed, "quiet": quiet})
    return ThreadingHTTPServer((host, port), handler)


def main(argv=None):
    ap = argparse.ArgumentParser(description=f"{APP_NAME} を起動します。")
    ap.add_argument("--host", default=os.environ.get("AISAM_HOST", "127.0.0.1"), help="待ち受けアドレス(既定: 127.0.0.1)")
    ap.add_argument("--port", type=int, default=int(os.environ.get("AISAM_PORT", "8765")))
    ap.add_argument("--data-dir", default=os.environ.get("AISAM_DATA_DIR", os.path.join(APP_ROOT, "data")))
    ap.add_argument("--with-samples", action="store_true", help="サンプルデータを投入して起動する")
    ap.add_argument("--open", action="store_true", help="起動後にブラウザを開く")
    args = ap.parse_args(argv)
    if args.host not in ("127.0.0.1", "localhost", "::1"):
        print("警告: ローカル以外のアドレスで待ち受けます。認証機能は無いため、信頼できるネットワークでのみ使用してください。", file=sys.stderr)
    app = App(args.data_dir)
    if args.with_samples:
        print("サンプル投入:", sample.load_samples(app.store))
    bad = {k: v["_config_errors"] for k, v in app.profiles.items() if v["_config_errors"]}
    if bad:
        print("警告: プラットフォーム設定に不備があります:", bad, file=sys.stderr)
    srv = make_server(app, args.host, args.port)
    url = f"http://{'localhost' if args.host in ('127.0.0.1', '::1') else args.host}:{args.port}/"
    print(f"{APP_NAME} {__version__} を起動しました: {url}")
    print(f"データ保存先: {app.data_dir}")
    print("終了するには Ctrl+C を押してください。")
    if args.open:
        webbrowser.open(url)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\n終了します。")
    finally:
        srv.server_close()
        app.store.close()


if __name__ == "__main__":
    main()
