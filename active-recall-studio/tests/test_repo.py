import unittest
from datetime import datetime, timedelta, timezone

from ars import recommend, repo
from ars.db import transaction
from ars.validation import ValidationError
from tests.helpers import SAMPLES, TempDB, base_question


class RepoTestBase(unittest.TestCase):
    def setUp(self):
        self.db = TempDB()
        self.conn = self.db.conn

    def tearDown(self):
        self.db.close()

    def load_samples(self):
        for q in SAMPLES:
            repo.create_question(self.conn, q, is_sample=True)


class DomainTest(RepoTestBase):
    def test_create_and_duplicate(self):
        d = repo.create_domain(self.conn, " 英語 ", "説明")
        self.assertEqual(d["name"], "英語")
        with self.assertRaises(ValidationError):
            repo.create_domain(self.conn, "英語")
        with self.assertRaises(ValidationError):
            repo.create_domain(self.conn, "")
        with self.assertRaises(ValidationError):
            repo.create_domain(self.conn, "x" * 51)

    def test_case_insensitive_and_rename(self):
        a = repo.create_domain(self.conn, "Math")
        repo.create_domain(self.conn, "IT")
        with self.assertRaises(ValidationError):
            repo.create_domain(self.conn, "math")
        with self.assertRaises(ValidationError):
            repo.update_domain(self.conn, a["id"], {"name": "it"})
        self.assertEqual(repo.update_domain(self.conn, a["id"], {"name": "数学", "archived": True})["archived"], 1)

    def test_not_found(self):
        with self.assertRaises(repo.NotFound):
            repo.update_domain(self.conn, 999, {"name": "x"})


class QuestionTest(RepoTestBase):
    def test_crud_and_archive(self):
        q = repo.create_question(self.conn, base_question(tags="a, b"))
        self.assertEqual(q["domain_name"], "IT")
        self.assertEqual(q["tags"], ["a", "b"])
        q2 = repo.update_question(self.conn, q["id"], base_question(title="改題", domain_id=q["domain_id"]))
        self.assertEqual(q2["title"], "改題")
        repo.set_question_archived(self.conn, q["id"], True)
        self.assertEqual(repo.search_questions(self.conn, {})["total"], 0)
        self.assertEqual(repo.search_questions(self.conn, {"archived": "1"})["total"], 1)
        with self.assertRaises(ValidationError):
            repo.create_question(self.conn, base_question(title=""))
        with self.assertRaises(repo.NotFound):
            repo.get_question(self.conn, 999)

    def test_hide_answer(self):
        q = repo.create_question(self.conn, base_question())
        hidden = repo.get_question(self.conn, q["id"], hide_answer=True)
        self.assertNotIn("model_answer", hidden)
        self.assertNotIn("key_points", hidden)
        self.assertEqual(hidden["key_point_count"], 2)

    def test_search_filter_sort(self):
        self.load_samples()
        repo.create_question(self.conn, base_question(title="実データの問題"))
        self.assertEqual(repo.search_questions(self.conn, {})["total"], len(SAMPLES) + 1)
        self.assertEqual(repo.search_questions(self.conn, {"sample": "real"})["total"], 1)
        self.assertEqual(repo.search_questions(self.conn, {"sample": "sample"})["total"], len(SAMPLES))
        r = repo.search_questions(self.conn, {"q": "TCP UDP"})
        titles = [x["title"] for x in r["items"]]
        self.assertIn("TCPとUDPの比較", titles)
        self.assertNotIn("TCPの3ウェイハンドシェイク", titles)  # UDP を含まない(AND検索)
        r = repo.search_questions(self.conn, {"type": "calculation"})
        self.assertEqual(r["total"], 3)
        r = repo.search_questions(self.conn, {"tag": "Git"})
        self.assertEqual(r["total"], 2)
        r = repo.search_questions(self.conn, {"sort": "difficulty", "order": "asc", "limit": 1})
        self.assertEqual(r["items"][0]["difficulty"], 1)
        self.assertEqual(r["total"], len(SAMPLES) + 1)
        # LIKE のワイルドカードは文字として扱う
        self.assertEqual(repo.search_questions(self.conn, {"q": "%_%"})["total"], 0)
        # 不正な limit は既定値
        self.assertEqual(len(repo.search_questions(self.conn, {"limit": "abc"})["items"]), len(SAMPLES) + 1)

    def test_duplicate_detection(self):
        repo.create_question(self.conn, base_question())
        self.assertIsNotNone(repo.find_duplicate(self.conn, "it", "テスト用語", "テスト用語を定義してください。"))
        self.assertIsNone(repo.find_duplicate(self.conn, "IT", "テスト用語", "別の問題文"))


