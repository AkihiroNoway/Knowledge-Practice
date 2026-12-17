"""HTTP API の結合テスト(実際にサーバーを起動して検証する)。"""
import http.client
import io
import json
import os
import threading
import unittest
import zipfile

from tests.helpers import GOOD_SKILL, TempDirMixin, make_zip
from aisam.server import App, make_server


class ApiTest(TempDirMixin, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self.data_dir = os.path.join(self.tmp, "data")
        self._start()

    def _start(self):
        self.app = App(self.data_dir)
        self.srv = make_server(self.app, "127.0.0.1", 0, quiet=True)
        self.port = self.srv.server_address[1]
        self.th = threading.Thread(target=self.srv.serve_forever, daemon=True)
        self.th.start()

    def _stop(self):
        self.srv.shutdown()
        self.srv.server_close()
        self.app.store.close()

    def tearDown(self):
        self._stop()
        super().tearDown()

    def req(self, method, path, body=None, headers=None, raw=False):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        h = {"X-AISAM": "1"}
        h.update(headers or {})
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode()
            h["Content-Type"] = "application/json"
        c.request(method, path, body=body, headers=h)
        r = c.getresponse()
        data = r.read()
        c.close()
        if raw:
            return r.status, data, r
        return r.status, (json.loads(data) if r.getheader("Content-Type", "").startswith("application/json") else data)

    def import_zip(self, files, name="my-skill", kind="skill"):
        return self.req("POST", f"/api/packages/import?name={name}&kind={kind}&display_name=%E8%A1%A8%E7%A4%BA&tags=a,b",
                        make_zip(list(files.items())), {"Content-Type": "application/zip"})

    def test_static_and_security_headers(self):
        st, data, r = self.req("GET", "/", raw=True)
        self.assertEqual(st, 200)
        self.assertIn("AI Skills", data.decode())
        self.assertIn("default-src 'self'", r.getheader("Content-Security-Policy"))
        self.assertEqual(r.getheader("X-Frame-Options"), "DENY")
        self.assertEqual(self.req("GET", "/../aisam/server.py")[0], 404)
        self.assertEqual(self.req("GET", "/%2e%2e/aisam/server.py")[0], 404)

    def test_csrf_and_host_guard(self):
        st, _ = self.req("POST", "/api/packages", {"name": "x"}, {"X-AISAM": ""})
        self.assertEqual(st, 403)
        st, _ = self.req("GET", "/api/health", headers={"Host": "attacker.example"})
        self.assertEqual(st, 403)
        self.assertEqual(self.req("GET", "/api/health")[0], 200)

    def test_import_flow_and_versioning(self):
        st, rep = self.req("POST", "/api/import/analyze", make_zip([("my-skill/SKILL.md", GOOD_SKILL)]))
        self.assertEqual(st, 200)
        self.assertTrue(rep["ok"])
        self.assertEqual(rep["detected"]["name"], "my-skill")
        self.assertTrue(rep["detected"]["name_valid"])

        st, p = self.import_zip({"SKILL.md": GOOD_SKILL, "references/ref.md": "r"})
        self.assertEqual(st, 201, p)
        pid = p["id"]
        self.assertEqual(p["tags"], ["a", "b"])
        self.assertEqual(p["display_name"], "表示")

        st, tree = self.req("GET", f"/api/packages/{pid}/tree")
        self.assertEqual([f["path"] for f in tree["files"]], ["SKILL.md", "references/ref.md"])
        st, f = self.req("GET", f"/api/packages/{pid}/file?path=SKILL.md")
        st, w = self.req("PUT", f"/api/packages/{pid}/draft/file", {"path": "SKILL.md", "content": f["text"] + "追記\n", "expected_sha": f["sha"]})
        self.assertEqual(st, 200)
        # 古い sha での上書きは拒否
        st, _ = self.req("PUT", f"/api/packages/{pid}/draft/file", {"path": "SKILL.md", "content": "x", "expected_sha": f["sha"]})
        self.assertEqual(st, 409)
        st, _ = self.req("POST", f"/api/packages/{pid}/draft/commit", {"reason": ""})
        self.assertEqual(st, 400)
        st, v = self.req("POST", f"/api/packages/{pid}/draft/commit", {"reason": "追記"})
        self.assertEqual(v["number"], 2)
        st, d = self.req("GET", f"/api/packages/{pid}/diff?old={p['latest_version']['id']}&new={v['id']}")
        self.assertIn("+追記", d["files"][0]["unified"])
        st, vs = self.req("GET", f"/api/packages/{pid}/versions")
        self.assertTrue(vs[-1]["is_original"])

        # ZIPから新しい版
        st, v3 = self.req("POST", f"/api/packages/{pid}/import-version?reason=%E5%A4%96%E9%83%A8", make_zip([("SKILL.md", GOOD_SKILL)]))
        self.assertEqual(st, 201, v3)
        self.assertEqual(v3["change_detail"]["removed"], ["references/ref.md"])

    def test_import_rejects_unsafe_zip(self):
        st, r = self.import_zip({"SKILL.md": GOOD_SKILL, "../evil.md": "x"})
        self.assertEqual(st, 400)
        self.assertIn("report", r)
        self.assertEqual(self.req("GET", "/api/packages")[1], [])

    def test_import_invalid_name(self):
        st, r = self.import_zip({"SKILL.md": GOOD_SKILL}, name="Bad_Name")
        self.assertEqual(st, 400)
        self.assertIn("パッケージ名", r["error"])

    def test_check_export_download(self):
        st, p = self.import_zip({"SKILL.md": GOOD_SKILL, "references/ref.md": "r"})
        pid = p["id"]
        st, c = self.req("GET", f"/api/packages/{pid}/check")
        self.assertEqual(c["summary"].get("error", 0), 0)
        self.assertIn("claude-skills", c["platform_summary"])
        st, data, r = self.req("GET", f"/api/packages/{pid}/export?platform=claude-skills", raw=True)
        self.assertEqual(st, 200)
        self.assertIn("filename*=UTF-8''my-skill_v1_claude-skills.zip", r.getheader("Content-Disposition"))
        self.assertEqual(sorted(zipfile.ZipFile(io.BytesIO(data)).namelist()), ["my-skill/SKILL.md", "my-skill/references/ref.md"])
        st, prev = self.req("GET", f"/api/packages/{pid}/export?platform=claude-skills&mode=preview")
        self.assertIn("出力レポート", prev["report"])
        st, data, _ = self.req("GET", f"/api/packages/{pid}/download", raw=True)
        self.assertEqual(st, 200)
        self.assertEqual(self.req("GET", f"/api/packages/{pid}/export?platform=nope")[0], 400)

    def test_tests_and_regression_and_csv(self):
        st, p = self.import_zip({"SKILL.md": GOOD_SKILL})
        pid, v1 = p["id"], p["latest_version"]["id"]
        st, sc = self.req("POST", f"/api/packages/{pid}/scenarios", {"title": "t", "category": "conflict", "expected": ["「a」"]})
        self.assertEqual(st, 201)
        st, _ = self.req("POST", f"/api/packages/{pid}/scenarios", {"title": "t", "category": "normal"})
        self.assertEqual(st, 400)
        st, run = self.req("POST", f"/api/packages/{pid}/runs", {"version_id": v1, "platform": "claude-skills", "results": [{"scenario_id": sc["id"], "verdict": "pass"}]})
        self.assertEqual(st, 201)
        st, reg = self.req("GET", f"/api/packages/{pid}/regression?base={v1}&target={v1}")
        self.assertEqual(reg["counts"]["same"], 1)
        st, data, r = self.req("GET", f"/api/packages/{pid}/runs/csv", raw=True)
        self.assertTrue(data.startswith("\ufeff".encode()))
        self.assertIn("合格", data.decode("utf-8-sig"))
        st, sheet, _ = self.req("GET", f"/api/packages/{pid}/scenarios/sheet", raw=True)
        self.assertIn("期待する動作", sheet.decode())
        st, ac = self.req("POST", "/api/autocheck", {"response": "a", "expected": ["「a」"], "forbidden": []})
        self.assertEqual(ac["suggestion"], "pass")

    def test_backup_restore_and_delete(self):
        st, p = self.import_zip({"SKILL.md": GOOD_SKILL})
        st, b = self.req("POST", "/api/backups", {"label": "x"})
        self.assertEqual(st, 201)
        self.assertNotIn("path", b)
        st, r = self.req("POST", f"/api/packages/{p['id']}/delete", {"confirm_name": "wrong"})
        self.assertEqual(st, 400)
        st, r = self.req("POST", f"/api/packages/{p['id']}/delete", {"confirm_name": "my-skill"})
        self.assertEqual(st, 200)
        self.assertTrue(r["backup"].startswith("aisam-backup-"))
        self.assertEqual(self.req("GET", "/api/packages")[1], [])
        st, r = self.req("POST", f"/api/backups/{r['backup']}/restore")
        self.assertEqual(st, 200, r)
        self.assertEqual([x["name"] for x in self.req("GET", "/api/packages")[1]], ["my-skill"])
        st, _ = self.req("GET", "/api/backups/..%2Fa.zip")
        self.assertIn(st, (400, 404))

    def test_state_survives_restart(self):
        st, p = self.import_zip({"SKILL.md": GOOD_SKILL})
        self.req("PUT", f"/api/packages/{p['id']}/draft/file", {"path": "x.md", "content": "draft"})
        self._stop()
        self._start()
        st, p2 = self.req("GET", f"/api/packages/{p['id']}")
        self.assertTrue(p2["has_draft"])
        st, f = self.req("GET", f"/api/packages/{p['id']}/file?path=x.md&version=draft")
        self.assertEqual(f["text"], "draft")

    def test_samples_and_platforms(self):
        st, r = self.req("POST", "/api/samples/load")
        self.assertEqual(len(r["created"]), 5)
        st, pl = self.req("GET", "/api/platforms")
        self.assertTrue(all(x["config_errors"] == [] for x in pl))
        st, r = self.req("POST", "/api/samples/remove")
        self.assertEqual(len(r["removed"]), 5)

    def test_bad_json_and_404(self):
        st, r = self.req("POST", "/api/packages", b"{bad", {"Content-Type": "application/json"})
        self.assertEqual(st, 400)
        self.assertEqual(self.req("GET", "/api/packages/999")[0], 404)
        self.assertEqual(self.req("GET", "/api/packages/abc")[0], 404)
        self.assertEqual(self.req("GET", "/api/nothing")[0], 404)

    def test_create_from_template_passes_checks(self):
        st, p = self.req("POST", "/api/packages", {"name": "new-skill", "kind": "skill", "display_name": "新", "description": "用途。使う場面。"})
        self.assertEqual(st, 201)
        st, c = self.req("GET", f"/api/packages/{p['id']}/check?platforms=claude-skills")
        self.assertEqual(c["platform_summary"]["claude-skills"].get("error", 0), 0, c["platforms"])


if __name__ == "__main__":
    unittest.main()
