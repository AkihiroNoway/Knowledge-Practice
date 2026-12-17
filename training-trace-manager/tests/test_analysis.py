"""対応表・検出ルール・影響分析のテスト。"""
import unittest

from tests.helpers import TempAppCase
from ttm import analysis as A


class ChainCase(TempAppCase):
    """CR→TR→OBJ→CUR→MAT→EX→EV の基本チェーンを持つプロジェクト。"""

    def setUp(self):
        super().setUp()
        self.p = self.project(total_minutes=120)
        pid = self.p["id"]
        self.cr = self.item(pid, "CR")
        self.tr = self.item(pid, "TR")
        self.obj = self.item(pid, "OBJ")
        self.cur = self.item(pid, "CUR", minutes=120)
        self.mat = self.item(pid, "MAT")
        self.ex = self.item(pid, "EX", minutes=60)
        self.ev = self.item(pid, "EV")
        L = lambda a, b: self.s.create_link(pid, a["id"], b["id"])  # noqa: E731
        L(self.cr, self.tr); L(self.tr, self.obj); L(self.obj, self.cur); L(self.cur, self.mat)
        L(self.mat, self.ex); L(self.cur, self.ex); L(self.obj, self.ex); L(self.ex, self.ev)

    def run_analysis(self):
        p = self.s.get_project(self.p["id"])
        return A.analyze(self.s.list_items(p["id"]), self.s.list_links(p["id"]), p)

    def graph(self):
        return A.Graph(self.s.list_items(self.p["id"]), self.s.list_links(self.p["id"]))

    def codes(self, rule):
        return [i["items"][0]["uid"] if i["items"] else None for i in self.run_analysis()["issues"] if i["rule"] == rule]


class MatrixTests(ChainCase):
    def test_req_mat_indirect(self):
        m = A.preset_matrix(self.graph(), "req_mat")
        cell = m["cells"][str(self.cr["id"])][str(self.mat["id"])]
        self.assertEqual(cell["mark"], "indirect")
        self.assertEqual(cell["path"], ["TST-CR-001", "TST-TR-001", "TST-OBJ-001", "TST-CUR-001", "TST-MAT-001"])
        self.assertEqual(m["uncovered_rows"], 0)

    def test_direct_mark(self):
        m = A.preset_matrix(self.graph(), "mat_ex")
        self.assertEqual(m["cells"][str(self.mat["id"])][str(self.ex["id"])]["mark"], "direct")
        m = A.preset_matrix(self.graph(), "ex_ev")
        self.assertEqual(m["cells"][str(self.ex["id"])][str(self.ev["id"])]["mark"], "direct")

    def test_no_false_trace_through_sibling(self):
        """兄弟の研修要求を経由した見かけ上の対応を出さない。"""
        pid = self.p["id"]
        cr2 = self.item(pid, "CR", title="別要求")
        tr2 = self.item(pid, "TR", title="別研修要求")
        self.s.create_link(pid, cr2["id"], tr2["id"])
        self.s.create_link(pid, tr2["id"], self.obj["id"])  # OBJ を共有
        mat2 = self.item(pid, "MAT", title="CR2専用ではない教材")
        m = A.preset_matrix(self.graph(), "req_mat")
        # cr2 → tr2 → obj → cur → mat は正当な下流経路
        self.assertIn(str(self.mat["id"]), m["cells"][str(cr2["id"])])
        self.assertNotIn(str(mat2["id"]), m["cells"][str(cr2["id"])])
        # TR は上流の CR を経由して別 TR の下流へ回り込まない
        g = self.graph()
        found = g.trace(self.tr["id"], "down", {"TR", "OBJ", "CUR"}, {"CR"})
        self.assertEqual(found, {})

    def test_custom_matrix(self):
        m = A.matrix(self.graph(), ["OBJ"], ["EV"], ["EX"])
        self.assertEqual(m["cells"][str(self.obj["id"])][str(self.ev["id"])]["mark"], "indirect")

    def test_empty_project(self):
        p2 = self.project("EM")
        g = A.Graph(self.s.list_items(p2["id"]), [])
        m = A.preset_matrix(g, "req_mat")
        self.assertEqual((m["rows"], m["cols"], m["uncovered_rows"]), ([], [], 0))


