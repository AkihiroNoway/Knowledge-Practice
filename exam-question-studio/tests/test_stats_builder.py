import unittest

from helpers import AppTestCase
from eqs import builder, stats
from eqs.repository import ValidationError


class LevelTest(unittest.TestCase):
    def test_level_boundaries(self):
        th = [0.85, 0.70, 0.50, 0.30]
        self.assertEqual(stats.level_from_p(1.0, th), 1)
        self.assertEqual(stats.level_from_p(0.85, th), 1)
        self.assertEqual(stats.level_from_p(0.8499, th), 2)
        self.assertEqual(stats.level_from_p(0.50, th), 3)
        self.assertEqual(stats.level_from_p(0.30, th), 4)
        self.assertEqual(stats.level_from_p(0.2999, th), 5)
        self.assertEqual(stats.level_from_p(0.0, th), 5)

    def test_parse_thresholds_fallback(self):
        self.assertEqual(stats.parse_thresholds("bad"), [0.85, 0.70, 0.50, 0.30])
        self.assertEqual(stats.parse_thresholds("0.9,0.8,0.6,0.4"), [0.9, 0.8, 0.6, 0.4])

    def test_point_biserial(self):
        self.assertIsNone(stats.point_biserial([(1, 0.5), (0, 0.5)]))
        r = stats.point_biserial([(1, 0.9), (1, 0.8), (0, 0.2), (0, 0.1)])
        self.assertGreater(r, 0.9)
        self.assertIsNone(stats.point_biserial([(1, 0.9), (1, 0.8), (1, 0.2)]))  # 分散 0


class MeasuredTest(AppTestCase):
    def test_attempts_and_imports(self):
        q = self.make()
        m = self.repo.save_mock_exam("m1", "IP", 10, [q["id"]], {}, {})
        for i in range(9):
            self.repo.record_attempt(m["id"], {str(q["id"]): "イ" if i < 6 else "ア"})
        st = stats.compute_item_stats(self.app.db, self.repo.settings(), [q["id"]])[q["id"]]
        self.assertEqual((st["n"], st["correct"]), (9, 6))
        self.assertIsNone(st["measured_level"])  # 最小標本数 10 未満
        self.repo.record_attempt(m["id"], {str(q["id"]): None})  # 無回答は不正解
        st = stats.compute_item_stats(self.app.db, self.repo.settings(), [q["id"]])[q["id"]]
        self.assertEqual(st["n"], 10)
        self.assertEqual(st["p"], 0.6)
        self.assertEqual(st["measured_level"], 3)
        self.assertEqual(st["choice_counts"]["(無回答)"], 1)
        self.repo.import_results([{"public_id": q["public_id"], "n_total": 10, "n_correct": 10, "choice_counts": "イ:10"}])
        st = stats.compute_item_stats(self.app.db, self.repo.settings(), [q["id"]])[q["id"]]
        self.assertEqual((st["n"], st["correct"], st["n_import"]), (20, 16, 10))
        # 推定難易度は変化しない(区別して保持)
        self.assertEqual(self.repo.get_question(q["id"])["estimated_difficulty"], 2)

    def test_import_validation(self):
        q = self.make()
        bad = [
            {"public_id": "NOPE", "n_total": 1, "n_correct": 1},
            {"public_id": q["public_id"], "n_total": 5, "n_correct": 6},
            {"public_id": q["public_id"], "n_total": 0, "n_correct": 0},
            {"public_id": q["public_id"], "n_total": 5, "n_correct": 1, "choice_counts": "ア:9"},
            {"public_id": q["public_id"], "n_total": 5, "n_correct": 1, "choice_counts": "ア:x"},
        ]
        for row in bad:
            with self.assertRaises(ValidationError, msg=row):
                self.repo.import_results([row])
        # 1行でも不正なら全体を取り込まない
        with self.assertRaises(ValidationError):
            self.repo.import_results([{"public_id": q["public_id"], "n_total": 5, "n_correct": 1}, bad[0]])
        self.assertEqual(self.app.db.one("SELECT COUNT(*) FROM result_imports")[0], 0)

    def test_distractor_flags(self):
        ch = [{"label": "ア", "is_correct": True}, {"label": "イ", "is_correct": False}, {"label": "ウ", "is_correct": False}]
        flags = stats.distractor_flags(ch, {"ア": 3, "イ": 17, "ウ": 0}, 20, 10)
        self.assertEqual(len(flags), 2)
        self.assertEqual(stats.distractor_flags(ch, {}, 5, 10), [])