class AttemptTest(RepoTestBase):
    def test_flow_and_rerate(self):
        q = repo.create_question(self.conn, base_question())
        a = repo.create_attempt(self.conn, {"question_id": q["id"], "answer": "テストのための用語", "duration_sec": 30})["attempt"]
        self.assertIsNone(a["self_score"])
        self.assertIsNotNone(a["auto_eval"])
        r1 = repo.rate_attempt(self.conn, a["id"], {"self_score": 3, "checked_points": [0, 1]})
        # 再評価しても二重カウントしない(評価前の状態から計算し直す)
        r2 = repo.rate_attempt(self.conn, a["id"], {"self_score": 3, "checked_points": [0, 1]})
        self.assertEqual(r1["review"]["reps"], r2["review"]["reps"])
        self.assertEqual(r2["review"]["reps"], 1)
        r3 = repo.rate_attempt(self.conn, a["id"], {"self_score": 0})
        self.assertEqual(r3["review"]["lapses"], 1)
        self.assertEqual(r3["review"]["mastery"], 0)
        # 新しい解答後は古い解答を再評価できない
        b = repo.create_attempt(self.conn, {"question_id": q["id"], "answer": "x"})["attempt"]
        with self.assertRaises(ValidationError):
            repo.rate_attempt(self.conn, a["id"], {"self_score": 2})
        repo.rate_attempt(self.conn, b["id"], {"self_score": 2})
        self.assertEqual(len(repo.list_attempts(self.conn, {"question_id": q["id"]})["items"]), 2)
        self.assertEqual(len(repo.list_attempts(self.conn, {"rated": "0"})["items"]), 0)

    def test_transaction_rollback(self):
        q = repo.create_question(self.conn, base_question())
        a = repo.create_attempt(self.conn, {"question_id": q["id"], "answer": "x"})["attempt"]
        with self.assertRaises(ValidationError):
            with transaction(self.conn):
                repo.rate_attempt(self.conn, a["id"], {"self_score": 2})
                raise ValidationError(["中断"])
        self.assertIsNone(repo.get_attempt(self.conn, a["id"])["self_score"])
        self.assertEqual(repo.search_questions(self.conn, {"status": "new"})["total"], 1)

    def test_study_queue_modes(self):
        self.load_samples()
        new_ids = repo.study_queue(self.conn, "new", limit=100)
        self.assertEqual(len(new_ids), len(SAMPLES))
        qid = new_ids[0]
        a = repo.create_attempt(self.conn, {"question_id": qid, "answer": "x"})["attempt"]
        past = datetime.now(timezone.utc) - timedelta(days=10)
        repo.rate_attempt(self.conn, a["id"], {"self_score": 0}, now=past)
        self.assertEqual(repo.study_queue(self.conn, "due"), [qid])
        self.assertEqual(repo.study_queue(self.conn, "weak"), [qid])
        self.assertEqual(repo.study_queue(self.conn, "mixed", limit=1), [qid])
        self.assertEqual(len(repo.study_queue(self.conn, "new", limit=100)), len(SAMPLES) - 1)
        s = repo.stats(self.conn)
        self.assertEqual((s["due"], s["weak"], s["new"]), (1, 1, len(SAMPLES) - 1))


class RecommendTest(RepoTestBase):
    def setUp(self):
        super().setUp()
        self.load_samples()
        self.ids = {q["title"]: q["id"] for q in repo.search_questions(self.conn, {"limit": 100})["items"]}

    def test_low_score_recommends_prerequisites(self):
        r = recommend.for_question(self.conn, self.ids["/26 のサブネットで使えるホスト数"], 0)
        titles = [x["title"] for x in r["prerequisites"]]
        self.assertIn("サブネットマスクとは", titles)
        self.assertIn("IPアドレスとは", titles)
        self.assertIn("前提知識", r["message"])

    def test_high_score_recommends_other_type_same_concept(self):
        r = recommend.for_question(self.conn, self.ids["TCPとUDPの比較"], 3)
        self.assertEqual(r["similar"][0]["title"], "TCPの3ウェイハンドシェイク")
        self.assertIn("別の形式", r["similar"][0]["reason"])

    def test_excludes_self_and_archived(self):
        target = self.ids["TCPの3ウェイハンドシェイク"]
        repo.set_question_archived(self.conn, target, True)
        r = recommend.for_question(self.conn, self.ids["TCPとUDPの比較"], 3)
        ids = [x["id"] for x in r["similar"] + r["prerequisites"]]
        self.assertNotIn(target, ids)
        self.assertNotIn(self.ids["TCPとUDPの比較"], ids)

    def test_overview_puts_prerequisite_of_weak_first(self):
        qid = self.ids["積の微分公式が成り立つ理由"]
        a = repo.create_attempt(self.conn, {"question_id": qid, "answer": "x"})["attempt"]
        repo.rate_attempt(self.conn, a["id"], {"self_score": 0})
        items = recommend.overview(self.conn)["items"]
        self.assertEqual(items[0]["kind"], "prerequisite")
        self.assertIn(items[0]["concept"], ("導関数", "極限"))


if __name__ == "__main__":
    unittest.main()
