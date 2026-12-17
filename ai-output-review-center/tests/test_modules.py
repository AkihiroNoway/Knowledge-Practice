"""差分・ルールチェック・AI回答解析・分析・エクスポート/インポート・バックアップのテスト。"""

import json
import os
import shutil
import sqlite3
import tempfile
import unittest

from aorc import ai_assist, analytics, backup, diffing, rules, transfer
from aorc.db import connect, init_db
from aorc.errors import NotFound, ValidationError
from aorc.services import Store

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SAMPLE = os.path.join(BASE, "sample_data", "sample.json")


class TestDiff(unittest.TestCase):
    def test_basic_stats(self):
        r = diffing.compute_diff("a\nb\nc", "a\nB\nc\nd")
        self.assertEqual(r["stats"]["added"], 1)
        self.assertEqual(r["stats"]["changed"], 1)
        self.assertEqual(r["stats"]["unchanged"], 2)
        rep = [x for x in r["rows"] if x["type"] == "replace"][0]
        self.assertEqual((rep["a_no"], rep["b_no"]), (2, 2))
        self.assertIn(["delete", "b"], rep["a_seg"])
        self.assertIn(["insert", "B"], rep["b_seg"])

    def test_identical_and_empty(self):
        self.assertEqual(diffing.compute_diff("x", "x")["stats"]["similarity"], 100.0)
        r = diffing.compute_diff("", "new")
        self.assertEqual(r["stats"]["changed"] + r["stats"]["added"], 1)

    def test_crlf_and_whitespace(self):
        self.assertEqual(diffing.compute_diff("a\r\nb", "a\nb")["stats"]["unchanged"], 2)
        r = diffing.compute_diff("a  b", "a b", ignore_whitespace=True)
        self.assertEqual(r["stats"]["unchanged"], 1)

    def test_unified(self):
        t = diffing.unified_text("a\n", "b\n", "v1", "v2")
        self.assertIn("--- v1", t)
        self.assertIn("+b", t)


class TestRules(unittest.TestCase):
    def keys(self, text, fmt="text"):
        return {r["rule"] for r in rules.run_rules(text, fmt)}

    def test_secret_masked_and_not_duplicated(self):
        res = rules.run_rules('API_KEY = "sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUV"', "code")
        sec = [r for r in res if r["rule"].startswith("secret:")]
        self.assertEqual(len(sec), 1)
        self.assertNotIn("ABCDEFGHIJKLMNOP", sec[0]["evidence"])
        self.assertEqual(sec[0]["severity"], "critical")

    def test_pii_and_safe_example_domain(self):
        self.assertIn("pii:email", self.keys("連絡先 taro@corp-sample.co.jp"))
        self.assertNotIn("pii:email", self.keys("連絡先 user@example.com"))
        self.assertIn("pii:phone", self.keys("電話 03-1234-5678"))

    def test_text_rules(self):
        self.assertIn("placeholder", self.keys("TODO: 書く"))
        self.assertIn("ai_chatter", self.keys("AIとして回答します"))
        self.assertIn("absolute", self.keys("これは絶対に正しい"))
        self.assertIn("style_mix", self.keys("これはペンです。あれは本です。それは机だ。これは椅子である。"))
        self.assertIn("long_sentence", self.keys("あ" * 121 + "。"))
        self.assertNotIn("long_sentence", self.keys("あ" * 120 + "。"))
        self.assertIn("no_source", self.keys("売上は10%増\n利益は2倍\n顧客は5万人"))
        self.assertNotIn("no_source", self.keys("売上は10%増\n利益は2倍\n顧客は5万人\n出典: 社内統計"))

    def test_code_rules_only_for_code(self):
        code = "eval(x)\nsubprocess.run(c, shell=True)\nrequests.get(u, verify=False)\ntry:\n  f()\nexcept:\n  pass"
        ks = self.keys(code, "code")
        for k in ("code:eval/exec の使用", "code:shell=True によるコマンド実行", "code:TLS検証の無効化", "code:例外の握りつぶし"):
            self.assertIn(k, ks)
        self.assertNotIn("code:eval/exec の使用", self.keys(code, "text"))

    def test_criteria_filter_and_clean_text(self):
        self.assertEqual(rules.run_rules("TODO", "text", ["security"]), [])
        self.assertEqual(rules.run_rules("問題のない短い文章です。", "text"), [])


