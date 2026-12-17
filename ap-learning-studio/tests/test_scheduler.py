import unittest

from apls import scheduler as sch


class SchedulerTest(unittest.TestCase):
    base = {"interval_days": 0, "ease": 2.5, "reps": 0, "lapses": 0}

    def test_good_progression(self):
        s1 = sch.next_state(self.base, 2, "2026-12-01")
        self.assertEqual((s1["interval_days"], s1["due_on"]), (1, "2026-12-02"))
        s2 = sch.next_state(s1, 2, "2026-12-02")
        self.assertEqual(s2["interval_days"], 3)
        s3 = sch.next_state(s2, 2, "2026-12-05")
        self.assertEqual(s3["interval_days"], round(3 * 2.5))

    def test_again_resets(self):
        st = {"interval_days": 30, "ease": 2.5, "reps": 5, "lapses": 0}
        s = sch.next_state(st, 0, "2026-12-01")
        self.assertEqual((s["interval_days"], s["reps"], s["lapses"]), (1, 0, 1))
        self.assertAlmostEqual(s["ease"], 2.3)

    def test_easy_longer_than_good(self):
        st = {"interval_days": 10, "ease": 2.5, "reps": 3, "lapses": 0}
        self.assertGreater(sch.next_state(st, 3, "2026-12-01")["interval_days"],
                           sch.next_state(st, 2, "2026-12-01")["interval_days"])

    def test_bounds(self):
        st = {"interval_days": 170, "ease": 3.0, "reps": 9, "lapses": 0}
        s = sch.next_state(st, 3, "2026-12-01")
        self.assertEqual(s["interval_days"], sch.MAX_INTERVAL)
        self.assertLessEqual(s["ease"], sch.MAX_EASE)
        low = {"interval_days": 1, "ease": 1.3, "reps": 1, "lapses": 3}
        self.assertGreaterEqual(sch.next_state(low, 0, "2026-12-01")["ease"], sch.MIN_EASE)

    def test_invalid_rating(self):
        for r in (-1, 4, "2", None):
            with self.assertRaises(ValueError):
                sch.next_state(self.base, r, "2026-12-01")

    def test_rating_from_attempt(self):
        self.assertEqual(sch.rating_from_attempt("incorrect", 2), 0)
        self.assertEqual(sch.rating_from_attempt("partial", 2), 1)
        self.assertEqual(sch.rating_from_attempt("correct", 3), 2)
        self.assertEqual(sch.rating_from_attempt("correct", 4), 3)
        self.assertEqual(sch.rating_from_attempt("correct", 1), 0)

    def test_rating_from_understanding(self):
        self.assertEqual(sch.rating_from_understanding(3, 1), 0)
        self.assertEqual(sch.rating_from_understanding(1, 2), 1)
        self.assertEqual(sch.rating_from_understanding(2, 3), 2)
        self.assertEqual(sch.rating_from_understanding(4, 3), 1)
        self.assertEqual(sch.rating_from_understanding(3, 4), 3)


if __name__ == "__main__":
    unittest.main()
