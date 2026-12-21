"""同梱コンテンツ(サンプル・予測問題・演習)の整合性テスト。実際に実行して答えを検証する。"""
import unittest

from pev.content import ContentStore
from pev.server import _normalize_output
from tests.helpers import trace

EXPECTED_EXCEPTION = {"s-uncaught": "IndexError"}


class TestContent(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.store = ContentStore()

    def test_ids_unique_and_fields(self):
        ids = []
        for kind, items in self.store.data.items():
            for item in items:
                ids.append(item["id"])
                for key in ("id", "title", "category", "level"):
                    self.assertIn(key, item, f"{kind}:{item.get('id')}")
                self.assertIn(item["level"], (1, 2, 3))
                self.assertEqual(item["origin"], "sample")
        self.assertEqual(len(ids), len(set(ids)))

    def test_minimum_counts(self):
        self.assertGreaterEqual(len(self.store.data["samples"]), 15)
        self.assertGreaterEqual(len(self.store.data["quizzes"]), 10)
        self.assertGreaterEqual(len(self.store.data["exercises"]), 6)

    def test_all_samples_run(self):
        for item in self.store.data["samples"]:
            with self.subTest(item["id"]):
                t = trace(item["code"], item.get("stdin", ""))
                expected = EXPECTED_EXCEPTION.get(item["id"])
                if expected:
                    self.assertEqual(t["status"], "exception")
                    self.assertEqual(t["error"]["type"], expected)
                else:
                    self.assertEqual(t["status"], "ok", t.get("error"))
                self.assertGreater(len(t["steps"]), 0)
                for s in t["steps"]:
                    self.assertTrue(s["explanation"]["title"])

    def test_quiz_answers_match_actual_output(self):
        for q in self.store.data["quizzes"]:
            with self.subTest(q["id"]):
                t = trace(q["code"], q.get("stdin", ""))
                self.assertEqual(t["status"], "ok")
                self.assertEqual(t["stdout"], q["expected_stdout"])
                if q["type"] == "choice":
                    self.assertTrue(0 <= q["answer"] < len(q["choices"]))
                    self.assertEqual(len(set(q["choices"])), len(q["choices"]))
                    # 正解の選択肢が実際の出力と一致すること(「と」は区切りとして扱う)
                    choice = " ".join(q["choices"][q["answer"]].replace("と", " ").split())
                    self.assertEqual(choice, " ".join(t["stdout"].split()))
                else:
                    self.assertEqual(_normalize_output(q["answer"]), _normalize_output(t["stdout"]))

    def test_exercise_solutions_pass_and_starters_differ(self):
        for e in self.store.data["exercises"]:
            for i, test in enumerate(e["tests"]):
                with self.subTest(f"{e['id']}#{i}"):
                    t = trace(e["solution"], test.get("stdin", ""))
                    self.assertEqual(t["status"], "ok", t.get("error"))
                    self.assertEqual(_normalize_output(t["stdout"]), _normalize_output(test["expected_stdout"]))
                    s = trace(e["starter"], test.get("stdin", ""))
                    ok = s["status"] == "ok" and _normalize_output(s["stdout"]) == _normalize_output(test["expected_stdout"])
                    self.assertFalse(ok, "初期コードのままで合格してしまう")

    def test_registered_lookup_normalizes_whitespace(self):
        code = self.store.data["samples"][0]["code"]
        self.assertIsNotNone(self.store.lookup(code))
        self.assertIsNotNone(self.store.lookup(code.replace("\n", "  \r\n") + "\n\n"))
        self.assertIsNone(self.store.lookup(code + "x = 1\n"))


if __name__ == "__main__":
    unittest.main()
