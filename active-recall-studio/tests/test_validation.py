import unittest

from ars.validation import ValidationError, normalize_question, validate_attempt, validate_self_eval
from tests.helpers import base_question


class NormalizeQuestionTest(unittest.TestCase):
    def test_valid_minimum(self):
        q, errors, warnings = normalize_question(base_question())
        self.assertEqual(errors, [])
        self.assertEqual(q["qtype"], "definition")
        self.assertEqual(q["difficulty"], 2)

    def test_japanese_aliases_and_labels(self):
        raw = {"分野": "数学", "形式": "計算問題", "タイトル": "t", "問題": "p", "模範解答": "a", "数値解答": "1,000", "許容誤差": "0.5", "タグ": "a, b、a"}
        q, errors, _ = normalize_question(raw)
        self.assertEqual(errors, [])
        self.assertEqual(q["qtype"], "calculation")
        self.assertEqual(q["answer_value"], 1000.0)
        self.assertEqual(q["tags"], ["a", "b"])

    def test_required_fields(self):
        _, errors, _ = normalize_question({})
        joined = " ".join(errors)
        for word in ["分野", "形式", "タイトル", "問題文", "模範解答"]:
            self.assertIn(word, joined)

    def test_unknown_type(self):
        _, errors, _ = normalize_question(base_question(qtype="essay"))
        self.assertTrue(any("形式「essay」" in e for e in errors))

    def test_title_length_boundary(self):
        self.assertEqual(normalize_question(base_question(title="あ" * 200))[1], [])
        self.assertTrue(normalize_question(base_question(title="あ" * 201))[1])

    def test_difficulty_boundary(self):
        for ok in (1, 5, "3"):
            self.assertEqual(normalize_question(base_question(difficulty=ok))[1], [], ok)
        for ng in (0, 6, 2.5, "易しい"):
            self.assertTrue(normalize_question(base_question(difficulty=ng))[1], ng)

    def test_list_limits(self):
        self.assertEqual(normalize_question(base_question(key_points=["x"] * 50))[1], [])
        self.assertTrue(normalize_question(base_question(key_points=["x"] * 51))[1])
        self.assertTrue(normalize_question(base_question(key_points=["x" * 501]))[1])

    def test_list_from_string(self):
        q, _, _ = normalize_question(base_question(key_points="a|b\nc| "))
        self.assertEqual(q["key_points"], ["a", "b", "c"])

    def test_image_validation(self):
        self.assertEqual(normalize_question(base_question(figure_image="data:image/png;base64,AAAA"))[1], [])
        self.assertTrue(normalize_question(base_question(figure_image="javascript:alert(1)"))[1])
        self.assertTrue(normalize_question(base_question(figure_image="data:text/html;base64,AAAA"))[1])

    def test_numeric_validation(self):
        self.assertTrue(normalize_question(base_question(answer_value="abc"))[1])
        self.assertTrue(normalize_question(base_question(answer_value="inf"))[1])
        self.assertTrue(normalize_question(base_question(tolerance=-1))[1])

    def test_warnings(self):
        _, _, w = normalize_question(base_question(qtype="calculation", key_points=[]))
        self.assertTrue(any("数値解答" in x for x in w))
        self.assertTrue(any("重要な要素" in x for x in w))
        _, _, w = normalize_question(base_question(qtype="diagram"))
        self.assertTrue(any("図" in x for x in w))


class AttemptValidationTest(unittest.TestCase):
    def test_empty_answer_rejected(self):
        with self.assertRaises(ValidationError):
            validate_attempt({"question_id": 1, "answer": "  ", "explanation": ""})

    def test_duration_clamped(self):
        a = validate_attempt({"question_id": "1", "answer": "x", "duration_sec": -5})
        self.assertEqual(a["duration_sec"], 0)
        a = validate_attempt({"question_id": 1, "answer": "x", "duration_sec": "abc"})
        self.assertIsNone(a["duration_sec"])

    def test_self_eval(self):
        ok = validate_self_eval({"self_score": 3, "checked_points": [1, 0, 1]}, 2)
        self.assertEqual(ok["checked_points"], [0, 1])
        for bad in ({"self_score": 4}, {"self_score": -1}, {"self_score": True}, {}, {"self_score": 1, "checked_points": [2]},
                    {"self_score": 1, "confidence": 5}):
            with self.assertRaises(ValidationError, msg=bad):
                validate_self_eval(bad, 2)


if __name__ == "__main__":
    unittest.main()