class RuleTests(ChainCase):
    def test_clean_chain_has_no_trace_issues(self):
        r = self.run_analysis()
        for rule in ("OBJ_NO_MAT", "OBJ_NO_EV", "MAT_NO_REQ", "TIME", "TR_NO_CR", "ORPHAN"):
            self.assertEqual(r["counts"][rule], 0, rule)

    def test_obj_without_material_and_evaluation(self):
        o2 = self.item(self.p["id"], "OBJ", title="孤立目標")
        self.s.create_link(self.p["id"], self.tr["id"], o2["id"])
        self.assertIn(o2["uid"], self.codes("OBJ_NO_MAT"))
        self.assertIn(o2["uid"], self.codes("OBJ_NO_EV"))

    def test_evaluation_via_exercise(self):
        o2 = self.item(self.p["id"], "OBJ")
        ex2 = self.item(self.p["id"], "EX", minutes=0)
        self.s.create_link(self.p["id"], o2["id"], ex2["id"])
        self.s.create_link(self.p["id"], ex2["id"], self.ev["id"])
        self.assertNotIn(o2["uid"], self.codes("OBJ_NO_EV"))

    def test_material_without_requirement(self):
        m2 = self.item(self.p["id"], "MAT", title="出所不明")
        lp = self.item(self.p["id"], "LP")
        self.s.create_link(self.p["id"], lp["id"], m2["id"])  # 受講者像のみでは要求まで辿れない
        self.assertIn(m2["uid"], self.codes("MAT_NO_REQ"))
        self.assertNotIn(self.mat["uid"], self.codes("MAT_NO_REQ"))

    def test_time_rules(self):
        # 境界: 演習合計 == カリキュラム時間 は OK
        ex2 = self.item(self.p["id"], "EX", minutes=60)
        self.s.create_link(self.p["id"], self.cur["id"], ex2["id"])
        self.assertEqual(self.run_analysis()["counts"]["TIME"], 0)
        # 1分超過で検出
        self.s.update_item(ex2["id"], {"minutes": 61})
        msgs = [i["message"] for i in self.run_analysis()["issues"] if i["rule"] == "TIME"]
        self.assertTrue(any("超えています" in m for m in msgs), msgs)
        # 研修時間との不一致
        self.s.update_project(self.p["id"], {"total_minutes": 100})
        msgs = [i["message"] for i in self.run_analysis()["issues"] if i["rule"] == "TIME"]
        self.assertTrue(any("一致しません" in m and "+20分" in m for m in msgs), msgs)
        self.assertTrue(any("演習時間の合計 121分" in m for m in msgs), msgs)

    def test_time_unset_and_unassigned(self):
        self.item(self.p["id"], "EX", title="未割当")
        self.s.update_project(self.p["id"], {"total_minutes": None})
        msgs = [i["message"] for i in self.run_analysis()["issues"] if i["rule"] == "TIME"]
        self.assertTrue(any("演習時間が未設定" in m for m in msgs))
        self.assertTrue(any("割り当てられていない" in m for m in msgs))
        self.assertTrue(any("研修全体の時間" in m for m in msgs))

    def test_unapproved_and_unresolved(self):
        r = self.run_analysis()
        self.assertEqual(r["counts"]["UNAPPROVED"], 7)  # 全項目が下書き
        fb = self.item(self.p["id"], "FB", status="承認済", progress="対応中")
        self.item(self.p["id"], "CHG", status="廃止")
        r = self.run_analysis()
        self.assertEqual(r["counts"]["UNRESOLVED"], 1)
        self.assertEqual(r["counts"]["UNAPPROVED"], 7)
        self.s.update_item(fb["id"], {"progress": "対応済"})
        self.assertEqual(self.run_analysis()["counts"]["UNRESOLVED"], 0)


class ImpactTests(ChainCase):
    def test_change_request_impact(self):
        chg = self.item(self.p["id"], "CHG", title="目標変更")
        self.s.create_link(self.p["id"], chg["id"], self.obj["id"])
        self.s.approval(self.cur["id"], "approve", "承認者")
        im = A.impact(self.graph(), chg["id"])
        uids = [a["uid"] for a in im["affected"]]
        self.assertEqual(uids[0], self.obj["uid"])
        self.assertEqual(set(uids), {self.obj["uid"], self.cur["uid"], self.mat["uid"], self.ex["uid"], self.ev["uid"]})
        self.assertNotIn(self.tr["uid"], uids)  # 上流は影響範囲に含めない
        self.assertEqual(im["summary"]["approved_affected"], 1)
        self.assertEqual(im["summary"]["minutes_affected"], 120)
        self.assertEqual([u["uid"] for u in im["upstream"]], [self.tr["uid"], self.cr["uid"]])
        r = self.run_analysis()
        self.assertEqual(r["counts"]["CHG_IMPACT"], 1)

    def test_change_without_targets(self):
        chg = self.item(self.p["id"], "CHG")
        im = A.impact(self.graph(), chg["id"])
        self.assertEqual(im["affected"], [])
        msg = [i["message"] for i in self.run_analysis()["issues"] if i["rule"] == "CHG_IMPACT"][0]
        self.assertIn("影響先が関連付けられていません", msg)

    def test_item_impact_downstream_only(self):
        im = A.impact(self.graph(), self.mat["id"])
        self.assertEqual({a["uid"] for a in im["affected"]}, {self.ex["uid"], self.ev["uid"]})

    def test_cycle_safe(self):
        """同種関連で循環しても停止する。"""
        pid = self.p["id"]
        a, b = self.item(pid, "MAT"), self.item(pid, "MAT")
        self.s.create_link(pid, self.mat["id"], a["id"])
        self.s.create_link(pid, a["id"], b["id"])
        self.s.create_link(pid, b["id"], self.mat["id"])
        im = A.impact(self.graph(), self.mat["id"])
        self.assertTrue(len(im["affected"]) >= 2)


class SampleDataTests(TempAppCase):
    with_samples = True

    def analysis_of(self, p):
        return A.analyze(self.s.list_items(p["id"]), self.s.list_links(p["id"]), p)

    def test_samples_registered_and_flagged(self):
        codes = {p["code"]: p for p in self.s.list_projects()}
        self.assertEqual(set(codes), {"PY", "PMO"})
        self.assertTrue(all(p["is_sample"] for p in codes.values()))
        for p in codes.values():
            types = {i["type"] for i in self.s.list_items(p["id"])}
            self.assertEqual(len(types), 11, p["code"])  # 11 種別すべてを含む

    def test_sample_detects_each_required_rule(self):
        py = self.analysis_of(self.py())["counts"]
        pmo = self.analysis_of(self.pmo())["counts"]
        for rule in ("OBJ_NO_MAT", "OBJ_NO_EV", "MAT_NO_REQ", "TIME", "CHG_IMPACT", "UNAPPROVED", "UNRESOLVED"):
            self.assertGreater(py[rule] + pmo[rule], 0, rule)


if __name__ == "__main__":
    unittest.main()
