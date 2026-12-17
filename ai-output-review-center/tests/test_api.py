"""HTTP API の結合テスト。実際にサーバーを起動して検証する(再起動後の状態復元を含む)。"""

import http.client
import json
import os
import shutil
import tempfile
import threading
import unittest

from aorc.server import make_server

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SAMPLE = os.path.join(BASE, "sample_data", "sample.json")


class ApiCase(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.start()

    def start(self):
        self.server, self.app = make_server(self.dir, "127.0.0.1", 0, SAMPLE, quiet=True)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def stop(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(5)

    def tearDown(self):
        self.stop()
        shutil.rmtree(self.dir, ignore_errors=True)

    def req(self, method, path, body=None, headers=None, raw=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        h = {"X-AORC-Request": "1"}
        if body is not None:
            raw = json.dumps(body).encode("utf-8")
            h["Content-Type"] = "application/json"
        h.update(headers or {})
        conn.request(method, path, body=raw, headers=h)
        res = conn.getresponse()
        data = res.read()
        ctype = res.getheader("Content-Type") or ""
        conn.close()
        if "application/json" in ctype:
            data = json.loads(data.decode("utf-8"))
        return res.status, data, res


class TestSecurity(ApiCase):
    def test_csrf_header_required_for_writes(self):
        st, data, _ = self.req("POST", "/api/artifacts", {"title": "x"}, headers={"X-AORC-Request": ""})
        self.assertEqual(st, 403)
        st, _, _ = self.req("GET", "/api/artifacts", headers={"X-AORC-Request": ""})
        self.assertEqual(st, 200)

    def test_host_header_checked(self):
        st, _, _ = self.req("GET", "/api/meta", headers={"Host": "attacker.example"})
        self.assertEqual(st, 403)

    def test_static_and_traversal(self):
        st, body, res = self.req("GET", "/")
        self.assertEqual(st, 200)
        self.assertIn("default-src 'self'", res.getheader("Content-Security-Policy"))
        self.assertEqual(res.getheader("X-Frame-Options"), "DENY")
        for p in ("/../aorc/db.py", "/%2e%2e/aorc/db.py", "/js/../../db.py"):
            st, _, _ = self.req("GET", p)
            self.assertEqual(st, 404, p)

    def test_errors(self):
        self.assertEqual(self.req("GET", "/api/nope")[0], 404)
        self.assertEqual(self.req("PATCH", "/api/artifacts")[0], 501)  # 未対応メソッド(標準ライブラリの応答)
        self.assertEqual(self.req("DELETE", "/api/artifacts")[0], 405)
        self.assertEqual(self.req("GET", "/api/artifacts/999")[0], 404)
        st, data, _ = self.req("POST", "/api/artifacts", raw=b"{broken", headers={"Content-Type": "application/json"})
        self.assertEqual(st, 400)
        self.assertIn("JSON", data["error"])
        st, data, _ = self.req("POST", "/api/artifacts", {"title": ""})
        self.assertEqual((st, data["details"]["field"]), (400, "title"))
        self.assertEqual(self.req("GET", "/api/findings?artifact_id=abc")[0], 400)

    def test_ai_run_unavailable_and_confidential_guard(self):
        st, a, _ = self.req("POST", "/api/artifacts", {"title": "機密", "confidentiality": "confidential",
                                                         "initial_version": {"content": "secret"}})
        st, data, _ = self.req("POST", f"/api/artifacts/{a['id']}/ai-run", {})
        self.assertEqual(st, 403)
        st, data, _ = self.req("POST", f"/api/artifacts/{a['id']}/ai-run", {"allow_confidential": True})
        self.assertIn(st, (400,))  # API未設定なら利用不可エラー(外部送信しない)


class TestWorkflowApi(ApiCase):
    def test_end_to_end_and_restart(self):
        st, meta, _ = self.req("GET", "/api/meta")
        crit = [c["id"] for c in meta["criteria"]][:3]
        st, a, _ = self.req("POST", "/api/artifacts", {"title": "API成果物", "criterion_ids": crit,
                                                         "initial_version": {"content": "TODO: 本文\n2行目", "ai_model": "m"}})
        self.assertEqual(st, 201)
        aid = a["id"]
        st, req, _ = self.req("POST", f"/api/artifacts/{aid}/requirements", {"text": "必須要求"})
        st, d, _ = self.req("GET", f"/api/artifacts/{aid}")
        v1 = d["versions"][0]["id"]
        # 自動ルールチェック → 候補
        st, rc, _ = self.req("POST", f"/api/artifacts/{aid}/rule-check", {})
        self.assertEqual(rc["review_type"], "rule")
        self.assertTrue(all(f["status"] == "candidate" for f in rc["findings"]))
        # AI回答の手動取り込み(API不要の代替手段)
        text = json.dumps({"summary": "s", "scores": [{"criterion": meta["criteria"][0]["key"], "score": 5}],
                           "findings": [{"location": "行1", "problem": "AI指摘", "severity": "minor"}]})
        st, ai, _ = self.req("POST", f"/api/artifacts/{aid}/ai-import", {"mode": "self", "text": text})
        self.assertEqual((st, ai["review_type"], ai["reviewer"]), (201, "ai_self", "m"))
        # 独立レビュー
        st, r, _ = self.req("POST", f"/api/artifacts/{aid}/reviews", {"version_id": v1, "reviewer": "R"})
        st, f, _ = self.req("POST", f"/api/reviews/{r['id']}/findings",
                            {"location": "行1", "problem": "TODOが残る", "severity": "major", "evidence": "e", "suggestion": "s"})
        self.assertEqual((f["status"], f["priority"]), ("open", "P2"))
        st, _, _ = self.req("PUT", f"/api/reviews/{r['id']}", {"verdict": "fail"})
        st, _, _ = self.req("POST", f"/api/reviews/{r['id']}/complete")
        # 修正版と差分
        st, v2, _ = self.req("POST", f"/api/artifacts/{aid}/versions", {"content": "本文\n2行目", "fixed_finding_ids": [f["id"]]})
        st, diff, _ = self.req("GET", f"/api/diff?from={v1}&to={v2['id']}")
        self.assertEqual(diff["stats"]["changed"], 1)
        self.assertTrue(any(x["id"] == f["id"] for x in diff["findings"]))
        st, txt, _ = self.req("GET", f"/api/diff.txt?from={v1}&to={v2['id']}")
        self.assertIn(b"+", txt)
        # 再レビューで検証 → 完成判定
        st, r2, _ = self.req("POST", f"/api/artifacts/{aid}/reviews", {"version_id": v2["id"], "reviewer": "R"})
        self.assertEqual(len(r2["carry_over"]), 1)
        self.req("POST", f"/api/findings/{f['id']}/verify", {"result": "verified", "review_id": r2["id"]})
        self.req("PUT", f"/api/reviews/{r2['id']}", {"verdict": "pass",
                                                     "scores": [{"criterion_id": c, "score": 4} for c in crit],
                                                     "checks": [{"requirement_id": req["id"], "result": "met"}]})
        self.req("POST", f"/api/reviews/{r2['id']}/complete")
        st, gate, _ = self.req("GET", f"/api/artifacts/{aid}/gate")
        self.assertTrue(gate["can_approve"], gate)
        st, dec, _ = self.req("POST", f"/api/artifacts/{aid}/decisions", {"decision": "approved", "judged_by": "J"})
        self.assertEqual(st, 201)
        # 出力系
        st, csv_body, res = self.req("GET", f"/api/findings.csv?artifact_id={aid}")
        self.assertIn("attachment", res.getheader("Content-Disposition"))
        st, md, _ = self.req("GET", f"/api/artifacts/{aid}/report.md")
        self.assertIn("完成(合格)".encode(), md)
        # 再起動後も状態が保持される
        self.stop()
        self.start()
        st, d2, _ = self.req("GET", f"/api/artifacts/{aid}")
        self.assertEqual(d2["artifact"]["status"], "approved")
        self.assertEqual(len(d2["versions"]), 2)
        self.assertEqual([x["status"] for x in d2["findings"] if x["id"] == f["id"]], ["verified"])
        self.assertEqual(d2["decisions"][0]["decision"], "approved")


class TestDataApi(ApiCase):
    def test_sample_backup_restore_import(self):
        st, r, _ = self.req("POST", "/api/sample/load")
        self.assertEqual(r["imported"]["artifacts"], 4)
        self.assertEqual(self.req("POST", "/api/sample/load")[0], 409)
        st, real, _ = self.req("POST", "/api/artifacts", {"title": "実データ"})
        st, b, _ = self.req("POST", "/api/backups")
        # 削除は確認入力が一致しないと拒否
        self.assertEqual(self.req("DELETE", f"/api/artifacts/{real['id']}", {"confirm_title": "違う"})[0], 400)
        st, delr, _ = self.req("DELETE", f"/api/artifacts/{real['id']}", {"confirm_title": "実データ"})
        self.assertIn("before_delete", delr["safety_backup"])
        st, res, _ = self.req("POST", "/api/backups/restore", {"name": b["name"]})
        self.assertEqual(st, 201)
        st, lst, _ = self.req("GET", "/api/artifacts?sample=real")
        self.assertEqual([x["title"] for x in lst], ["実データ"])
        self.assertEqual(self.req("POST", "/api/backups/restore", {"name": "../../etc/passwd"})[0], 400)
        # エクスポート → 取り込み(追加)
        st, exp, _ = self.req("GET", "/api/export.json?samples=0")
        self.assertEqual(len(exp["artifacts"]), 1)
        st, imp, _ = self.req("POST", "/api/import", {"data": exp, "as": "real"})
        self.assertEqual(imp["imported"]["artifacts"], 1)
        st, lst, _ = self.req("GET", "/api/artifacts?sample=real")
        self.assertEqual(len(lst), 2)
        # サンプル削除で実データは残る
        st, ds, _ = self.req("DELETE", "/api/sample")
        self.assertEqual(ds["artifacts"], 4)
        st, lst, _ = self.req("GET", "/api/artifacts")
        self.assertEqual(len(lst), 2)
        # バックアップのダウンロードとアップロード
        st, raw, res = self.req("GET", f"/api/backups/download?name={b['name']}")
        self.assertTrue(raw.startswith(b"SQLite format 3"))
        st, up, _ = self.req("POST", "/api/backups/upload", raw=raw, headers={"Content-Type": "application/octet-stream"})
        self.assertEqual(st, 201)
        st, err, _ = self.req("POST", "/api/backups/upload", raw=b"garbage", headers={"Content-Type": "application/octet-stream"})
        self.assertEqual(st, 400)

    def test_analytics_endpoints(self):
        self.req("POST", "/api/sample/load")
        st, an, _ = self.req("GET", "/api/analytics?sample=sample")
        self.assertGreater(an["total"]["n"], 0)
        st, md, _ = self.req("GET", "/api/analytics.md")
        self.assertIn("改善提案".encode(), md)
        st, imp, _ = self.req("POST", "/api/improvements", {"title": "改善", "target": "prompt"})
        self.assertEqual(st, 201)
        st, _, _ = self.req("PUT", f"/api/improvements/{imp['id']}", {"status": "adopted"})
        self.assertEqual(st, 200)
        self.assertEqual(self.req("POST", "/api/improvements", {"title": "x", "target": "bad"})[0], 400)


if __name__ == "__main__":
    unittest.main()
