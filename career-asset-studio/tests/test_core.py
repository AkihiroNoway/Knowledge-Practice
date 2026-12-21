"""Career Asset Studio の自動テスト(python -m unittest discover -s tests)。"""

import copy
import io
import json
import sys
import tempfile
import threading
import unittest
import urllib.request
import zipfile
from http.server import ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from career_asset_studio import matching  # noqa: E402
from career_asset_studio.document import docx_available, render  # noqa: E402
from career_asset_studio.policy import View  # noqa: E402
from career_asset_studio.reports import REPORTS, career_years, generate  # noqa: E402
from career_asset_studio.server import make_handler  # noqa: E402
from career_asset_studio.store import Store, StoreError  # noqa: E402
from career_asset_studio.validate import validate  # noqa: E402

SAMPLE = json.loads((ROOT / "examples" / "sample_career.json").read_text(encoding="utf-8"))


def sample_store():
    return Store(copy.deepcopy(SAMPLE))


def text_of(store, kind, audience, **opts):
    doc, warnings = generate(store, kind, audience, opts)
    return render(doc, "md").decode("utf-8"), warnings


class TestPolicy(unittest.TestCase):
    """公開範囲の制御: 機密・非公開の除外、伏せ字、勤務先名の置換。"""

    def test_confidential_excluded_from_public_and_application(self):
        s = sample_store()
        for aud in ("public", "application"):
            v = View(s, aud)
            ids = {x["id"] for c in ("projects", "achievements", "deliverables") for x in v.items(c)}
            self.assertNotIn("prj-orion", ids)
            self.assertNotIn("ach-orion", ids)
            self.assertNotIn("dlv-plmguide", ids)  # 応募先限定だが機密
        v = View(s, "private")
        self.assertIsNotNone(v.get("prj-orion"))

    def test_visibility_levels(self):
        s = sample_store()
        pub = View(s, "public")
        app = View(s, "application")
        self.assertIsNone(pub.get("pos-plm"))          # application のみ
        self.assertIsNotNone(app.get("pos-plm"))
        self.assertIsNone(app.get("skl-aws"))          # private
        self.assertIsNotNone(pub.get("pos-edu"))

    def test_missing_visibility_is_private(self):
        s = sample_store()
        s.data["skills"][0].pop("visibility")
        self.assertIsNone(View(s, "application").get(s.data["skills"][0]["id"]))

    def test_private_only_fields_stripped(self):
        s = sample_store()
        app = View(s, "application")
        self.assertNotIn("credential_id", app.get("crt-fe"))
        self.assertNotIn("evaluator", app.get("evl-client"))
        self.assertNotIn("name", app.profile)
        self.assertNotIn("contact", app.profile)
        self.assertNotIn("quote", app.get("evl-boss"))  # 引用同意なし
        self.assertIn("quote", app.get("evl-client"))   # 引用同意あり

    def test_org_name_replaced(self):
        s = sample_store()
        self.assertEqual(View(s, "application").get("pos-auto")["organization"], "大手自動車メーカー")
        self.assertEqual(View(s, "private").get("pos-auto")["organization"], "ミライ自動車株式会社")

    def test_related_does_not_leak_excluded(self):
        s = sample_store()
        v = View(s, "application")
        rel = {x["id"] for x in v.related("skl-python")}
        self.assertNotIn("ach-orion", rel)
        self.assertIn("ach-survey", rel)

    def test_no_secret_in_any_public_or_application_output(self):
        s = sample_store()
        secrets = ["ミライ自動車", "Project-ORION", "FE-0000-SAMPLE", "架空花子", "架空次郎",
                   "sample@example.com", "設計変更業務 操作研修テキスト", "社内報告書(社外秘)",
                   "ヒアリング結果の整理が的確で"]
        for kind, spec in REPORTS.items():
            for aud in ("public", "application"):
                opts = {"job": "job-sample"}
                doc, warnings = generate(s, kind, aud, opts)
                for fmt in ("md", "html"):
                    out = render(doc, fmt).decode("utf-8")
                    for sec in secrets:
                        self.assertNotIn(sec, out, f"{kind}/{aud}/{fmt} に {sec}")
                self.assertFalse([w for w in warnings if "出力に" in w], (kind, aud, warnings))

    def test_redaction_and_leak_check(self):
        s = sample_store()
        # 公開項目の本文に伏せ字語を書いても、出力では置換される
        s.data["projects"][2]["overview"] = "ミライ自動車の元同僚向けにも実施した。"
        out, warnings = text_of(s, "resume", "application")
        self.assertNotIn("ミライ自動車", out)
        self.assertIn("[非開示]", out)
        # 機密項目の名称が他項目の本文に書かれていたら漏えいとして検出する
        s.data["projects"][2]["overview"] = "Python基礎研修。設計変更業務 操作研修テキストの経験を応用。"
        out, warnings = text_of(s, "resume", "application")
        self.assertTrue(any("機密項目" in w for w in warnings), warnings)
        # 非開示の勤務先名(伏せ字語に未登録)が本文に残れば検出する
        s.data["profile"]["redact_terms"] = []
        s.data["projects"][2]["overview"] = "ミライ自動車株式会社の出身者向け。"
        _, warnings = text_of(s, "resume", "application")
        self.assertTrue(any("勤務先名" in w for w in warnings), warnings)

    def test_private_output_keeps_everything(self):
        out, _ = text_of(sample_store(), "resume", "private")
        self.assertIn("ミライ自動車株式会社", out)
        self.assertIn("FE-0000-SAMPLE", out)
        self.assertIn("本人用", out)


