"""品質検査とレポート生成。"""
import datetime as dt
import unittest

from helpers import TempDir, make_project, new_db
from workbench.checks import conflict_candidates, run_checks
from workbench.report import build_markdown


def codes(result):
    return {f["code"] for f in result["findings"]}


class ChecksTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TempDir()
        self.db = new_db(self.tmp.__enter__())
        self.pid = make_project(self.db)["id"]

    def tearDown(self):
        self.db.close()
        self.tmp.__exit__(None, None, None)

    def c(self, entity, **kw):
        return self.db.create(entity, kw, self.pid)

    def bundle(self):
        return self.db.project_bundle(self.pid)

    def test_empty_project_requires_main_rq(self):
        self.assertIn("Q02", codes(run_checks(self.bundle())))
        self.c("questions", text="Q", level="主RQ")
        self.assertNotIn("Q02", codes(run_checks(self.bundle())))

    def test_unsupported_and_unverified_claim(self):
        claim = self.c("claims", text="事実の主張", kind="事実")
        r = run_checks(self.bundle())
        self.assertTrue({"C01", "C02"} <= codes(r))
        src = self.c("sources", title="S", url="https://example.com/x", publisher="P", published_date="2025",
                     reliability="A", accessed_date="2026-01-01")
        ev = self.c("evidence", content="E", kind="事実", source_id=src["id"], verified=1)
        self.c("links", evidence_id=ev["id"], target_type="claim", target_id=claim["id"])
        self.db.update("claims", claim["id"], {"status": "確認済"})
        r = run_checks(self.bundle())
        self.assertFalse({"C01", "C02", "C04", "E02", "E03"} & codes(r))

    def test_low_reliability_and_ai_origin(self):
        claim = self.c("claims", text="AI由来", kind="事実", origin="AI出力")
        src = self.c("sources", title="ブログ", reliability="D")
        ev = self.c("evidence", content="E", kind="事実", source_id=src["id"])
        self.c("links", evidence_id=ev["id"], target_type="claim", target_id=claim["id"])
        self.assertTrue({"C04", "C05"} <= codes(run_checks(self.bundle())))

    def test_refuted_but_confirmed(self):
        claim = self.c("claims", text="C", kind="解釈", status="確認済")
        ev = self.c("evidence", content="反対の結果", kind="事実")
        self.c("links", evidence_id=ev["id"], target_type="claim", target_id=claim["id"], relation="反証")
        self.assertIn("C03", codes(run_checks(self.bundle())))

    def test_quote_without_locator(self):
        self.c("evidence", content="原文", kind="引用")
        self.assertIn("E01", codes(run_checks(self.bundle())))

    def test_source_rules(self):
        self.c("sources", title="壊れ", url="https://example.com/a", link_status="リンク切れ")
        self.c("sources", title="重複", url="https://example.com/a/")
        self.c("sources", title="古い", published_date="2001", publisher="P", reliability="B", doi="10.1/x")
        r = codes(run_checks(self.bundle(), today=dt.date(2026, 12, 17)))
        self.assertTrue({"S02", "S03", "S04", "S05", "S07", "S08", "S09", "S10", "S11"} <= r)

    def test_source_without_location(self):
        self.c("sources", title="所在なし", source_type="報告書")
        self.c("sources", title="本", source_type="書籍")
        found = [f for f in run_checks(self.bundle())["findings"] if f["code"] == "S01"]
        self.assertEqual([f["title"] for f in found], ["所在なし"])

    def test_hypothesis_rules(self):
        h = self.c("hypotheses", statement="H", status="支持", due_date="2020-01-01")
        r = codes(run_checks(self.bundle()))
        self.assertTrue({"H01", "H02", "H03", "H04"} <= r)
        self.assertNotIn("H05", r)  # 判定済なので期限超過は対象外
        self.c("hypotheses", statement="H2", status="未検証", due_date="2020-01-01")
        self.assertIn("H05", codes(run_checks(self.bundle(), today=dt.date(2026, 1, 1))))
        self.c("hypotheses", statement="対立", role="対立仮説", parent_id=h["id"])
        main_h04 = [f for f in run_checks(self.bundle())["findings"] if f["code"] == "H04" and f["id"] == h["id"]]
        self.assertEqual(main_h04, [])

    def test_report_section_rules(self):
        claim = self.c("claims", text="C", kind="解釈")
        self.c("report_sections", title="空")
        self.c("report_sections", title="参照", claim_ids=f"{claim['id']}, 999")
        r = codes(run_checks(self.bundle()))
        self.assertTrue({"R01", "R02", "R03"} <= r)

    def test_ai_unregistered_url(self):
        comp = self.c("ai_comparisons", title="T", prompt="P")
        self.c("sources", title="S", url="https://example.com/known")
        self.c("ai_responses", comparison_id=comp["id"], provider="Claude",
               response="既知 https://example.com/known/ と未知 https://example.org/unknown。")
        f = [x for x in run_checks(self.bundle())["findings"] if x["code"] == "A01"]
        self.assertEqual(len(f), 1)
        self.assertIn("example.org/unknown", f[0]["detail"])
        self.assertNotIn("example.com/known", f[0]["detail"])

    def test_open_challenges_and_conflicts(self):
        self.c("challenges", content="反例", status="未対応")
        self.c("conflicts", topic="数値の違い", status="未解決")
        self.assertTrue({"X01", "X02"} <= codes(run_checks(self.bundle())))

    def test_conflict_candidates(self):
        claim = self.c("claims", text="C", kind="解釈")
        s1 = self.c("sources", title="A")
        s2 = self.c("sources", title="B")
        e1 = self.c("evidence", content="賛成", kind="事実", source_id=s1["id"])
        e2 = self.c("evidence", content="反対", kind="事実", source_id=s2["id"])
        self.c("links", evidence_id=e1["id"], target_type="claim", target_id=claim["id"])
        self.c("links", evidence_id=e2["id"], target_type="claim", target_id=claim["id"], relation="反証")
        cands = conflict_candidates(self.bundle())
        self.assertEqual(len(cands), 1)
        self.assertFalse(cands[0]["already_registered"])
        self.c("conflicts", topic="T", source_a_id=s2["id"], source_b_id=s1["id"])
        self.assertTrue(conflict_candidates(self.bundle())[0]["already_registered"])

    def test_checks_do_not_modify_data(self):
        self.c("claims", text="C", kind="事実")
        before = self.bundle()
        run_checks(before)
        self.assertEqual(before, self.bundle())


class ReportTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TempDir()
        self.db = new_db(self.tmp.__enter__())
        self.pid = make_project(self.db, title="報告", purpose="目的です", is_sample=1)["id"]

    def tearDown(self):
        self.db.close()
        self.tmp.__exit__(None, None, None)

    def c(self, entity, **kw):
        return self.db.create(entity, kw, self.pid)

    def test_markdown_structure(self):
        s1 = self.c("sources", title="文献A", authors="著者", published_date="2020", publisher="出版社", url="https://example.com/a")
        s2 = self.c("sources", title="文献B")
        c1 = self.c("claims", text="主張1", kind="事実", status="確認済")
        c2 = self.c("claims", text="主張2|縦棒", kind="提案")
        e1 = self.c("evidence", content="E1", kind="事実", source_id=s2["id"])
        e2 = self.c("evidence", content="E2", kind="事実", source_id=s1["id"])
        self.c("links", evidence_id=e1["id"], target_type="claim", target_id=c1["id"])
        self.c("links", evidence_id=e2["id"], target_type="claim", target_id=c1["id"])
        self.c("report_sections", title="本論", position=20, claim_ids=f"{c1['id']},{c2['id']}")
        self.c("report_sections", title="序論", position=10, body="序論の本文")
        self.c("hypotheses", statement="仮説|パイプ\n改行")
        md = build_markdown(self.db.project_bundle(self.pid))
        self.assertTrue(md.startswith("# 報告\n"))
        self.assertIn("サンプルデータから生成", md)
        self.assertLess(md.index("## 序論"), md.index("## 本論"))
        self.assertIn("- [事実] 主張1[1][2]", md)  # 出現順に番号付け
        self.assertIn("- [提案] 主張2|縦棒 (根拠未登録) (確認状態: 未確認)", md)
        self.assertIn("仮説\\|パイプ<br>改行", md)  # 表セル内のエスケープ
        refs = md[md.index("## 参考文献"):]
        self.assertIn("1. (発行日不明) 文献B.", refs)
        self.assertIn("2. 著者 (2020) 文献A. 出版社. <https://example.com/a>", refs)
        self.assertIn("## 未確認事項・残存リスク", md)

    def test_options_and_empty_section(self):
        self.c("report_sections", title="空の節")
        self.c("hypotheses", statement="H")
        md = build_markdown(self.db.project_bundle(self.pid), {
            "show_kind_labels": False, "include_hypotheses": False, "include_open_issues": False})
        self.assertIn("(この節は未執筆です)", md)
        self.assertNotIn("## 仮説と検証結果", md)
        self.assertNotIn("記述区分:", md)
        self.assertNotIn("## 未確認事項", md)

    def test_retracted_claims_are_excluded(self):
        c = self.c("claims", text="撤回した主張", kind="解釈", status="撤回")
        self.c("report_sections", title="節", claim_ids=str(c["id"]))
        self.assertNotIn("撤回した主張", build_markdown(self.db.project_bundle(self.pid)))


if __name__ == "__main__":
    unittest.main()
