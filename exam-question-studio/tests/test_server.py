import http.client
import json
import threading
import unittest
from urllib.parse import quote

from helpers import AppTestCase, good_question
from eqs.server import make_server


class ServerTest(AppTestCase):
    def setUp(self):
        super().setUp()
        self.srv = make_server(self.app, "127.0.0.1", 0)
        self.port = self.srv.server_address[1]
        self.th = threading.Thread(target=self.srv.serve_forever, daemon=True)
        self.th.start()

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        super().tearDown()

    def req(self, method, path, body=None, headers=None, raw=False):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        h = {"Host": f"127.0.0.1:{self.port}"}
        h.update(headers or {})
        data = None
        if body is not None:
            data = body if isinstance(body, bytes) else json.dumps(body).encode()
            h.setdefault("Content-Type", "application/json")
        c.request(method, path, body=data, headers=h)
        r = c.getresponse()
        payload = r.read()
        c.close()
        if raw:
            return r, payload
        return r.status, json.loads(payload.decode()) if payload else None

    def test_meta_and_static(self):
        s, j = self.req("GET", "/api/meta")
        self.assertEqual(s, 200)
        self.assertEqual([e["code"] for e in j["exams"]], ["IP", "FE", "AP", "PYB"])
        r, body = self.req("GET", "/", raw=True)
        self.assertEqual(r.status, 200)
        self.assertIn("Content-Security-Policy", r.headers)
        self.assertIn("Original Exam Question Studio".encode(), body)
        r, _ = self.req("GET", "/app.js", raw=True)
        self.assertEqual(r.status, 200)

    def test_path_traversal_blocked(self):
        for p in ("/../eqs/server.py", "/%2e%2e/eqs/server.py", "/..%2fREADME.md"):
            r, _ = self.req("GET", p, raw=True)
            self.assertEqual(r.status, 404, p)

    def test_host_and_origin_checks(self):
        s, _ = self.req("GET", "/api/meta", headers={"Host": "evil.example:80"})
        self.assertEqual(s, 403)
        s, _ = self.req("POST", "/api/backups", {}, headers={"Origin": "http://evil.example"})
        self.assertEqual(s, 403)
        s, _ = self.req("POST", "/api/backups", {}, headers={"Origin": f"http://localhost:{self.port}"})
        self.assertEqual(s, 201)

    def test_crud_flow(self):
        syl = self.syl()
        s, j = self.req("POST", "/api/questions", good_question("IP", syl))
        self.assertEqual(s, 201)
        qid = j["question"]["id"]
        s, j = self.req("GET", f"/api/questions/{qid}")
        self.assertEqual(j["question"]["public_id"], "Q-IP-000001")
        self.assertIn("issues", j)
        s, j = self.req("PUT", f"/api/questions/{qid}", {"estimated_difficulty": 9})
        self.assertEqual(s, 400)
        self.assertTrue(j["errors"])
        s, j = self.req("POST", f"/api/questions/{qid}/status", {"status": "approved", "reviewer": "R"})
        self.assertEqual(s, 200)
        s, j = self.req("GET", "/api/questions?exam=IP&q=" + quote("テスト"))
        self.assertEqual(len(j["items"]), 1)
        s, j = self.req("POST", "/api/check/preview", {"exam_code": "IP", "stem": "", "choices": []})
        self.assertTrue(any(i["code"] == "E001" for i in j["issues"]))

    def test_errors(self):
        self.assertEqual(self.req("GET", "/api/questions/999")[0], 404)
        self.assertEqual(self.req("GET", "/api/nothing")[0], 404)
        s, j = self.req("POST", "/api/questions", b"{broken", headers={"Content-Type": "application/json"})
        self.assertEqual(s, 400)
        self.assertEqual(self.req("POST", "/api/builder/preview", {"exam_code": "IP", "total": 0})[0], 400)

    def test_mock_take_attempt_export(self):
        ids = []
        for i in range(3):
            s, j = self.req("POST", "/api/questions", good_question("IP", self.syl(), stem=f"模擬用の独自問題 {i} はどれか。"))
            ids.append(j["question"]["id"])
            self.req("POST", f"/api/questions/{j['question']['id']}/status", {"status": "approved"})
        s, b = self.req("POST", "/api/builder/preview", {"exam_code": "IP", "total": 3, "seed": 1})
        self.assertEqual(s, 200)
        s, m = self.req("POST", "/api/mock-exams", {"title": "T", "exam_code": "IP", "time_limit_min": b["time_limit_min"],
                                                    "question_ids": b["question_ids"], "conditions": b["conditions"], "report": b["report"]})
        self.assertEqual(s, 201)
        mid = m["mock_exam"]["id"]
        s, t = self.req("GET", f"/api/mock-exams/{mid}/take")
        self.assertNotIn("is_correct", json.dumps(t))  # 受験画面に正答を渡さない
        self.assertNotIn("explanation", json.dumps(t))
        ans = {str(ids[0]): "イ", str(ids[1]): "ア"}
        s, r = self.req("POST", f"/api/mock-exams/{mid}/attempts", {"answers": ans, "taker_label": "T001"})
        self.assertEqual((r["score"], r["total"]), (1, 3))
        r, data = self.req("POST", "/api/export", {"format": "xlsx", "scope": "mock", "mock_exam_id": mid}, raw=True)
        self.assertEqual(r.status, 200)
        self.assertIn("filename*=UTF-8''", r.headers["Content-Disposition"])
        self.assertEqual(data[:2], b"PK")
        s, a = self.req("GET", "/api/analytics")
        self.assertEqual(sum(x["n"] for x in a["rows"]), 3)

    def test_results_import_csv_and_samples(self):
        s, j = self.req("POST", "/api/samples/load")
        self.assertEqual(j["created"], 24)
        csv = "\ufeff問題ID,実施日,実施名,回答数,正答数,選択肢別人数\nSMP-IP-000005,2026-12-01,研修,20,15,ア:2;イ:15;ウ:2;エ:1\n"
        s, j = self.req("POST", "/api/results/import", {"csv": csv})
        self.assertEqual((s, j["imported"]), (200, 1))
        s, j = self.req("POST", "/api/results/import", {"csv": "問題ID,回答数,正答数\nNONE,1,1\n"})
        self.assertEqual(s, 400)
        s, j = self.req("GET", "/api/quality")
        self.assertGreater(j["checked"], 0)
        s, j = self.req("POST", "/api/samples/remove")
        # 実データとして取り込んだ結果が紐づくサンプルは履歴保全のため残す
        self.assertEqual(j["removed"], 23)
        self.assertEqual(j["blocked"], ["SMP-IP-000005"])


if __name__ == "__main__":
    unittest.main()