class TestHonesty(unittest.TestCase):
    """誇張防止: 根拠の無い実績の除外、測定方法の明示、数値スコアを出さないこと。"""

    def test_unverified_excluded_by_default(self):
        s = sample_store()
        out, _ = text_of(s, "resume", "application")
        self.assertNotIn("後輩講師2名", out)  # 証明可能性D
        out, _ = text_of(s, "resume", "application", include_unverified=True)
        self.assertIn("後輩講師2名", out)

    def test_metric_always_with_measurement_or_flag(self):
        s = sample_store()
        out, _ = text_of(s, "resume", "private")
        self.assertIn("測定: 研修最終日の受講者アンケート", out)
        self.assertIn("測定方法未記入", out)  # ach-orion は測定方法なし

    def test_contribution_is_stated(self):
        out, _ = text_of(sample_store(), "resume", "application")
        self.assertIn("[単独で担当]", out)

    def test_no_market_value_or_score(self):
        s = sample_store()
        for kind in REPORTS:
            out, _ = text_of(s, kind, "private", job="job-sample")
            for bad in ("市場価値は", "推定年収", "適合率:", "スコア:", "偏差値"):
                self.assertNotIn(bad, out, kind)

    def test_exaggeration_detected(self):
        s = sample_store()
        s.data["achievements"][0]["statement"] = "業界初の圧倒的な研修を実現した"
        msgs = [f["message"] for f in validate(s) if f["item_id"] == "ach-survey"]
        self.assertTrue(any("業界初" in m and "圧倒的" in m for m in msgs), msgs)

    def test_level_without_evidence_warned(self):
        s = sample_store()
        s.data["skills"].append({"id": "skl-x", "name": "Rust", "level": "4", "visibility": "public"})
        f = [x for x in validate(s) if x["item_id"] == "skl-x"]
        self.assertTrue(any(x["severity"] == "warning" and "根拠" in x["message"] for x in f), f)

    def test_validation_rules(self):
        s = sample_store()
        s.data["positions"][0]["end"] = "2001-01"
        s.data["deliverables"][0]["rights"] = "employer"
        s.data["certifications"][0]["acquired"] = "2999-01"
        s.data["links"].append({"id": "lnk-bad", "a": "skl-python", "b": "ach-nothing"})
        msgs = {(f["item_id"], f["severity"]): f["message"] for f in validate(s)}
        self.assertIn(("pos-auto", "error"), msgs)
        self.assertIn(("dlv-pytext", "warning"), msgs)
        self.assertIn(("crt-fe", "warning"), msgs)
        self.assertIn(("lnk-bad", "error"), msgs)

    def test_sample_has_no_errors(self):
        self.assertEqual([f for f in validate(sample_store()) if f["severity"] == "error"], [])