class BuilderTest(AppTestCase):
    def setUp(self):
        super().setUp()
        n = 0
        for code, diffs in (("9", [1, 2, 3]), ("10", [2, 3, 4]), ("11", [3, 4, 5]), ("23", [1, 2])):
            for d in diffs:
                n += 1
                q = self.make(code=code, estimated_difficulty=d, stem=f"問題{n}: 項目{code}の難易度{d}に関する独自の問題文はどれか。")
                self.repo.set_status(q["id"], "approved")
        self.draft = self.make(code="9", stem="作成中のままの問題はどれか。")

    def test_basic_and_deterministic(self):
        c = {"exam_code": "IP", "total": 6, "seed": 42}
        a = builder.build(self.repo, c)
        b = builder.build(self.repo, c)
        self.assertTrue(a["ok"])
        self.assertEqual(len(a["question_ids"]), 6)
        self.assertEqual(a["question_ids"], b["question_ids"])
        self.assertNotIn(self.draft["id"], a["question_ids"])
        self.assertEqual(len(set(a["question_ids"])), 6)
        # 自動配分は項目間で偏りが小さい
        groups = [g["selected"] for g in a["report"]["groups"] if g["selected"]]
        self.assertLessEqual(max(groups) - min(groups), 1)
        # 時間は IP の 120分/100問 で按分
        self.assertEqual(a["time_limit_min"], 7)

    def test_shortfall(self):
        r = builder.build(self.repo, {"exam_code": "IP", "total": 50})
        self.assertEqual(len(r["question_ids"]), 11)
        self.assertTrue(any("11 問しかない" in w for w in r["report"]["warnings"]))

    def test_difficulty_range_and_mix(self):
        r = builder.build(self.repo, {"exam_code": "IP", "total": 20, "difficulty_min": 3, "difficulty_max": 3})
        lv = {q["level"] for q in r["questions"]}
        self.assertEqual(lv, {3})
        r = builder.build(self.repo, {"exam_code": "IP", "allocation_mode": "field", "allocation": {"テクノロジ系": 4},
                                      "difficulty_mix": {"3": 1, "4": 1}, "seed": 1})
        self.assertEqual(sorted(q["level"] for q in r["questions"]), [3, 3, 4, 4])

    def test_syllabus_allocation(self):
        r = builder.build(self.repo, {"exam_code": "IP", "allocation_mode": "syllabus",
                                      "allocation": {str(self.syl("IP", "23")): 2, str(self.syl("IP", "9")): 5}})
        self.assertEqual(len(r["question_ids"]), 5)
        self.assertTrue(any("要求 5 問" in w for w in r["report"]["warnings"]))

    def test_exclusions(self):
        first = builder.build(self.repo, {"exam_code": "IP", "total": 4, "seed": 3})
        m = self.repo.save_mock_exam("m", "IP", 10, first["question_ids"], {}, {})
        r = builder.build(self.repo, {"exam_code": "IP", "total": 20, "exclude_mock_ids": [m["id"]]})
        self.assertFalse(set(r["question_ids"]) & set(first["question_ids"]))
        r = builder.build(self.repo, {"exam_code": "IP", "total": 20, "exclude_used_days": 7})
        self.assertEqual(len(r["question_ids"]), 7)
        r = builder.build(self.repo, {"exam_code": "IP", "total": 20, "sample_mode": "only"})
        self.assertEqual(r["question_ids"], [])

    def test_invalid_conditions(self):
        for c in ({"exam_code": "XX", "total": 5}, {"exam_code": "IP", "total": 0}, {"exam_code": "IP", "total": 301},
                  {"exam_code": "IP", "total": 5, "difficulty_min": 4, "difficulty_max": 2},
                  {"exam_code": "IP", "total": 5, "time_limit_min": 601},
                  {"exam_code": "IP", "allocation_mode": "field", "allocation": {}}):
            self.assertFalse(builder.build(self.repo, c)["ok"], c)

    def test_save_mock_snapshot_revision(self):
        r = builder.build(self.repo, {"exam_code": "IP", "total": 3, "seed": 5})
        m = self.repo.save_mock_exam("t", "IP", r["time_limit_min"], r["question_ids"], r["conditions"], r["report"])
        qid = m["items"][0]["question_id"]
        self.repo.update_question(qid, {"explanation": "正解はイ。更新した。"})
        m2 = self.repo.get_mock_exam(m["id"])
        self.assertEqual(m2["items"][0]["revision"], 1)
        self.assertEqual(m2["questions"][0]["revision"], 2)
        with self.assertRaises(ValidationError):
            self.repo.save_mock_exam("", "IP", 10, [qid], {}, {})
        with self.assertRaises(ValidationError):
            self.repo.save_mock_exam("x", "IP", 10, [], {}, {})


if __name__ == "__main__":
    unittest.main()
