import unittest

from apls import analytics as A
from apls import backup as B
from apls import planner as P
from apls import services as S
from apls.validation import ValidationError

from .helpers import SAMPLE, DbTestCase

REQUIRED_KEYS = ("goals", "materials", "scope", "blocks", "questions", "deliverables")


class TemplateTest(unittest.TestCase):
    def test_totals(self):
        for mode, total in (("full", 180), ("short", 60), ("min", 15)):
            for near in (False, True):
                blocks = P.template_blocks(mode, near)
                self.assertEqual(sum(b["minutes"] for b in blocks), total, (mode, near))
                self.assertTrue(all(b["minutes"] > 0 for b in blocks))


class PlannerEmptyTest(DbTestCase):
    def test_generate_without_data(self):
        plans = P.generate(self.db, {"mode": "short", "days": 2})
        self.assertEqual(len(plans), 2)
        for p in plans:
            for k in REQUIRED_KEYS:
                self.assertIn(k, p["content"])
            self.assertTrue(p["content"]["goals"])
            self.assertEqual(p["content"]["total_minutes"], 60)
        # 分野は日替わり
        self.assertNotEqual(plans[0]["content"]["focus"]["id"], plans[1]["content"]["focus"]["id"])

    def test_validation(self):
        for bad in ({"mode": "x"}, {"mode": "full", "days": 0}, {"mode": "full", "days": 32},
                    {"mode": "full", "start_date": "2026-13-01"}, {"mode": "full", "focus_id": "C99"}):
            with self.assertRaises(ValidationError):
                P.generate(self.db, bad)

    def test_update_plan(self):
        p = P.generate(self.db, {"mode": "min"})[0]
        p = P.update_plan(self.db, p["id"], {"done_blocks": [0, 2], "status": "done", "reflection": "ok"})
        self.assertEqual([b["done"] for b in p["content"]["blocks"]], [True, False, True])
        self.assertEqual(p["status"], "done")
        with self.assertRaises(ValidationError):
            P.update_plan(self.db, p["id"], {"done_blocks": [3]})
        with self.assertRaises(ValidationError):
            P.update_plan(self.db, p["id"], {"status": "finished"})

    def test_replace_existing(self):
        P.generate(self.db, {"mode": "min", "start_date": "2026-12-20"})
        P.generate(self.db, {"mode": "min", "start_date": "2026-12-20", "replace_existing": True})
        self.assertEqual(len(P.list_plans(self.db, "2026-12-20", "2026-12-20")), 1)

    def test_near_exam_shift(self):
        S.update_settings(self.db, {"exam_date": "2027-01-10"})
        p = P.generate(self.db, {"mode": "full"})[0]
        self.assertTrue(p["content"]["near_exam"])
        practice = next(b for b in p["content"]["blocks"] if b["key"] == "practiceA")
        self.assertEqual(practice["minutes"], 50)


class PlannerSampleTest(DbTestCase):
    def setUp(self):
        super().setUp()
        B.load_sample(self.db, SAMPLE)

    def test_full_plan_contents(self):
        p = P.generate(self.db, {"mode": "full"})[0]
        c = p["content"]
        self.assertEqual(c["total_minutes"], 180)
        self.assertTrue(c["materials"] and c["materials"][0]["pages"].startswith("p."))
        self.assertTrue(any(q["exam_part"] == "B" for q in c["questions"]))
        self.assertLessEqual(len(c["reviews"]), P.LIMITS["full"]["reviews"])
        md = P.to_markdown(p)
        for head in ("## 学習目標", "## 使用教材", "## 対象範囲", "## 時間配分", "## 確認問題", "## 成果物"):
            self.assertIn(head, md)

    def test_prereqs_come_first(self):
        p = P.generate(self.db, {"mode": "full", "focus_id": "C11"})[0]
        ids = [s["concept_id"] for s in p["content"]["scope"] if "concept_id" in s]
        for i, cid in enumerate(ids):
            for pre in S.get_concept(self.db, cid)["prereqs"]:
                if pre["id"] in ids:
                    self.assertLess(ids.index(pre["id"]), i)

    def test_no_duplicates_across_days(self):
        plans = P.generate(self.db, {"mode": "full", "days": 5})
        seen_c, seen_r, seen_q = set(), set(), set()
        for p in plans:
            c = p["content"]
            cs = {s["concept_id"] for s in c["scope"] if "concept_id" in s}
            rs = {r["review_id"] for r in c["reviews"]}
            qs = {q["question_id"] for q in c["questions"]}
            self.assertFalse(cs & seen_c)
            self.assertFalse(rs & seen_r)
            self.assertFalse(qs & seen_q)
            seen_c |= cs
            seen_r |= rs
            seen_q |= qs

    def test_sample_exclude_yields_no_sample_items(self):
        p = P.generate(self.db, {"mode": "full", "sample": "exclude"})[0]
        self.assertEqual(p["content"]["questions"], [])
        self.assertEqual(p["content"]["reviews"], [])


class AnalyticsTest(DbTestCase):
    def test_empty_overview(self):
        ov = A.overview(self.db)
        self.assertIsNone(ov["reproduction_rate"])
        self.assertEqual(ov["concepts_total"], 0)
        self.assertEqual(A.weakness(self.db), [])

    def test_weakness_with_data(self):
        B.load_sample(self.db, SAMPLE)
        rows = A.by_field(self.db)
        self.assertEqual(len(rows), 23)
        for r in rows:
            if r["weakness"] is not None:
                self.assertTrue(0 <= r["weakness"] <= 1)
        # 未学習の概念だけの分野は「未着手」
        c15 = next(r for r in rows if r["id"] == "C15")
        self.assertEqual(c15["status"], "未着手")
        weak = A.weakness(self.db)
        self.assertEqual(weak, sorted(weak, key=lambda r: -r["weakness"]))
        self.assertTrue(all(w["action"] for w in weak))
        self.assertEqual(len(A.weakness(self.db, sample="exclude")), 0)

    def test_period(self):
        B.load_sample(self.db, SAMPLE)
        res = A.by_period(self.db, "week")
        self.assertEqual(len(res["rows"]), 12)
        total = sum(r["attempts"] for r in res["rows"])
        self.assertEqual(total, self.db.scalar("SELECT COUNT(*) FROM attempts WHERE attempted_on >= ?", (res["from"],)))
        self.assertEqual(len(A.by_period(self.db, "day", "2026-12-01", "2026-12-17")["rows"]), 17)
        months = A.by_period(self.db, "month", "2026-01-01", "2026-12-31")["rows"]
        self.assertEqual(len(months), 12)
        with self.assertRaises(ValidationError):
            A.by_period(self.db, "year")
        with self.assertRaises(ValidationError):
            A.by_period(self.db, "day", "2026-12-17", "2026-12-01")

    def test_error_causes(self):
        B.load_sample(self.db, SAMPLE)
        e = A.error_causes(self.db)
        self.assertEqual(e["total"], sum(c["count"] for c in e["causes"]))
        self.assertEqual(e["total"], sum(e["groups"].values()))


if __name__ == "__main__":
    unittest.main()
