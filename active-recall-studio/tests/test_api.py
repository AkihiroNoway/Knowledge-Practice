"""HTTP API の結合テスト. 実際にサーバーを起動して通信する."""

import http.client
import json
import shutil
import tempfile
import threading
import unittest
from pathlib import Path

from ars.server import make_server
from tests.helpers import SAMPLES, base_question


class Server:
    def __init__(self, data_dir):
        self.srv = make_server(Path(data_dir), "127.0.0.1", 0, quiet=True)
        self.port = self.srv.server_address[1]
        self.thread = threading.Thread(target=self.srv.serve_forever, daemon=True)
        self.thread.start()

    def stop(self):
        self.srv.shutdown()
        self.srv.server_close()

    def req(self, method, path, body=None, headers=None, raw=False):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        h = {"X-ARS-Client": "1", "Content-Type": "application/json"}
        h.update(headers or {})
        data = body if isinstance(body, (bytes, str)) or body is None else json.dumps(body)
        conn.request(method, path, body=data, headers=h)
        res = conn.getresponse()
        payload = res.read()
        conn.close()
        if raw:
            return res.status, res.getheaders(), payload
        try:
            return res.status, json.loads(payload)
        except ValueError:
            return res.status, payload


class ApiTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="ars-api-")
        self.s = Server(self.dir)

    def tearDown(self):
        self.s.stop()
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_static_and_security_headers(self):
        st, headers, body = self.s.req("GET", "/", raw=True)
        self.assertEqual(st, 200)
        self.assertIn("Active Recall Studio".encode(), body)
        hd = dict(headers)
        self.assertIn("default-src 'self'", hd["Content-Security-Policy"])
        self.assertEqual(hd["X-Content-Type-Options"], "nosniff")
        st, _, body = self.s.req("GET", "/../ars/server.py", raw=True)
        self.assertNotIn(b"import", body[:200])  # 静的ディレクトリ外は配信しない(index.html を返す)
        st, _, body = self.s.req("GET", "/%2e%2e/ars/server.py", raw=True)
        self.assertNotIn(b"def make_server", body)
        self.assertEqual(self.s.req("GET", "/templates/template.csv", raw=True)[0], 200)

    def test_csrf_and_host_protection(self):
        st, body = self.s.req("POST", "/api/domains", {"name": "x"}, headers={"X-ARS-Client": ""})
        self.assertEqual(st, 403)
        st, _, _ = self.s.req("GET", "/api/meta", headers={"Host": "evil.example.com"}, raw=True)
        self.assertEqual(st, 403)
        st, _ = self.s.req("GET", "/api/meta", headers={"Host": "localhost:8765"})
        self.assertEqual(st, 200)

    def test_errors(self):
        self.assertEqual(self.s.req("GET", "/api/nothing")[0], 404)
        self.assertEqual(self.s.req("GET", "/api/questions/999")[0], 404)
        st, body = self.s.req("POST", "/api/questions", "{broken")
        self.assertEqual(st, 400)
        st, body = self.s.req("POST", "/api/questions", {"title": ""})
        self.assertEqual(st, 422)
        self.assertTrue(any("模範解答" in e for e in body["errors"]))
        self.assertEqual(self.s.req("POST", "/api/questions", [1, 2])[0], 400)
        self.assertEqual(self.s.req("GET", "/api/study/queue?mode=bad")[0], 400)
        self.assertEqual(self.s.req("POST", "/api/attempts/1/ai", {})[0], 404)

    def test_study_flow(self):
        st, q = self.s.req("POST", "/api/questions", base_question(qtype="calculation", answer_value=62, tolerance=0))
        self.assertEqual(st, 200)
        st, hidden = self.s.req("GET", f"/api/questions/{q['id']}?study=1")
        self.assertNotIn("model_answer", hidden)
        st, r = self.s.req("POST", "/api/attempts", {"question_id": q["id"], "answer": "答え: 62", "duration_sec": 12})
        self.assertEqual(st, 200)
        self.assertTrue(r["attempt"]["auto_eval"]["numeric"]["match"])
        self.assertIn("model_answer", r["question"])
        aid = r["attempt"]["id"]
        self.assertEqual(self.s.req("PUT", f"/api/attempts/{aid}/self", {"self_score": 7})[0], 422)
        st, r = self.s.req("PUT", f"/api/attempts/{aid}/self", {"self_score": 2, "checked_points": [0], "confidence": 2, "reflection": "r"})
        self.assertEqual(st, 200)
        self.assertIn("recommendations", r)
        self.assertEqual(r["attempt"]["self_score"], 2)
        # AI評価は既定で無効(自己評価とは独立)
        st, body = self.s.req("POST", f"/api/attempts/{aid}/ai", {})
        self.assertEqual(st, 503)
        self.assertIn("無効", body["error"])
        st, hist = self.s.req("GET", "/api/attempts?rated=1")
        self.assertEqual(len(hist["items"]), 1)
        self.assertIsNone(hist["items"][0]["ai_eval"])

    def test_settings_and_key_not_exposed(self):
        st, r = self.s.req("PUT", "/api/settings", {"theme": "dark", "ai_enabled": True})
        self.assertEqual(r["settings"]["theme"], "dark")
        self.assertEqual(self.s.req("PUT", "/api/settings", {"theme": "pink"})[0], 422)
        self.assertEqual(self.s.req("PUT", "/api/settings", {"ai_enabled": "yes"})[0], 422)
        st, r = self.s.req("PUT", "/api/settings/api-key", {"api_key": "sk-ant-abc_123"})
        self.assertTrue(r["ai"]["stored_key"])
        self.assertNotIn("sk-ant-abc_123", json.dumps(r))
        self.assertEqual(self.s.req("PUT", "/api/settings/api-key", {"api_key": "bad key;"})[0], 422)
        _, _, exported = self.s.req("GET", "/api/export?scope=all", raw=True)
        self.assertNotIn(b"sk-ant-abc_123", exported)

    def test_import_preview_commit(self):
        md = "# 分野: 物理\n## 慣性の法則\n形式: 用語の定義\n### 問題\np\n### 模範解答\na\n## 誤り\n形式: 不明形式\n### 問題\np\n### 模範解答\na\n"
        st, r = self.s.req("POST", "/api/import/preview", {"format": "md", "content": md})
        self.assertEqual((r["total"], r["valid"], r["invalid"]), (2, 1, 1))
        st, r = self.s.req("POST", "/api/import/commit", {"format": "md", "content": md})
        self.assertEqual(st, 422)  # エラー行があれば既定では登録しない
        st, r = self.s.req("POST", "/api/import/commit", {"format": "md", "content": md, "skip_invalid": True})
        self.assertEqual((r["created"], r["skipped_invalid"]), (1, 1))
        self.assertTrue(r["backup"]["name"].endswith("before-import.json"))
        st, r = self.s.req("POST", "/api/import/preview", {"filename": "x.md", "content": md})
        self.assertEqual(r["format"], "md")
        self.assertEqual(r["duplicates"], 1)
        st, r = self.s.req("POST", "/api/import/commit", {"format": "md", "content": md, "skip_invalid": True})
        self.assertEqual((r["created"], r["skipped_duplicates"]), (0, 1))
        self.assertEqual(self.s.req("POST", "/api/import/preview", {"format": "md", "content": "  "})[0], 400)
        self.assertEqual(self.s.req("POST", "/api/import/preview", {"format": "json", "content": "{"})[0], 400)

    def test_samples_load_remove_keeps_real_data(self):
        st, r = self.s.req("POST", "/api/samples/load", {})
        self.assertEqual(r["created"], len(SAMPLES))
        st, r = self.s.req("POST", "/api/samples/load", {})
        self.assertEqual((r["created"], r["skipped"]), (0, len(SAMPLES)))
        self.s.req("POST", "/api/questions", base_question(domain="IT", title="自作問題"))
        self.assertEqual(self.s.req("POST", "/api/samples/remove", {"confirm": "x"})[0], 400)
        st, r = self.s.req("POST", "/api/samples/remove", {"confirm": "サンプル削除"})
        self.assertEqual(r["removed_questions"], len(SAMPLES))
        st, r = self.s.req("GET", "/api/questions")
        self.assertEqual([q["title"] for q in r["items"]], ["自作問題"])
        st, d = self.s.req("GET", "/api/domains")
        self.assertEqual([x["name"] for x in d["items"]], ["IT"])  # 実データが残る分野は削除しない

    def test_export_formats(self):
        self.s.req("POST", "/api/questions", base_question())
        for fmt, ctype in (("json", "application/json"), ("csv", "text/csv"), ("md", "text/markdown")):
            st, headers, body = self.s.req("GET", f"/api/export/questions?format={fmt}", raw=True)
            self.assertEqual(st, 200)
            self.assertTrue(dict(headers)["Content-Type"].startswith(ctype))
            self.assertIn("テスト用語".encode(), body)
        self.assertEqual(self.s.req("GET", "/api/export/questions?format=xml")[0], 400)
        self.assertEqual(self.s.req("GET", "/api/export?scope=x")[0], 400)

    def test_backup_restore_api(self):
        self.s.req("POST", "/api/questions", base_question(title="A"))
        st, b = self.s.req("POST", "/api/backups", {})
        self.s.req("POST", "/api/questions", base_question(title="B"))
        st, r = self.s.req("POST", "/api/restore", {"name": b["name"]})
        self.assertEqual(st, 200)
        self.assertEqual(r["restored"]["questions"], 1)
        st, lst = self.s.req("GET", "/api/backups")
        self.assertEqual(len(lst["items"]), 2)  # 手動 + 復元前の自動バックアップ
        # 復元前バックアップから元に戻せる
        st, r = self.s.req("POST", "/api/restore", {"name": r["backup"]["name"]})
        st, q = self.s.req("GET", "/api/questions?sort=title&order=asc")
        self.assertEqual([x["title"] for x in q["items"]], ["A", "B"])
        self.assertEqual(self.s.req("POST", "/api/restore", {"name": "../../etc/passwd"})[0], 400)
        self.assertEqual(self.s.req("POST", "/api/restore", {"content": "{\"format\":\"x\"}"})[0], 400)
        self.assertEqual(self.s.req("POST", "/api/restore", {})[0], 400)


