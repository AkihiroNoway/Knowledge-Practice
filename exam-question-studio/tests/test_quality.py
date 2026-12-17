import copy
import unittest

from helpers import good_question  # noqa: F401  (sys.path 設定)
from eqs import quality, textutil
from eqs.master import DEFAULT_SETTINGS

SET = dict(DEFAULT_SETTINGS)


def q(**over):
    base = good_question("IP", 1)
    base.update({"id": 1, "public_id": "Q-IP-000001"})
    base.update(over)
    return base


def codes(issues):
    return {i["code"] for i in issues}


class TextUtilTest(unittest.TestCase):
    def test_normalize_ignores_width_space_punct(self):
        self.assertEqual(textutil.normalize("ＡＢＣ　１２３。"), textutil.normalize("abc 123"))

    def test_find_variant_long_vowel(self):
        self.assertTrue(textutil.find_variant("Webサーバーを使う", "サーバ", "サーバー"))
        self.assertFalse(textutil.find_variant("Webサーバを使う", "サーバ", "サーバー"))

    def test_parse_style_rules_ignores_bad_lines(self):
        rules = textutil.parse_style_rules("#comment\nサーバ=サーバー\nbroken line\nA=A\n")
        self.assertEqual(rules, [("サーバ", ["サーバー"])])

    def test_jaccard_bounds(self):
        self.assertEqual(textutil.jaccard(set(), set()), 1.0)
        self.assertEqual(textutil.jaccard({"a"}, set()), 0.0)


