import unittest
from datetime import datetime, timezone

from ars import srs
from ars.evaluation import auto_evaluate, check_numeric, point_coverage


class EvaluationTest(unittest.TestCase):
    def test_point_coverage(self):
        self.assertEqual(point_coverage("ネットワーク部とホスト部", "ネットワーク部とホスト部の境界"), 1.0)
        self.assertLess(point_coverage("ネットワーク部とホスト部", "まったく関係ない文"), 0.3)
        self.assertEqual(point_coverage("", "x"), 0.0)

    def test_auto_evaluate_coverage(self):
        q = {"qtype": "definition", "key_points": ["加速度は力に比例", "質量に反比例"]}
        r = auto_evaluate(q, "加速度は力に比例し、質量に反比例する")
        self.assertEqual(r["coverage"], 1.0)
        r = auto_evaluate({"qtype": "definition", "key_points": []}, "x")
        self.assertIsNone(r["coverage"])

    def test_numeric(self):
        self.assertTrue(check_numeric("計算すると 答え: 62", 62, 0)["match"])
        self.assertTrue(check_numeric("答え：６２個", 62, 0)["match"])  # 全角
        self.assertTrue(check_numeric("合計は 1,000 円", 1000, 0)["match"])
        self.assertTrue(check_numeric("v = 11.95 m/s", 12, 0.1)["match"])
        self.assertFalse(check_numeric("v = 11.8 m/s", 12, 0.1)["match"])
        self.assertFalse(check_numeric("わからない", 12, 0.1)["match"])
        # 答え行がある場合は途中計算の数値より優先する
        self.assertFalse(check_numeric("64 - 2 = 62\n答え: 64", 62, 0)["match"])
        # 許容誤差未指定は1%
        self.assertTrue(check_numeric("答え: 99.5", 100, None)["match"])


class SRSTest(unittest.TestCase):
    NOW = datetime(2026, 1, 1, tzinfo=timezone.utc)

    def test_first_scores(self):
        s0 = srs.next_state(None, 0, self.NOW)
        self.assertEqual(s0["interval_days"], 0)
        self.assertEqual(s0["lapses"], 1)
        self.assertEqual(s0["mastery"], 0)
        s3 = srs.next_state(None, 3, self.NOW)
        self.assertEqual(s3["interval_days"], 3.0)
        self.assertEqual(s3["mastery"], 1.0)
        self.assertEqual(s3["due_at"], "2026-01-04T00:00:00+00:00")

    def test_progression_and_bounds(self):
        s = None
        for _ in range(30):
            s = srs.next_state(s, 3, self.NOW)
        self.assertLessEqual(s["ease"], srs.MAX_EASE)
        self.assertLessEqual(s["interval_days"], 365)
        for _ in range(30):
            s = srs.next_state(s, 0, self.NOW)
        self.assertGreaterEqual(s["ease"], srs.MIN_EASE)

    def test_mastery_ema(self):
        s = srs.next_state(None, 3, self.NOW)
        s = srs.next_state(s, 0, self.NOW)
        self.assertAlmostEqual(s["mastery"], 0.5)

    def test_invalid_score(self):
        with self.assertRaises(ValueError):
            srs.next_state(None, 4)


if __name__ == "__main__":
    unittest.main()