class TestAiAssist(unittest.TestCase):
    criteria = [{"id": 1, "key": "logic", "name": "論理", "description": ""},
                {"id": 2, "key": "security", "name": "セキュリティ", "description": ""}]

    def test_parse_fenced_json_and_aliases(self):
        text = "以下です\n```json\n" + json.dumps({
            "summary": "総評", "scores": [{"criterion": "logic", "score": 4}, {"criterion": "unknown", "score": 3},
                                          {"criterion": "セキュリティ", "score": 9}],
            "findings": [{"criterion": "論理", "location": "行1", "problem": "飛躍", "severity": "重大"},
                         {"problem": ""}, "bad", {"problem": "x", "severity": "???"}]}, ensure_ascii=False) + "\n```"
        r = ai_assist.parse_response(text, self.criteria)
        self.assertEqual(r["summary"], "総評")
        self.assertEqual(r["scores"], [{"criterion_id": 1, "score": 4, "comment": ""}])
        self.assertEqual(len(r["findings"]), 2)
        self.assertEqual((r["findings"][0]["criterion_id"], r["findings"][0]["severity"]), (1, "major"))
        self.assertEqual(r["findings"][1]["severity"], "minor")
        self.assertEqual(r["findings"][1]["location"], "(未指定)")
        self.assertEqual(len(r["skipped"]), 2)

    def test_parse_errors(self):
        for bad in ("", "not json", "[1,2"):
            with self.assertRaises(ValidationError):
                ai_assist.parse_response(bad, self.criteria)
        with self.assertRaises(ValidationError):
            ai_assist.parse_response('{"findings": "x"}', self.criteria)

    def test_build_prompt_numbered(self):
        p = ai_assist.build_prompt({"title": "T", "artifact_type": "code", "purpose": "", "audience": ""},
                                   {"version_label": "v1", "content": "a\nb"}, [], self.criteria, "self")
        self.assertIn("   1| a", p)
        self.assertIn("自己評価", p)

    def test_status_without_credentials(self):
        old = {k: os.environ.pop(k, None) for k in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "AORC_AI_USE_PROFILE")}
        try:
            st = ai_assist.status()
            self.assertFalse(st["available"])
            self.assertTrue(st["note"])
        finally:
            for k, v in old.items():
                if v is not None:
                    os.environ[k] = v