class QuestionCheckTest(unittest.TestCase):
    def test_clean_question_has_no_error_or_warning(self):
        issues = quality.check_question(q(), SET, 4)
        bad = [i for i in issues if i["severity"] != "info"]
        self.assertEqual(bad, [], bad)

    def test_required_fields(self):
        issues = quality.check_question(q(stem="", explanation=" ", learning_objective="", syllabus_item_id=None), SET)
        self.assertEqual(sum(1 for i in issues if i["code"] == "E001"), 4)

    def test_no_correct(self):
        x = q()
        for c in x["choices"]:
            c["is_correct"] = False
        self.assertIn("E002", codes(quality.check_question(x, SET)))

    def test_multiple_correct(self):
        x = q()
        x["choices"][0]["is_correct"] = True
        self.assertIn("E003", codes(quality.check_question(x, SET)))

    def test_duplicate_choice_after_normalization(self):
        x = q()
        x["choices"][2]["text"] = "一つ目の選択肢の説明文です。"  # 句点・全半角差のみ
        self.assertIn("E004", codes(quality.check_question(x, SET)))

    def test_similar_choice(self):
        x = q()
        x["choices"][2]["text"] = "一つ目の選択肢の説明文でした"
        self.assertIn("W101", codes(quality.check_question(x, SET)))

    def test_short_choices_not_flagged_similar(self):
        x = q()
        texts = ["00000110", "10000110", "11111001", "11111010"]
        for c, t in zip(x["choices"], texts):
            c["text"] = t
        self.assertNotIn("W101", codes(quality.check_question(x, SET)))

    def test_duplicate_label(self):
        x = q()
        x["choices"][1]["label"] = "ア"
        self.assertIn("E005", codes(quality.check_question(x, SET)))

    def test_missing_distractor_rationale(self):
        x = q()
        x["choices"][0]["rationale"] = ""
        self.assertIn("W102", codes(quality.check_question(x, SET)))

    def test_explanation_answer_mismatch(self):
        self.assertIn("E006", codes(quality.check_question(q(explanation="よって正解はウである。"), SET)))
        self.assertNotIn("E006", codes(quality.check_question(q(explanation="よって正解はイである。"), SET)))

    def test_rationale_polarity_positive_stem(self):
        x = q()
        x["choices"][1]["rationale"] = "これは誤りである。"
        self.assertIn("W103", codes(quality.check_question(x, SET)))

    def test_rationale_polarity_negative_stem(self):
        x = q(stem="次のうち、適切でないものはどれか。")
        # 否定形の問いでは、正答は「誤った記述」、誤答は「正しい記述」
        x["choices"][1]["rationale"] = "この記述は誤りであるため、これを選ぶ。"
        for i in (0, 2, 3):
            x["choices"][i]["rationale"] = "正しい記述である。"
        self.assertNotIn("W103", codes(quality.check_question(x, SET)))
        x["choices"][1]["rationale"] = "正しい記述である。"
        self.assertIn("W103", codes(quality.check_question(x, SET)))

    def test_not_correct_phrase_is_negative(self):
        x = q()
        x["choices"][0]["rationale"] = "正しくない。"
        self.assertNotIn("W103", codes(quality.check_question(x, SET)))

    def test_originality(self):
        self.assertIn("E007", codes(quality.check_question(q(originality_declared=False), SET)))
        self.assertIn("E007", codes(quality.check_question(q(originality_basis=""), SET)))

    def test_estimated_difficulty_missing(self):
        self.assertIn("W106", codes(quality.check_question(q(estimated_difficulty=None), SET)))

    def test_style_mixed_and_variant(self):
        self.assertIn("W104", codes(quality.check_question(q(stem="サーバとサーバーの違いを問う。"), SET)))
        res = quality.check_question(q(stem="サーバーの役割を問う。"), SET)
        self.assertIn("I201", codes(res))
        self.assertNotIn("W104", codes(res))

    def test_fullwidth_and_punct(self):
        self.assertIn("I202", codes(quality.check_question(q(stem="ＣＰＵの役割はどれか。"), SET)))
        self.assertIn("I203", codes(quality.check_question(q(stem="記憶装置，演算装置の役割はどれか。"), SET)))

    def test_fullwidth_inside_code_block_ignored(self):
        self.assertNotIn("I202", codes(quality.check_question(q(stem="出力はどれか。\n```python\nprint('ＡＢ')\n```"), SET)))

    def test_long_correct_choice(self):
        x = q()
        x["choices"][1]["text"] = "これは非常に長い正答の選択肢であり、他の選択肢と比べて明らかに多くの情報を含んでいる。"
        self.assertIn("I204", codes(quality.check_question(x, SET)))

    def test_catchall(self):
        x = q()
        x["choices"][3]["text"] = "上記のすべて"
        self.assertIn("I205", codes(quality.check_question(x, SET)))

    def test_difficulty_gap(self):
        self.assertIn("I206", codes(quality.check_question(q(estimated_difficulty=1), SET, measured_level=3)))
        self.assertNotIn("I206", codes(quality.check_question(q(estimated_difficulty=2), SET, measured_level=3)))

    def test_choice_count_warning(self):
        x = q()
        x["choices"] = x["choices"][:3]
        self.assertIn("W107", codes(quality.check_question(x, SET, 4)))


class BankCheckTest(unittest.TestCase):
    def test_identical_question(self):
        a = q()
        b = copy.deepcopy(a)
        b.update(id=2, public_id="Q-IP-000002")
        self.assertIn("E008", codes(quality.check_bank([a, b], SET)))

    def test_similar_question(self):
        a = q(stem="プロジェクトのクリティカルパスに関する記述として、適切なものはどれか。")
        b = q(id=2, public_id="Q-IP-000002", stem="プロジェクトのクリティカルパスに関する記述として、最も適切なものはどれか。")
        b["choices"] = [dict(c, text=c["text"] + "改") for c in b["choices"]]
        res = quality.check_bank([a, b], SET)
        self.assertIn("W105", codes(res))
        self.assertEqual(res[0]["related"], ["Q-IP-000001"])

    def test_different_questions(self):
        a = q(stem="ネットワークのプロトコルに関する問題である。")
        b = q(id=2, public_id="Q-IP-000002", stem="損益分岐点売上高を求める計算問題である。")
        self.assertEqual(quality.check_bank([a, b], SET), [])


if __name__ == "__main__":
    unittest.main()