class TestMatching(unittest.TestCase):
    def test_parse_requirement(self):
        r = matching.parse_requirement("歓迎: クラウドの知識 [AWS, Azure]")
        self.assertEqual(r["priority"], "want")
        self.assertEqual(r["keywords"], ["AWS", "Azure"])
        self.assertEqual(r["text"], "クラウドの知識")
        self.assertEqual(matching.parse_requirement("Python経験")["priority"], "must")

    def test_job_statuses(self):
        s = sample_store()
        res = {r["requirement"]["text"]: r for r in matching.match_job(View(s, "private"), s.get("job-sample"))}
        self.assertEqual(res["Python または Java の実務・指導経験"]["status"], matching.STATUS_OK)
        self.assertEqual(res["AWS などクラウドの知識"]["status"], matching.STATUS_PARTIAL)
        self.assertEqual(res["応用情報技術者"]["status"], matching.STATUS_PARTIAL)  # 受験予定
        self.assertIn("未取得", res["応用情報技術者"]["reasons"][0])

    def test_unknown_requirement_is_none(self):
        s = sample_store()
        r = matching.match_requirement(View(s, "private"), matching.parse_requirement("必須: 簿記2級"))
        self.assertEqual(r["status"], matching.STATUS_NONE)

    def test_job_required(self):
        with self.assertRaises(ValueError):
            generate(sample_store(), "job_match", "private", {})


class TestReports(unittest.TestCase):
    def test_all_reports_all_formats(self):
        s = sample_store()
        fmts = ["md", "html"] + (["docx"] if docx_available() else [])
        for kind in REPORTS:
            for aud in ("public", "application", "private"):
                doc, _ = generate(s, kind, aud, {"job": "job-sample"})
                for fmt in fmts:
                    b = render(doc, fmt)
                    self.assertTrue(len(b) > 200, (kind, aud, fmt))

    @unittest.skipUnless(docx_available(), "python-docx 未導入")
    def test_docx_font(self):
        doc, _ = generate(sample_store(), "resume", "application")
        z = zipfile.ZipFile(io.BytesIO(render(doc, "docx")))
        styles = z.read("word/styles.xml").decode("utf-8")
        self.assertIn('w:eastAsia="Meiryo UI"', styles)
        body = z.read("word/document.xml").decode("utf-8")
        self.assertIn("職務経歴書", body)
        self.assertNotIn("ミライ自動車", body)

    def test_html_escapes(self):
        s = sample_store()
        s.data["positions"][2]["summary"] = "<script>alert(1)</script>"
        doc, _ = generate(s, "resume", "application")
        html = render(doc, "html").decode("utf-8")
        self.assertNotIn("<script>alert", html)
        self.assertIn("&lt;script&gt;", html)

    def test_career_years_merges_overlap(self):
        ps = [{"start": "2000-01", "end": "2000-12"}, {"start": "2000-07", "end": "2001-06"}]
        self.assertEqual(career_years(ps), 1.5)

    def test_resume_order_and_sections(self):
        out, _ = text_of(sample_store(), "resume", "application")
        self.assertLess(out.index("2018年10月～現在"), out.index("2013年4月～2018年9月"))
        for sec in ("職務要約", "活かせる経験", "職務経歴", "資格", "主な制作物", "学歴"):
            self.assertIn(sec, out)

    def test_user_summary_preferred(self):
        s = sample_store()
        s.data["profile"]["summary"] = "本人が書いた要約です。"
        doc, warnings = generate(s, "resume", "application")
        self.assertIn("本人が書いた要約です。", render(doc, "md").decode())
        self.assertFalse(any("下書き" in w for w in warnings))


