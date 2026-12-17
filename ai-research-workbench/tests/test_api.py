"""HTTP API の結合テスト(実サーバーを起動して検証)。再起動後の状態復元も含む。"""
import http.client
import json
import os
import threading
import unittest
import urllib.parse

from helpers import MINIMAL_PDF, SAMPLES, STATIC, TempDir
from workbench.server import App, make_server


class Client:
    def __init__(self, port):
        self.port = port

    def req(self, method, path, body=None, headers=None, raw=False, host=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        h = {"X-Workbench": "1"}
        if host:
            h["Host"] = host
        if body is not None and not raw:
            body = json.dumps(body).encode()
            h["Content-Type"] = "application/json"
        h.update(headers or {})
        conn.request(method, path, body=body, headers=h)
        res = conn.getresponse()
        data = res.read()
        conn.close()
        ctype = res.getheader("Content-Type") or ""
        parsed = json.loads(data) if "json" in ctype and data else data
        return res.status, parsed, res


class ApiTestBase(unittest.TestCase):
    load_samples = False

    def setUp(self):
        self.tmp = TempDir()
        self.dir = self.tmp.__enter__()
        self.start()

    def start(self):
        self.app = App(self.dir, STATIC, samples_path=SAMPLES, load_samples=self.load_samples)
        self.srv = make_server(self.app, "127.0.0.1", 0)
        self.c = Client(self.srv.server_address[1])
        self.th = threading.Thread(target=self.srv.serve_forever, daemon=True)
        self.th.start()

    def stop(self):
        self.srv.shutdown()
        self.srv.server_close()
        self.app.close()

    def tearDown(self):
        self.stop()
        self.tmp.__exit__(None, None, None)


class ApiTests(ApiTestBase):
    def test_static_and_schema(self):
        st, body, res = self.c.req("GET", "/")
        self.assertEqual(st, 200)
        self.assertIn(b"AI Research Workbench", body)
        self.assertIn("default-src 'self'", res.getheader("Content-Security-Policy"))
        st, schema, _ = self.c.req("GET", "/api/schema")
        self.assertEqual(schema["statement_kinds"], ["事実", "引用", "推測", "仮説", "解釈", "提案"])

    def test_static_path_traversal_blocked(self):
        for p in ("/../workbench/db.py", "/%2e%2e/workbench/db.py", "/..%2fworkbench%2fdb.py", "/nope.js"):
            self.assertEqual(self.c.req("GET", p)[0], 404, p)

    def test_csrf_header_and_host_check(self):
        st, body, _ = self.c.req("POST", "/api/projects", {"title": "x"}, headers={"X-Workbench": "0"})
        self.assertEqual(st, 403)
        st, _, _ = self.c.req("GET", "/api/projects", host="evil.example.com")
        self.assertEqual(st, 403)
        st, _, _ = self.c.req("GET", "/api/projects", host="localhost:%d" % self.c.port)
        self.assertEqual(st, 200)

    def test_crud_flow_and_errors(self):
        st, p, _ = self.c.req("POST", "/api/projects", {"title": "API テーマ"})
        self.assertEqual(st, 201)
        pid = p["id"]
        st, err, _ = self.c.req("POST", f"/api/projects/{pid}/sources", {"title": "", "url": "ftp://x"})
        self.assertEqual(st, 422)
        self.assertEqual(set(err["errors"]), {"title", "url"})
        st, s, _ = self.c.req("POST", f"/api/projects/{pid}/sources", {"title": "S", "url": "https://example.com"})
        self.assertEqual(st, 201)
        st, s2, _ = self.c.req("PATCH", f"/api/sources/{s['id']}", {"publisher": "発行者"})
        self.assertEqual(s2["publisher"], "発行者")
        st, _, _ = self.c.req("DELETE", f"/api/sources/{s['id']}")
        self.assertEqual(st, 200)
        self.assertEqual(self.c.req("GET", f"/api/projects/{pid}/sources")[1], [])
        self.assertEqual(len(self.c.req("GET", f"/api/projects/{pid}/trash")[1]), 1)
        self.assertEqual(self.c.req("POST", f"/api/sources/{s['id']}/restore")[0], 200)
        # 異常系
        self.assertEqual(self.c.req("GET", "/api/projects/9999")[0], 404)
        self.assertEqual(self.c.req("GET", "/api/projects/abc")[0], 400)
        self.assertEqual(self.c.req("GET", "/api/unknown")[0], 404)
        st, _, _ = self.c.req("POST", "/api/projects", b"{broken", raw=True, headers={"Content-Type": "application/json"})
        self.assertEqual(st, 400)
        st, _, _ = self.c.req("POST", "/api/projects", b"[1,2]", raw=True, headers={"Content-Type": "application/json"})
        self.assertEqual(st, 400)

    def test_pdf_upload(self):
        pid = self.c.req("POST", "/api/projects", {"title": "PDF"})[1]["id"]
        url = f"/api/projects/{pid}/files"
        self.assertEqual(self.c.req("POST", url, b"", raw=True)[0], 400)
        self.assertEqual(self.c.req("POST", url, b"PK\x03\x04 zip", raw=True)[0], 415)
        name = urllib.parse.quote("資料 (1).pdf")
        st, up, _ = self.c.req("POST", url, MINIMAL_PDF, raw=True, headers={"X-File-Name": name, "Content-Type": "application/pdf"})
        self.assertEqual(st, 201)
        self.assertEqual(up["file_name"], "資料 (1).pdf")
        st, data, res = self.c.req("GET", "/api/files/" + up["file_id"])
        self.assertEqual((st, data), (200, MINIMAL_PDF))
        self.assertEqual(res.getheader("Content-Type"), "application/pdf")
        st, up2, _ = self.c.req("POST", url, MINIMAL_PDF, raw=True)
        self.assertEqual(up2["duplicate_of"], [up["file_id"]])
        self.assertEqual(self.c.req("GET", "/api/files/../../etc")[0], 404)
        self.assertEqual(self.c.req("GET", "/api/files/" + "0" * 32)[0], 404)

    def test_report_endpoints(self):
        pid = self.c.req("POST", "/api/projects", {"title": "報告/テスト"})[1]["id"]
        self.c.req("POST", f"/api/projects/{pid}/report_sections", {"title": "序論", "body": "本文"})
        st, r, _ = self.c.req("POST", f"/api/projects/{pid}/report", {"include_open_issues": False})
        self.assertIn("## 序論", r["markdown"])
        self.assertNotIn("未確認事項", r["markdown"])
        st, body, res = self.c.req("GET", f"/api/projects/{pid}/report?download=1&include_open_issues=0")
        self.assertEqual(st, 200)
        self.assertIn("attachment", res.getheader("Content-Disposition"))
        self.assertNotIn("未確認事項", body.decode())
        saved = os.listdir(os.path.join(self.dir, "exports"))
        self.assertEqual(len(saved), 1)
        self.assertNotIn("/", saved[0])
        st, r, _ = self.c.req("POST", f"/api/projects/{pid}/report", {"save": True})
        self.assertTrue(os.path.isfile(r["saved_as"]))

    def test_checks_search_and_candidates(self):
        pid = self.c.req("POST", "/api/projects", {"title": "検査"})[1]["id"]
        self.c.req("POST", f"/api/projects/{pid}/claims", {"text": "根拠のない事実", "kind": "事実"})
        st, r, _ = self.c.req("GET", f"/api/projects/{pid}/checks")
        self.assertGreaterEqual(r["summary"]["error"], 1)
        st, hits, _ = self.c.req("GET", f"/api/projects/{pid}/search?q=" + urllib.parse.quote("根拠 事実"))
        self.assertEqual([h["entity"] for h in hits], ["claims"])
        self.assertEqual(self.c.req("GET", f"/api/projects/{pid}/search?q=")[1], [])
        self.assertEqual(self.c.req("GET", f"/api/projects/{pid}/conflict-candidates")[1], [])

    def test_linkcheck_endpoint_marks_unreachable(self):
        pid = self.c.req("POST", "/api/projects", {"title": "リンク"})[1]["id"]
        self.c.req("POST", f"/api/projects/{pid}/sources", {"title": "S", "url": "http://127.0.0.1:1/never"})
        st, r, _ = self.c.req("POST", f"/api/projects/{pid}/linkcheck", {"timeout": 2})
        self.assertEqual(r["checked"], 1)
        src = self.c.req("GET", f"/api/projects/{pid}/sources")[1][0]
        self.assertIn(src["link_status"], ("到達不能", "エラー"))
        self.assertTrue(src["link_checked_at"])

    def test_ai_run_disabled_returns_502(self):
        pid = self.c.req("POST", "/api/projects", {"title": "AI"})[1]["id"]
        comp = self.c.req("POST", f"/api/projects/{pid}/ai_comparisons", {"title": "T", "prompt": "P"})[1]
        os.environ.pop("WORKBENCH_ENABLE_AI_API", None)
        st, r, _ = self.c.req("POST", "/api/ai/run", {"comparison_id": comp["id"], "provider": "Claude"})
        self.assertEqual(st, 502)
        self.assertIn("無効", r["error"])
        self.c.req("POST", f"/api/projects/{pid}/ai_responses", {"comparison_id": comp["id"], "provider": "Gemini", "response": "回答 https://a.example/x"})
        st, an, _ = self.c.req("GET", f"/api/ai/analysis/{comp['id']}")
        self.assertEqual(an["responses"][0]["urls"][0]["registered"], False)

    def test_export_import_backup_restore(self):
        pid = self.c.req("POST", "/api/projects", {"title": "元データ"})[1]["id"]
        st, data, res = self.c.req("GET", "/api/export")
        self.assertIn("attachment", res.getheader("Content-Disposition"))
        st, r, _ = self.c.req("POST", "/api/import", data)
        self.assertEqual(st, 201)
        self.assertTrue(r["safety_backup"].endswith("before-import.db"))
        self.assertEqual(len(self.c.req("GET", "/api/projects")[1]), 2)
        st, b, _ = self.c.req("POST", "/api/backups")
        self.c.req("PATCH", f"/api/projects/{pid}", {"title": "変更"})
        st, r, _ = self.c.req("POST", "/api/backups/restore", {"name": b["name"]})
        self.assertEqual(st, 200)
        self.assertEqual(self.c.req("GET", f"/api/projects/{pid}")[1]["project"]["title"], "元データ")
        self.assertEqual(self.c.req("POST", "/api/backups/restore", {"name": "../x.db"})[0], 422)

    def test_samples_load_and_remove(self):
        real = self.c.req("POST", "/api/projects", {"title": "実データ"})[1]
        st, r, _ = self.c.req("POST", "/api/samples/load")
        self.assertEqual(len(r["created_project_ids"]), 3)
        projects = self.c.req("GET", "/api/projects")[1]
        self.assertEqual(sum(p["is_sample"] for p in projects), 3)
        st, r, _ = self.c.req("POST", "/api/samples/remove")
        self.assertEqual(len(r["removed_project_ids"]), 3)
        self.assertEqual([p["id"] for p in self.c.req("GET", "/api/projects")[1]], [real["id"]])

    def test_body_size_limit(self):
        pid = self.c.req("POST", "/api/projects", {"title": "大"})[1]["id"]
        conn = http.client.HTTPConnection("127.0.0.1", self.c.port, timeout=10)
        conn.putrequest("POST", f"/api/projects/{pid}/files")
        conn.putheader("X-Workbench", "1")
        conn.putheader("Content-Length", str(60 * 1024 * 1024))
        conn.endheaders()
        res = conn.getresponse()
        self.assertEqual(res.status, 413)
        conn.close()


class RestartTests(ApiTestBase):
    load_samples = True

    def test_state_survives_restart(self):
        projects = self.c.req("GET", "/api/projects")[1]
        self.assertEqual(len(projects), 3)  # 初回起動でサンプルを読込
        self.assertTrue(all(p["is_sample"] for p in projects))
        pid = self.c.req("POST", "/api/projects", {"title": "再起動後も残る"})[1]["id"]
        self.c.req("POST", f"/api/projects/{pid}/claims", {"text": "主張", "kind": "仮説"})
        self.c.req("DELETE", f"/api/projects/{projects[0]['id']}")
        self.stop()
        self.start()  # 同じデータフォルダで再起動
        after = self.c.req("GET", "/api/projects")[1]
        self.assertEqual(len(after), 3)  # サンプルが二重に読み込まれない・削除状態も維持
        b = self.c.req("GET", f"/api/projects/{pid}")[1]
        self.assertEqual(b["claims"][0]["kind"], "仮説")
        backups = self.c.req("GET", "/api/backups")[1]
        self.assertTrue(any(x["name"].endswith("_startup.db") for x in backups))  # 起動時の自動バックアップ


if __name__ == "__main__":
    unittest.main()
