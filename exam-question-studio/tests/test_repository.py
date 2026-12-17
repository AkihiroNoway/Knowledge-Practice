import unittest

from helpers import AppTestCase, good_question
from eqs.repository import NotFound, ValidationError


class CreateValidateTest(AppTestCase):
    def test_create_assigns_sequential_ids(self):
        a = self.make()
        b = self.make(stem="別の問題文で、内容がまったく異なるものはどれか。")
        self.assertEqual(a["public_id"], "Q-IP-000001")
        self.assertEqual(b["public_id"], "Q-IP-000002")
        self.assertEqual(a["revision"], 1)
        self.assertEqual(a["review_status"], "draft")

    def test_sample_ids_are_separate(self):
        s = self.make(sample=True)
        r = self.make(stem="実データの問題文はどれか。")
        self.assertTrue(s["public_id"].startswith("SMP-IP-"))
        self.assertTrue(s["is_sample"])
        self.assertEqual(r["public_id"], "Q-IP-000001")

    def test_invalid_exam(self):
        with self.assertRaises(ValidationError):
            self.repo.create_question(good_question("XX", None))

    def test_syllabus_of_other_exam_rejected(self):
        with self.assertRaises(ValidationError):
            self.repo.create_question(good_question("IP", self.syl("PYB", "3")))

    def test_difficulty_boundaries(self):
        for ok in (1, 5, None, ""):
            self.make(stem=f"境界値 {ok} の問題文はどれか。", estimated_difficulty=ok)
        for bad in (0, 6, "abc"):
            with self.assertRaises(ValidationError):
                self.make(estimated_difficulty=bad)

    def test_choice_limits(self):
        many = [{"label": str(i), "text": f"選択肢{i}", "is_correct": i == 0, "rationale": ""} for i in range(11)]
        with self.assertRaises(ValidationError):
            self.make(choices=many)
        with self.assertRaises(ValidationError):
            self.make(choices=[{"label": "ABCDE", "text": "x", "is_correct": True}])

    def test_text_length_limit(self):
        self.make(stem="あ" * 20000)
        with self.assertRaises(ValidationError):
            self.make(stem="あ" * 20001)

    def test_not_found(self):
        with self.assertRaises(NotFound):
            self.repo.get_question(9999)


class UpdateReviewTest(AppTestCase):
    def test_update_creates_revision_and_revert(self):
        q = self.make()
        q2 = self.repo.update_question(q["id"], {"stem": "変更後の問題文はどれか。"})
        self.assertEqual(q2["revision"], 2)
        revs = self.repo.revisions(q["id"])
        self.assertEqual(revs[0]["snapshot"]["stem"], q["stem"])
        q3 = self.repo.revert(q["id"], revs[0]["id"])
        self.assertEqual(q3["stem"], q["stem"])
        self.assertEqual(q3["revision"], 3)

    def test_no_change_no_revision(self):
        q = self.make()
        q2 = self.repo.update_question(q["id"], {"stem": q["stem"], "estimated_difficulty": "2"})
        self.assertEqual(q2["revision"], 1)

    def test_approval_requires_no_errors(self):
        q = self.make(originality_declared=False)
        with self.assertRaises(ValidationError):
            self.repo.set_status(q["id"], "approved", "R")
        self.repo.update_question(q["id"], {"originality_declared": True})
        self.assertEqual(self.repo.set_status(q["id"], "approved", "R")["review_status"], "approved")
        logs = self.repo.review_logs(q["id"])
        self.assertEqual(logs[0]["to_status"], "approved")

    def test_approval_blocked_by_identical_question(self):
        a = self.make()
        b = self.make()  # 同一内容
        with self.assertRaises(ValidationError):
            self.repo.set_status(b["id"], "approved")
        with self.assertRaises(ValidationError):
            self.repo.set_status(a["id"], "approved")

    def test_content_change_on_approved_returns_to_review(self):
        q = self.make()
        self.repo.set_status(q["id"], "approved")
        q2 = self.repo.update_question(q["id"], {"tags": "タグ"})
        self.assertEqual(q2["review_status"], "approved")  # 管理情報のみの変更は維持
        q3 = self.repo.update_question(q["id"], {"explanation": "正解はイ。説明を追記した。"})
        self.assertEqual(q3["review_status"], "in_review")

    def test_invalid_status(self):
        q = self.make()
        with self.assertRaises(ValidationError):
            self.repo.set_status(q["id"], "unknown")


