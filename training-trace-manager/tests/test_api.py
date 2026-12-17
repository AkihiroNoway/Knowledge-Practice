"""HTTP API の結合テスト(実サーバを起動して検証)。"""
import json
import threading
import unittest
import urllib.error
import urllib.request
from urllib.parse import quote

from tests.helpers import TempAppCase
from ttm.server import make_server


class ApiCase(TempAppCase):
    with_samples = True

    def setUp(self):
        super().setUp()
        self.srv = make_server(self.app, "127.0.0.1", 0, quiet=True)
        self.base = f"http://127.0.0.1:{self.srv.server_address[1]}"
        self.th = threading.Thread(target=self.srv.serve_forever, daemon=True)
        self.th.start()

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        super().tearDown()

    def req(self, method, path, body=None, csrf=True, actor="テスト太郎", headers=None):
        h = {"X-TTM-Actor": quote(actor)}
        if csrf:
            h["X-TTM-Request"] = "1"
        data = None
        if body is not None:
            data = body if isinstance(body, bytes) else json.dumps(body).encode()
            h["Content-Type"] = "application/json"
        h.update(headers or {})
        r = urllib.request.Request(self.base + path, data=data, method=method, headers=h)
        try:
            with urllib.request.urlopen(r) as res:
                raw = res.read()
                ctype = res.headers.get("Content-Type", "")
                return res.status, (json.loads(raw) if "json" in ctype else raw), res.headers
        except urllib.error.HTTPError as e:
            raw = e.read()
            return e.code, json.loads(raw) if raw else None, e.headers