class DbCase(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.db = os.path.join(self.dir, "aorc.db")
        init_db(self.db)
        self.conn = connect(self.db)

    def tearDown(self):
        self.conn.close()
        shutil.rmtree(self.dir, ignore_errors=True)

    def load_sample(self):
        with open(SAMPLE, encoding="utf-8") as f:
            return transfer.import_data(self.conn, json.load(f), force_sample=True)


class TestTransfer(DbCase):
    def test_sample_import_and_roundtrip(self):
        counts = self.load_sample()
        self.assertEqual(counts["artifacts"], 4)
        exported = transfer.export_data(self.conn)
        # 別DBへ取り込み、件数と状態が一致すること
        db2 = os.path.join(self.dir, "b.db")
        init_db(db2)
        c2 = connect(db2)
        try:
            transfer.import_data(c2, json.loads(transfer.to_json_bytes(exported)))
            e2 = transfer.export_data(c2)
        finally:
            c2.close()
        def summary(d):
            return [(a["title"], a["status"], a["is_sample"], len(a["versions"]), len(a["reviews"]),
                     sorted((f["finding_no"], f["status"], f["severity"], f["source"]) for f in a["findings"]))
                    for a in d["artifacts"]]
        self.assertEqual(summary(exported), summary(e2))

    def test_import_is_additive(self):
        self.load_sample()
        self.load_sample()
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM artifacts").fetchone()[0], 8)

    def test_import_rejects_wrong_format_and_rolls_back(self):
        with self.assertRaises(ValidationError):
            transfer.import_data(self.conn, {"format": "other"})
        with open(SAMPLE, encoding="utf-8") as f:
            data = json.load(f)
        data["artifacts"][1]["findings"][0]["review_id"] = 999999  # 参照破損
        with self.assertRaises(ValidationError):
            transfer.import_data(self.conn, data)
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM artifacts").fetchone()[0], 0)

    def test_redaction(self):
        self.load_sample()
        e = transfer.export_data(self.conn, redact_confidential=True)
        conf = [a for a in e["artifacts"] if a["confidentiality"] == "confidential"]
        self.assertTrue(conf)
        self.assertTrue(all(v["content"] == transfer.REDACTED for a in conf for v in a["versions"]))
        self.assertEqual(e["redacted_artifacts"], len(conf))

    def test_csv_escapes_formula(self):
        csv_text = transfer.findings_csv([{"artifact_title": "=HYPERLINK(1)", "finding_no": 1, "source": "independent",
                                           "severity": "major", "status": "open", "problem": "-x", "is_sample": 0}])
        self.assertTrue(csv_text.startswith("\ufeff"))
        self.assertIn("'=HYPERLINK(1)", csv_text)
        self.assertIn("'-x", csv_text)

    def test_delete_samples_keeps_real(self):
        self.load_sample()
        Store(self.conn).create_artifact({"title": "実データ"})
        r = transfer.delete_samples(self.conn)
        self.assertEqual(r["artifacts"], 4)
        self.assertEqual([x[0] for x in self.conn.execute("SELECT title FROM artifacts")], ["実データ"])

    def test_report_markdown(self):
        self.load_sample()
        s = Store(self.conn)
        md = transfer.artifact_report_md(s.artifact_detail(1), s.events(1))
        for heading in ("## 5. レビュー履歴", "## 6. 指摘一覧", "## 7. 完成判定条件"):
            self.assertIn(heading, md)


class TestAnalytics(DbCase):
    def test_sample_analysis(self):
        self.load_sample()
        r = analytics.analyze(self.conn, sample="all")
        self.assertGreater(r["total"]["n"], 0)
        self.assertTrue(r["recurring"])
        gap = {g["key"]: g["gap"] for g in r["self_eval_gap"]}
        self.assertGreater(gap["factual_accuracy"], 1)  # AI自己評価の過大評価を検出
        self.assertTrue(any("自己評価" in s["title"] for s in r["suggestions"]))
        self.assertEqual(r["process"]["approved_artifacts"], 1)
        md = analytics.to_markdown(r)
        self.assertIn("## 繰り返し発生している不備", md)

    def test_real_filter_excludes_samples(self):
        self.load_sample()
        r = analytics.analyze(self.conn, sample="real")
        self.assertEqual(r["total"]["n"], 0)
        self.assertEqual(r["suggestions"], [])

    def test_candidates_excluded(self):
        self.load_sample()
        total = analytics.analyze(self.conn)["total"]["n"]
        adopted = self.conn.execute("SELECT COUNT(*) FROM findings WHERE status NOT IN ('candidate','rejected')").fetchone()[0]
        self.assertEqual(total, adopted)


class TestBackup(DbCase):
    def test_backup_and_restore(self):
        s = Store(self.conn)
        s.create_artifact({"title": "復元前"})
        b = backup.create_backup(self.db, self.dir, "manual")
        s.create_artifact({"title": "後で追加"})
        self.conn.close()
        r = backup.restore_backup(self.db, self.dir, b["name"])
        self.assertTrue(r["safety_backup"].endswith("before_restore.db"))
        self.conn = connect(self.db)
        self.assertEqual([x[0] for x in self.conn.execute("SELECT title FROM artifacts")], ["復元前"])
        # 復元前の状態に戻せる
        self.conn.close()
        backup.restore_backup(self.db, self.dir, r["safety_backup"])
        self.conn = connect(self.db)
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM artifacts").fetchone()[0], 2)
        self.assertGreaterEqual(len(backup.list_backups(self.dir)), 3)

    def test_name_validation(self):
        for bad in ("../aorc.db", "x.db", "aorc-20260101-000000-a/../../x.db", None, 1):
            with self.assertRaises(ValidationError):
                backup.resolve(self.dir, bad)
        with self.assertRaises(NotFound):
            backup.resolve(self.dir, "aorc-20260101-000000-manual.db")

    def test_upload_validation(self):
        with self.assertRaises(ValidationError):
            backup.save_uploaded_backup(self.dir, b"")
        with self.assertRaises(ValidationError):
            backup.save_uploaded_backup(self.dir, b"not a database at all")
        other = os.path.join(self.dir, "other.db")
        c = sqlite3.connect(other)
        c.execute("CREATE TABLE x(a)")
        c.commit()
        c.close()
        with open(other, "rb") as f:
            with self.assertRaises(ValidationError):  # 本アプリのDBではない
                backup.save_uploaded_backup(self.dir, f.read())
        self.assertFalse([n for n in os.listdir(os.path.join(self.dir, "backups")) if n.endswith(".tmp")])
        b = backup.create_backup(self.db, self.dir)
        with open(os.path.join(self.dir, "backups", b["name"]), "rb") as f:
            up = backup.save_uploaded_backup(self.dir, f.read())
        self.assertIn("uploaded", up["name"])


if __name__ == "__main__":
    unittest.main()


class TestAiApiCall(unittest.TestCase):
    """外部APIは呼ばず、SDKを模したスタブで呼び出し方法と応答処理を検証する。"""

    def setUp(self):
        import sys
        import types
        self.sys = sys
        self.calls = []
        test = self

        class Err(Exception):
            def __init__(self, *a, **k):
                self.message = "x"
                self.status_code = 500

        class Block:
            def __init__(self, t):
                self.type, self.text = "text", t

        class Resp:
            def __init__(self, stop, text):
                self.stop_reason, self.content, self.model = stop, [Block(text)], "stub-model"

        class Stream:
            def __init__(self, resp):
                self.resp = resp

            def __enter__(self):
                return self

            def __exit__(self, *a):
                return False

            def get_final_message(self):
                return self.resp

        class Messages:
            def stream(self, **kw):
                test.calls.append(kw)
                return Stream(test.next_response)

        class Client:
            def __init__(self, **kw):
                self.beta = types.SimpleNamespace(messages=Messages())

        mod = types.ModuleType("anthropic")
        mod.Anthropic = Client
        for name in ("AuthenticationError", "PermissionDeniedError", "NotFoundError", "RateLimitError",
                     "BadRequestError", "APIStatusError", "APIConnectionError"):
            setattr(mod, name, type(name, (Err,), {}))
        self.Resp = Resp
        self.saved = sys.modules.get("anthropic")
        sys.modules["anthropic"] = mod
        self.env = {k: os.environ.get(k) for k in ("ANTHROPIC_API_KEY", "AORC_AI_DISABLED")}
        os.environ["ANTHROPIC_API_KEY"] = "test-dummy"
        os.environ.pop("AORC_AI_DISABLED", None)

    def tearDown(self):
        if self.saved is None:
            self.sys.modules.pop("anthropic", None)
        else:
            self.sys.modules["anthropic"] = self.saved
        for k, v in self.env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    def test_success_and_parameters(self):
        self.next_response = self.Resp("end_turn", '{"findings": []}')
        text, model = ai_assist.call_api("prompt", None)
        self.assertEqual((text, model), ('{"findings": []}', "stub-model"))
        kw = self.calls[0]
        self.assertEqual(kw["model"], ai_assist.DEFAULT_MODEL)
        self.assertEqual(kw["fallbacks"], "default")
        self.assertIn("server-side-fallback-2026-07-01", kw["betas"])
        self.assertEqual(kw["messages"][0]["content"], "prompt")

    def test_refusal_and_truncation(self):
        from aorc.errors import AppError
        self.next_response = self.Resp("refusal", "")
        with self.assertRaises(AppError):
            ai_assist.call_api("p")
        self.next_response = self.Resp("max_tokens", "{")
        with self.assertRaises(AppError):
            ai_assist.call_api("p")