class RestartPersistenceTest(unittest.TestCase):
    """再起動後に状態が復元されることを確認."""

    def test_restart(self):
        d = tempfile.mkdtemp(prefix="ars-restart-")
        try:
            s1 = Server(d)
            s1.req("POST", "/api/samples/load", {})
            _, q = s1.req("POST", "/api/questions", base_question(title="再起動テスト"))
            _, a = s1.req("POST", "/api/attempts", {"question_id": q["id"], "answer": "テストのため"})
            s1.req("PUT", f"/api/attempts/{a['attempt']['id']}/self", {"self_score": 3, "reflection": "保持されるか"})
            s1.req("PUT", "/api/settings", {"theme": "dark", "font_size": "large"})
            _, before = s1.req("GET", "/api/stats")
            s1.stop()

            s2 = Server(d)
            _, after = s2.req("GET", "/api/stats")
            for k in ("questions", "real_questions", "sample_questions", "attempts_total", "new"):
                self.assertEqual(before[k], after[k], k)
            _, q2 = s2.req("GET", f"/api/questions/{q['id']}")
            self.assertEqual(q2["last_score"], 3)
            self.assertIsNotNone(q2["due_at"])
            _, st = s2.req("GET", "/api/settings")
            self.assertEqual((st["settings"]["theme"], st["settings"]["font_size"]), ("dark", "large"))
            _, h = s2.req("GET", "/api/attempts")
            self.assertEqual(h["items"][0]["reflection"], "保持されるか")
            s2.stop()
        finally:
            shutil.rmtree(d, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