class ApiTests(ApiCase):
    def pid(self, code="PY"):
        return self.s.find_project_by_code(code)["id"]

    def test_static_and_security_headers(self):
        st, body, h = self.req("GET", "/")
        self.assertEqual(st, 200)
        self.assertIn("研修要求トレーサビリティ管理".encode(), body)
        self.assertIn("default-src 'self'", h["Content-Security-Policy"])
        self.assertEqual(h["X-Frame-Options"], "DENY")
        for path in ("/app.js", "/app.css", "/theme.js"):
            self.assertEqual(self.req("GET", path)[0], 200, path)

    def test_path_traversal_blocked(self):
        for p in ("/../ttm/server.py", "/%2e%2e/%2e%2e/run.py", "/static/../../run.py"):
            self.assertEqual(self.req("GET", p)[0], 404, p)

    def test_host_header_check(self):
        st, body, _ = self.req("GET", "/api/projects", headers={"Host": "evil.example.com"})
        self.assertEqual(st, 403)

    def test_csrf_header_required_for_mutation(self):
        st, body, _ = self.req("POST", f"/api/projects/{self.pid()}/items", {"type": "CR", "title": "x"}, csrf=False)
        self.assertEqual(st, 403)

    def test_crud_flow_and_actor(self):
        pid = self.pid()
        st, it, _ = self.req("POST", f"/api/projects/{pid}/items", {"type": "OBJ", "title": "API目標"})
        self.assertEqual(st, 201)
        self.assertEqual(it["uid"], "PY-OBJ-008")
        st, up, _ = self.req("PUT", f"/api/items/{it['id']}", {"title": "API目標(改)", "expected_version": 1})
        self.assertEqual((st, up["version"]), (200, 2))
        st, err, _ = self.req("PUT", f"/api/items/{it['id']}", {"title": "古い版", "expected_version": 1})
        self.assertEqual(st, 409)
        self.assertIn("他の操作で更新", err["error"])
        st, detail, _ = self.req("GET", f"/api/items/{it['id']}")
        self.assertEqual(detail["history"][0]["actor"], "テスト太郎")
        st, _, _ = self.req("POST", f"/api/items/{it['id']}/approval", {"action": "approve"})
        self.assertEqual(st, 200)
        st, _, _ = self.req("DELETE", f"/api/items/{it['id']}")
        self.assertEqual(st, 200)
        st, _, _ = self.req("POST", f"/api/items/{it['id']}/restore")
        self.assertEqual(st, 200)

    def test_links_and_matrix(self):
        pid = self.pid()
        items = self.req("GET", f"/api/projects/{pid}/items")[1]
        mat6 = next(i for i in items if i["uid"] == "PY-MAT-006")
        cur7 = next(i for i in items if i["uid"] == "PY-CUR-007")
        st, l, _ = self.req("POST", f"/api/projects/{pid}/links", {"source_id": mat6["id"], "target_id": cur7["id"]})
        self.assertEqual((st, l["source_uid"], l["kind"]), (201, "PY-CUR-007", "使用"))
        st, _, _ = self.req("POST", f"/api/projects/{pid}/links", {"source_id": mat6["id"], "target_id": cur7["id"]})
        self.assertEqual(st, 409)
        st, m, _ = self.req("GET", f"/api/projects/{pid}/matrix?preset=req_mat")
        self.assertEqual(st, 200)
        self.assertEqual(m["uncovered_cols"], 0)  # MAT-006 が要求に追跡可能になった
        st, m, _ = self.req("GET", f"/api/projects/{pid}/matrix?rows=OBJ&cols=EV&indirect=1")
        self.assertEqual(st, 200)
        self.assertEqual(self.req("GET", f"/api/projects/{pid}/matrix?rows=XX&cols=EV")[0], 400)
        self.assertEqual(self.req("GET", f"/api/projects/{pid}/matrix?preset=nope")[0], 400)
        st, _, _ = self.req("PUT", f"/api/links/{l['id']}", {"kind": "関連"})
        self.assertEqual(st, 200)
        st, _, _ = self.req("DELETE", f"/api/links/{l['id']}")
        self.assertEqual(st, 200)

    def test_analysis_impact_dashboard(self):
        pid = self.pid("PMO")
        st, a, _ = self.req("GET", f"/api/projects/{pid}/analysis")
        self.assertEqual(st, 200)
        self.assertEqual(a["time"]["curriculum_minutes"], 750)
        chg = next(i for i in self.req("GET", f"/api/projects/{pid}/items")[1] if i["uid"] == "PMO-CHG-001")
        st, im, _ = self.req("GET", f"/api/projects/{pid}/impact?item_id={chg['id']}")
        self.assertEqual(st, 200)
        self.assertGreater(im["summary"]["total"], 0)
        self.assertEqual(self.req("GET", f"/api/projects/{pid}/impact?item_id=abc")[0], 400)
        self.assertEqual(self.req("GET", f"/api/projects/{pid}/impact?item_id=99999")[0], 404)
        st, d, _ = self.req("GET", f"/api/projects/{pid}/dashboard")
        self.assertEqual(sum(d["by_type"].values()), 44)

    def test_bulk_approval(self):
        pid = self.pid()
        items = self.req("GET", f"/api/projects/{pid}/items")[1]
        targets = [i["id"] for i in items if i["status"] in ("下書き", "レビュー待ち")]
        approved = next(i["id"] for i in items if i["status"] == "承認済")
        st, r, _ = self.req("POST", "/api/items/bulk-approval", {"ids": targets + [approved], "action": "approve"})
        self.assertEqual(st, 200)
        self.assertEqual(len(r["done"]), len(targets))
        self.assertEqual(len(r["failed"]), 1)
        self.assertEqual(self.req("POST", "/api/items/bulk-approval", {"ids": [], "action": "approve"})[0], 400)

    def test_baseline_endpoints(self):
        pid = self.pid()
        st, b, _ = self.req("POST", f"/api/projects/{pid}/baselines", {"name": "初版"})
        self.assertEqual(st, 201)
        st, d, _ = self.req("GET", f"/api/baselines/{b['id']}/diff")
        self.assertEqual(d["summary"]["items_changed"], 0)
        self.assertEqual(self.req("POST", f"/api/projects/{pid}/baselines", {"name": ""})[0], 400)

    def test_exports(self):
        pid = self.pid()
        st, data, h = self.req("GET", f"/api/projects/{pid}/export.xlsx")
        self.assertEqual(st, 200)
        self.assertTrue(data.startswith(b"PK"))
        self.assertIn("attachment", h["Content-Disposition"])
        st, data, h = self.req("GET", f"/api/projects/{pid}/export.json")
        self.assertEqual(data["format"], "ttm-project")
        st, data, h = self.req("GET", "/api/export.json")
        self.assertEqual(len(data["projects"]), 2)

    def test_import_and_backup_endpoints(self):
        data = self.req("GET", f"/api/projects/{self.pid()}/export.json")[1]
        st, r, _ = self.req("POST", "/api/import?mode=add&code=PYC", data)
        self.assertEqual(st, 201)
        st, r, _ = self.req("POST", "/api/import?mode=add", data)
        self.assertEqual(st, 400)
        st, b, _ = self.req("POST", "/api/backups")
        self.assertEqual(st, 201)
        st, lst, _ = self.req("GET", "/api/backups")
        self.assertIn(b["name"], [x["name"] for x in lst])
        st, r, _ = self.req("POST", "/api/backups/restore", {"name": b["name"]})
        self.assertEqual(st, 200)
        self.assertEqual(self.req("POST", "/api/backups/restore", {"name": "../../etc/passwd"})[0], 400)

    def test_error_handling(self):
        self.assertEqual(self.req("GET", "/api/nothing")[0], 404)
        self.assertEqual(self.req("GET", "/api/items/99999")[0], 404)
        self.assertEqual(self.req("PUT", "/api/projects")[0], 405)
        st, err, _ = self.req("POST", f"/api/projects/{self.pid()}/items", b"{bad json")
        self.assertEqual(st, 400)
        st, err, _ = self.req("POST", f"/api/projects/{self.pid()}/items", [1, 2])
        self.assertEqual(st, 400)
        st, err, _ = self.req("POST", f"/api/projects/{self.pid()}/items", {"type": "CR", "title": ""})
        self.assertEqual(st, 400)
        self.assertIn("タイトル", err["error"])

    def test_project_delete_requires_confirmation(self):
        st, p, _ = self.req("POST", "/api/projects", {"code": "DEL", "name": "削除用"})
        self.assertEqual(st, 201)
        self.assertEqual(self.req("DELETE", f"/api/projects/{p['id']}?confirm=XXX")[0], 400)
        st, r, _ = self.req("DELETE", f"/api/projects/{p['id']}?confirm=DEL")
        self.assertEqual(st, 200)
        self.assertTrue(r["safety_backup"])

    def test_sample_reset_endpoint(self):
        st, r, _ = self.req("POST", "/api/samples/reset")
        self.assertEqual(st, 200)
        self.assertEqual(set(r["projects"]), {"PY", "PMO"})


if __name__ == "__main__":
    unittest.main()
