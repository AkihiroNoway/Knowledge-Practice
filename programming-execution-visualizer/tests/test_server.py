"""HTTP API のテスト(実際にサーバーを起動して通信する)。"""
import http.client
import json
import shutil
import tempfile
import threading
import unittest

from pev.server import make_server


class ServerCase(unittest.TestCase):
    mode = "samples"

    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp(prefix="pev-srv-")
        cls.start_server()

    @classmethod
    def start_server(cls):
        cls.httpd, cls.app = make_server("127.0.0.1", 0, cls.mode, cls.dir)
        cls.port = cls.httpd.server_address[1]
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def stop_server(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()

    @classmethod
    def tearDownClass(cls):
        cls.stop_server()
        shutil.rmtree(cls.dir, ignore_errors=True)

    def req(self, method, path, body=None, token=True, host=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        headers = {}
        if token:
            headers["X-PEV-Token"] = self.app.token
        if host:
            headers["Host"] = host
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
        conn.request(method, path, body=data, headers=headers)
        res = conn.getresponse()
        raw = res.read()
        conn.close()
        try:
            return res.status, json.loads(raw.decode()), res
        except ValueError:
            return res.status, raw, res


class TestSamplesMode(ServerCase):
    def test_config_and_content(self):
        status, cfg, _ = self.req("GET", "/api/config")
        self.assertEqual(status, 200)
        self.assertEqual(cfg["mode"], "samples")
        self.assertEqual([l["id"] for l in cfg["languages"]], ["python", "java"])
        status, content, _ = self.req("GET", "/api/content")
        self.assertEqual(set(content), {"samples", "quizzes", "exercises"})

    def test_index_has_token_and_security_headers(self):
        status, body, res = self.req("GET", "/")
        self.assertEqual(status, 200)
        self.assertIn(self.app.token.encode(), body)
        self.assertIn("default-src 'self'", res.getheader("Content-Security-Policy"))
        self.assertEqual(res.getheader("X-Frame-Options"), "DENY")

    def test_run_registered_sample(self):
        code = self.app.content.data["samples"][0]["code"]
        status, trace, _ = self.req("POST", "/api/run", {"language": "python", "code": code})
        self.assertEqual(status, 200)
        self.assertEqual(trace["status"], "ok")
        self.assertEqual(trace["registered"]["id"], "s-variables")

    def test_run_unregistered_is_rejected(self):
        status, trace, _ = self.req("POST", "/api/run", {"language": "python", "code": "print('hello')\n"})
        self.assertEqual(status, 200)
        self.assertEqual(trace["status"], "rejected")

    def test_write_requires_token(self):
        status, body, _ = self.req("POST", "/api/run", {"code": "x=1"}, token=False)
        self.assertEqual(status, 403)
        status, body, _ = self.req("POST", "/api/snippets", {"title": "t", "code": "x"}, token=False)
        self.assertEqual(status, 403)

    def test_foreign_host_rejected(self):
        status, _, _ = self.req("GET", "/api/config", host="evil.example.com")
        self.assertEqual(status, 403)
        status, _, _ = self.req("GET", "/api/config", host="localhost:1234")
        self.assertEqual(status, 200)

    def test_static_path_traversal(self):
        for path in ("/../pev/server.py", "/%2e%2e/pev/server.py", "/css/../../pev/server.py"):
            status, _, _ = self.req("GET", path)
            self.assertEqual(status, 404, path)

    def test_bad_requests(self):
        self.assertEqual(self.req("POST", "/api/run", {"code": ""})[0], 400)
        self.assertEqual(self.req("POST", "/api/run", {"code": "x", "language": "cobol"})[0], 400)
        self.assertEqual(self.req("POST", "/api/run", {"code": "x", "stdin": "a" * 10001})[0], 400)
        self.assertEqual(self.req("GET", "/api/unknown")[0], 404)
        self.assertEqual(self.req("DELETE", "/api/snippets/nothing")[0], 404)

    def test_java_is_reported_unsupported(self):
        status, trace, _ = self.req("POST", "/api/run", {"language": "java", "code": "class A {}"})
        self.assertEqual(trace["status"], "unsupported")

    def test_exercise_check_in_samples_mode(self):
        ex = self.app.content.find("exercises", "e-max")
        status, res, _ = self.req("POST", "/api/exercises/e-max/check", {"code": ex["solution"]})
        self.assertEqual(res["status"], "passed")
        status, res, _ = self.req("POST", "/api/exercises/e-max/check", {"code": ex["starter"]})
        self.assertEqual(res["status"], "failed")
        status, res, _ = self.req("POST", "/api/exercises/e-max/check", {"code": "print(45)\n"})
        self.assertEqual(res["status"], "rejected")

    def test_snippet_crud_export_import_backup(self):
        status, s, _ = self.req("POST", "/api/snippets", {"title": "API", "code": "x = 1\n"})
        self.assertEqual(status, 200)
        status, data, res = self.req("GET", "/api/export")
        self.assertIn("attachment", res.getheader("Content-Disposition"))
        self.assertTrue(any(x["id"] == s["id"] for x in data["snippets"]))
        status, r, _ = self.req("POST", "/api/import", {"data": data, "mode": "merge"})
        self.assertEqual(status, 200)
        status, r, _ = self.req("POST", "/api/import", {"data": {"schema": "x"}, "mode": "merge"})
        self.assertEqual(status, 400)
        status, b, _ = self.req("POST", "/api/backups", {})
        status, lst, _ = self.req("GET", "/api/backups")
        self.assertIn(b["backup"], [x["name"] for x in lst["backups"]])
        status, r, _ = self.req("DELETE", f"/api/snippets/{s['id']}")
        self.assertEqual(status, 200)
        status, r, _ = self.req("POST", f"/api/backups/{b['backup']}/restore", {})
        self.assertEqual(status, 200)
        status, ud, _ = self.req("GET", "/api/userdata")
        self.assertTrue(any(x["id"] == s["id"] for x in ud["snippets"]))


class TestCustomModeAndRestart(ServerCase):
    mode = "custom"

    def test_custom_code_runs_with_policy(self):
        status, trace, _ = self.req("POST", "/api/run", {"code": "x = 2\nprint(x * 3)\n"})
        self.assertEqual(trace["status"], "ok")
        self.assertEqual(trace["stdout"], "6\n")
        status, trace, _ = self.req("POST", "/api/run", {"code": "import os\n"})
        self.assertEqual(trace["status"], "policy_error")

    def test_exercise_check_custom_code(self):
        status, res, _ = self.req("POST", "/api/exercises/e-max/check",
                                  {"code": "numbers = [12, 45, 7, 30]\nprint(max(numbers))\n"})
        self.assertEqual(res["status"], "passed")
        self.assertEqual(res["progress"]["status"], "passed")

    def test_state_survives_restart(self):
        status, s, _ = self.req("POST", "/api/snippets", {"title": "再起動", "code": "y = 1\n"})
        self.req("POST", "/api/progress", {"item_id": "q-range-sum", "status": "correct", "answer": "10"})
        type(self).stop_server()
        type(self).start_server()
        status, ud, _ = self.req("GET", "/api/userdata")
        self.assertTrue(any(x["id"] == s["id"] and x["title"] == "再起動" for x in ud["snippets"]))
        self.assertEqual(ud["progress"]["q-range-sum"]["status"], "correct")


if __name__ == "__main__":
    unittest.main()
