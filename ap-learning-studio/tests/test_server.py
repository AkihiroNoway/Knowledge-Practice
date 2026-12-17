"""HTTP API の結合テスト。実際にサーバーを起動して通信する。"""
import http.client
import json
import shutil
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer

from apls import server as srv
from apls import services as S
from apls import validation as V


class Server:
    def __init__(self, data_dir):
        self.app = srv.App(data_dir)
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), srv.make_handler(self.app, {"localhost", "127.0.0.1"}))
        self.port = self.httpd.server_address[1]
        self.t = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.t.start()

    def stop(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.app.db.close()
        S._node_cache.clear()

    def req(self, method, path, body=None, headers=None, raw=None):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        h = {"Host": "localhost"}
        data = raw
        if body is not None:
            data = json.dumps(body).encode()
            h["Content-Type"] = "application/json"
        h.update(headers or {})
        c.request(method, path, body=data, headers=h)
        r = c.getresponse()
        payload = r.read()
        c.close()
        ctype = r.getheader("Content-Type") or ""
        return r.status, (json.loads(payload) if "json" in ctype else payload), r


class ServerTest(unittest.TestCase):
    def setUp(self):
        V.set_today("2026-12-17")
        self.dir = tempfile.mkdtemp(prefix="apls-srv-")
        self.s = Server(self.dir)

    def tearDown(self):
        self.s.stop()
        V.set_today(None)
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_meta_and_static(self):
        st, meta, _ = self.s.req("GET", "/api/meta")
        self.assertEqual(st, 200)
        self.assertEqual(meta["syllabus_version"], "Ver.7.2")
        st, body, r = self.s.req("GET", "/")
        self.assertEqual(st, 200)
        self.assertIn(b"AP Learning Studio", body)
        self.assertIn("default-src 'self'", r.getheader("Content-Security-Policy"))
        st, _, r = self.s.req("GET", "/js/app.js")
        self.assertEqual(st, 200)
        self.assertTrue(r.getheader("Content-Type").startswith("text/javascript"))

    def test_security_checks(self):
        st, _, _ = self.s.req("GET", "/api/meta", headers={"Host": "evil.example"})
        self.assertEqual(st, 403)
        for path in ("/../apls/db.py", "/%2e%2e/apls/db.py", "/css/../../apls/db.py"):
            st, _, _ = self.s.req("GET", path)
            self.assertEqual(st, 404, path)
        st, _, _ = self.s.req("GET", "/api/nothing")
        self.assertEqual(st, 404)
        st, _, _ = self.s.req("DELETE", "/index.html")
        self.assertEqual(st, 405)

    def test_body_validation(self):
        st, err, _ = self.s.req("POST", "/api/concepts", raw=b"{bad", headers={"Content-Type": "application/json"})
        self.assertEqual(st, 400)
        st, err, _ = self.s.req("POST", "/api/concepts", raw=b"name=x", headers={"Content-Type": "application/x-www-form-urlencoded"})
        self.assertEqual(st, 415)
        st, err, _ = self.s.req("POST", "/api/concepts", raw=b"[1,2]", headers={"Content-Type": "application/json"})
        self.assertEqual(st, 400)
        st, err, _ = self.s.req("POST", "/api/concepts", {"name": "", "syllabus_id": "C9-2"})
        self.assertEqual((st, err["field"]), (400, "name"))
        st, err, _ = self.s.req("GET", "/api/concepts/99999")
        self.assertEqual(st, 404)

    def test_crud_flow(self):
        st, c, _ = self.s.req("POST", "/api/concepts", {"name": "TCP", "syllabus_id": "C10-3"})
        self.assertEqual(st, 201)
        st, q, _ = self.s.req("POST", "/api/questions", {"title": "TCPの特徴", "exam_part": "A", "concept_ids": [c["id"]]})
        self.assertEqual(st, 201)
        st, r, _ = self.s.req("POST", f"/api/questions/{q['id']}/attempts", {"result": "incorrect", "error_cause": "knowledge_gap"})
        self.assertEqual((st, r["stage"]), (201, 1))  # 演習記録の作成
        st, plans, _ = self.s.req("POST", "/api/plans/generate", {"mode": "short", "days": 3})
        self.assertEqual((st, len(plans)), (200, 3))
        st, md, _ = self.s.req("GET", f"/api/plans/{plans[0]['id']}/markdown")
        self.assertIn("## 学習目標", md["markdown"])
        st, ov, _ = self.s.req("GET", "/api/analytics/overview")
        self.assertEqual(ov["questions_total"], 1)

    def test_export_import_and_persistence_after_restart(self):
        self.s.req("POST", "/api/sample/load")
        self.s.req("POST", "/api/concepts", {"name": "実データ", "syllabus_id": "C1-1"})
        st, data, r = self.s.req("GET", "/api/export")
        self.assertIn("attachment", r.getheader("Content-Disposition"))
        st, v, _ = self.s.req("POST", "/api/import/validate", data)
        self.assertEqual(st, 200)
        self.assertEqual(v["summary"]["concepts"], 49)
        st, settings, _ = self.s.req("PUT", "/api/settings", {"theme": "dark", "exam_date": "2027-04-19"})
        self.assertEqual(st, 200)
        # 再起動 (同じデータフォルダで新しいサーバー)
        self.s.stop()
        self.s = Server(self.dir)
        st, concepts, _ = self.s.req("GET", "/api/concepts?sample=exclude")
        self.assertEqual([c["name"] for c in concepts], ["実データ"])
        st, settings, _ = self.s.req("GET", "/api/settings")
        self.assertEqual((settings["theme"], settings["exam_date"]), ("dark", "2027-04-19"))
        st, sample, _ = self.s.req("GET", "/api/sample")
        self.assertTrue(sample["loaded"])
        st, res, _ = self.s.req("POST", "/api/import", data)
        self.assertEqual(st, 200)
        st, backups, _ = self.s.req("GET", "/api/backups")
        self.assertIn(res["backup"], [b["name"] for b in backups])


if __name__ == "__main__":
    unittest.main()