class DeleteTest(AppTestCase):
    def test_soft_delete_restore_purge(self):
        q = self.make()
        with self.assertRaises(ValidationError):
            self.repo.purge(q["id"])  # ゴミ箱外は不可
        self.repo.soft_delete(q["id"])
        self.assertEqual(self.repo.list_questions({}), [])
        self.assertEqual(len(self.repo.list_questions({"trash": "1"})), 1)
        with self.assertRaises(ValidationError):
            self.repo.update_question(q["id"], {"stem": "x"})
        self.repo.restore(q["id"])
        self.assertEqual(len(self.repo.list_questions({})), 1)
        self.repo.soft_delete(q["id"])
        self.repo.purge(q["id"])
        with self.assertRaises(NotFound):
            self.repo.get_question(q["id"])

    def test_purge_blocked_with_history(self):
        q = self.make()
        self.repo.save_mock_exam("m", "IP", 10, [q["id"]], {}, {})
        self.repo.soft_delete(q["id"])
        with self.assertRaises(ValidationError):
            self.repo.purge(q["id"])


class ListTest(AppTestCase):
    def test_filters_and_sort(self):
        self.make(code="11", estimated_difficulty=3, stem="暗号化の方式はどれか。")
        self.make(code="9", estimated_difficulty=1, stem="主キーの性質はどれか。")
        self.make(exam="FE", code="1", sample=True, stem="2進数の表現はどれか。")
        r = self.repo.list_questions
        self.assertEqual(len(r({})), 3)
        self.assertEqual(len(r({"exam": "IP"})), 2)
        self.assertEqual(len(r({"sample": "only"})), 1)
        self.assertEqual(len(r({"sample": "exclude"})), 2)
        self.assertEqual(len(r({"q": "主キー"})), 1)
        self.assertEqual(len(r({"q": "主キー 暗号"})), 0)  # AND 検索
        self.assertEqual(len(r({"field": "テクノロジ系"})), 3)
        self.assertEqual(len(r({"difficulty": "3"})), 1)
        self.assertEqual([x["estimated_difficulty"] for x in r({"exam": "IP", "sort": "difficulty", "order": "asc"})], [1, 3])
        self.assertEqual([x["estimated_difficulty"] for x in r({"exam": "IP", "sort": "difficulty", "order": "desc"})], [3, 1])


class SettingsSyllabusTest(AppTestCase):
    def test_settings_validation(self):
        with self.assertRaises(ValidationError):
            self.repo.update_settings({"min_sample_size": "0"})
        with self.assertRaises(ValidationError):
            self.repo.update_settings({"p_thresholds": "0.3,0.5,0.7,0.9"})
        with self.assertRaises(ValidationError):
            self.repo.update_settings({"unknown": "1"})
        s = self.repo.update_settings({"min_sample_size": "5"})
        self.assertEqual(s["min_sample_size"], "5")

    def test_syllabus_crud(self):
        item = self.repo.save_syllabus_item({"exam_code": "IP", "field": "テクノロジ系", "code": "11-1", "title": "暗号"})
        with self.assertRaises(ValidationError):
            self.repo.save_syllabus_item({"exam_code": "IP", "field": "x", "code": "11-1", "title": "dup"})
        self.make(code="11-1")
        with self.assertRaises(ValidationError):
            self.repo.delete_syllabus_item(item["id"])


if __name__ == "__main__":
    unittest.main()