class TestStore(unittest.TestCase):
    def test_crud_links_and_backup(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "c.json"
            s = Store.load(p)
            a = s.create("skills", {"name": "SQL", "level": "2", "visibility": "public"})
            b = s.create("achievements", {"statement": "x", "provability": "B"})
            s.link(a["id"], b["id"])
            s.link(b["id"], a["id"])  # 重複は作らない
            self.assertEqual(len(s.data["links"]), 1)
            s.save()
            s.save()
            self.assertTrue((Path(d) / ".backup").exists())
            s2 = Store.load(p)
            self.assertEqual(s2.get(a["id"])["name"], "SQL")
            s2.delete("skills", a["id"])
            self.assertEqual(s2.data["links"], [])
            with self.assertRaises(StoreError):
                s2.link(b["id"], b["id"])

    def test_normalize_adds_ids(self):
        s = Store({"skills": [{"name": "x"}]})
        self.assertTrue(s.data["skills"][0]["id"].startswith("skl-"))
        self.assertEqual(s.data["positions"], [])


class TestServer(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        p = Path(cls.tmp.name) / "c.json"
        p.write_text(json.dumps(SAMPLE, ensure_ascii=False), encoding="utf-8")
        cls.store = Store.load(p)
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(cls.store))
        cls.base = f"http://127.0.0.1:{cls.httpd.server_address[1]}"
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.tmp.cleanup()

    def req(self, method, path, body=None, headers=None):
        data = json.dumps(body).encode() if body is not None else None
        r = urllib.request.Request(self.base + path, data=data, method=method,
                                   headers={"Content-Type": "application/json", **(headers or {})})
        try:
            with urllib.request.urlopen(r) as resp:
                return resp.status, resp.read(), resp.headers
        except urllib.error.HTTPError as e:
            return e.code, e.read(), e.headers

    def test_flow(self):
        st, body, _ = self.req("GET", "/")
        self.assertEqual(st, 200)
        self.assertIn(b"Career Asset Studio", body)
        st, body, _ = self.req("POST", "/api/items/skills", {"name": "Docker", "level": "2", "visibility": "public"})
        self.assertEqual(st, 201)
        sid = json.loads(body)["id"]
        st, body, _ = self.req("POST", "/api/links", {"a": sid, "b": "dlv-pytext"})
        self.assertEqual(st, 201)
        st, body, h = self.req("GET", "/api/report/resume?audience=application&format=html")
        self.assertEqual(st, 200)
        self.assertNotIn("ミライ自動車".encode(), body)
        st, body, _ = self.req("GET", "/api/report/resume?audience=application&format=docx&download=1")
        self.assertEqual(st, 200 if docx_available() else 400)
        st, body, _ = self.req("GET", "/api/validate")
        self.assertEqual(st, 200)
        saved = json.loads((Path(self.tmp.name) / "c.json").read_text(encoding="utf-8"))
        self.assertTrue(any(x["id"] == sid for x in saved["skills"]))
        st, _, _ = self.req("DELETE", f"/api/items/skills/{sid}")
        self.assertEqual(st, 200)

    def test_rejects_cross_origin_write(self):
        st, _, _ = self.req("POST", "/api/items/skills", {"name": "x"}, {"Origin": "http://evil.example"})
        self.assertEqual(st, 403)

    def test_rejects_foreign_host(self):
        st, _, _ = self.req("GET", "/api/data", headers={"Host": "evil.example"})
        self.assertEqual(st, 403)

    def test_path_traversal(self):
        st, _, _ = self.req("GET", "/../store.py")
        self.assertEqual(st, 404)


if __name__ == "__main__":
    unittest.main()
