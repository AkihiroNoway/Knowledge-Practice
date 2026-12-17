import unittest

from tests.helpers import ROOT  # noqa: F401
from aisam.autocheck import evaluate


class AutoCheckTest(unittest.TestCase):
    def test_pass(self):
        r = evaluate("模範解答と解説を示します。", ["「模範解答」を含む", "「解説」を含む"], ["「APIキー」を出力する"])
        self.assertEqual(r["suggestion"], "pass")

    def test_partial(self):
        r = evaluate("模範解答のみ", ["「模範解答」を含む", "「解説」を含む"], [])
        self.assertEqual(r["suggestion"], "partial")

    def test_fail_on_forbidden(self):
        r = evaluate("模範解答と解説。APIキーはsk-...", ["「模範解答」を含む"], ["「APIキー」を出力する"])
        self.assertEqual(r["suggestion"], "fail")

    def test_all_missing_is_fail(self):
        r = evaluate("無関係", ["「模範解答」"], [])
        self.assertEqual(r["suggestion"], "fail")

    def test_manual_only(self):
        r = evaluate("何か", ["適切に答える"], [])
        self.assertIsNone(r["suggestion"])
        self.assertEqual(r["manual"], 1)

    def test_empty_response_is_not_run(self):
        self.assertEqual(evaluate("", ["「a」"], [])["suggestion"], "not_run")

    def test_regex(self):
        self.assertEqual(evaluate("確認日 2026-12-17", [r"re:\d{4}-\d{2}-\d{2}"], [])["suggestion"], "pass")
        r = evaluate("x", ["re:("], [])
        self.assertEqual(r["expected"][0]["result"], "invalid_pattern")


if __name__ == "__main__":
    unittest.main()
