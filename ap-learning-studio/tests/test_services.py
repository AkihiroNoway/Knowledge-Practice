import unittest

from apls import services as S
from apls.validation import NotFound, ValidationError

from .helpers import DbTestCase


class SyllabusTest(DbTestCase):
    def test_seed_counts(self):
        nodes = S.syllabus_nodes(self.db)
        levels = [n["level"] for n in nodes]
        self.assertEqual(levels.count("field"), 3)
        self.assertEqual(levels.count("major"), 9)
        self.assertEqual(levels.count("middle"), 23)
        self.assertGreater(levels.count("minor"), 80)

    def test_seed_is_idempotent(self):
        before = self.db.scalar("SELECT COUNT(*) FROM syllabus_nodes")
        self.db.init_schema()
        self.assertEqual(before, self.db.scalar("SELECT COUNT(*) FROM syllabus_nodes"))

    def test_tree_aggregates_bubble_up(self):
        self.concept("A", "C9-2")
        tree = S.syllabus_tree(self.db)
        tech = next(n for n in tree if n["id"] == "F-T")
        self.assertEqual(tech["concepts"], 1)


class ConceptTest(DbTestCase):
    def test_create_and_get(self):
        c = self.concept("正規化", "C9-2", summary="要約")
        got = S.get_concept(self.db, c["id"])
        self.assertEqual(got["name"], "正規化")
        self.assertIn("データベース", got["syllabus_label"])

    def test_required_and_length(self):
        with self.assertRaises(ValidationError) as cm:
            S.create_concept(self.db, {"name": "  ", "syllabus_id": "C9-2"})
        self.assertEqual(cm.exception.field, "name")
        S.create_concept(self.db, {"name": "x" * 100, "syllabus_id": "C9-2"})  # 境界: 100 文字は可
        with self.assertRaises(ValidationError):
            S.create_concept(self.db, {"name": "x" * 101, "syllabus_id": "C9-2"})

    def test_unknown_syllabus(self):
        with self.assertRaises(ValidationError):
            S.create_concept(self.db, {"name": "a", "syllabus_id": "C99-1"})
        with self.assertRaises(ValidationError):
            S.create_concept(self.db, {"name": "a"})

    def test_non_string_rejected(self):
        with self.assertRaises(ValidationError):
            S.create_concept(self.db, {"name": 123, "syllabus_id": "C9-2"})

    def test_prereq_cycle_rejected(self):
        a = self.concept("A")
        b = self.concept("B", prereq_ids=[a["id"]])
        c = self.concept("C", prereq_ids=[b["id"]])
        with self.assertRaises(ValidationError):
            S.update_concept(self.db, a["id"], {"prereq_ids": [c["id"]]})
        with self.assertRaises(ValidationError):
            S.update_concept(self.db, a["id"], {"prereq_ids": [a["id"]]})
        with self.assertRaises(ValidationError):
            S.update_concept(self.db, a["id"], {"prereq_ids": [9999]})
        # 失敗後も元の関係は保持される
        self.assertEqual(S.get_concept(self.db, c["id"])["prereqs"][0]["id"], b["id"])

    def test_prereq_chain_and_unmet(self):
        a = self.concept("A")
        b = self.concept("B", prereq_ids=[a["id"]])
        c = self.concept("C", prereq_ids=[b["id"]])
        got = S.get_concept(self.db, c["id"])
        self.assertEqual([p["name"] for p in got["prereq_chain"]], ["A", "B"])  # 遠い前提から
        self.assertEqual(len(got["unmet_prereqs"]), 2)
        S.set_understanding(self.db, a["id"], {"level": 2})
        self.assertEqual(len(S.get_concept(self.db, c["id"])["unmet_prereqs"]), 1)

    def test_understanding_requires_explanation(self):
        c = self.concept("A")
        with self.assertRaises(ValidationError):
            S.set_understanding(self.db, c["id"], {"level": 3})
        with self.assertRaises(ValidationError):  # 境界: 9 文字
            S.set_understanding(self.db, c["id"], {"level": 3, "my_explanation": "123456789"})
        r = S.set_understanding(self.db, c["id"], {"level": 3, "my_explanation": "1234567890"})
        self.assertEqual(r["understanding"], 3)
        self.assertEqual(len(r["logs"]), 1)
        self.assertIsNotNone(r["review"])

    def test_understanding_range(self):
        c = self.concept("A")
        for bad in (-1, 5, "x", 2.5, True):
            with self.assertRaises(ValidationError):
                S.set_understanding(self.db, c["id"], {"level": bad})

    def test_delete_cascades(self):
        a = self.concept("A")
        b = self.concept("B", prereq_ids=[a["id"]])
        S.set_understanding(self.db, a["id"], {"level": 1})
        S.delete_concept(self.db, a["id"])
        self.assertEqual(S.get_concept(self.db, b["id"])["prereqs"], [])
        self.assertEqual(self.db.scalar("SELECT COUNT(*) FROM review_items WHERE item_type='concept'"), 0)
        with self.assertRaises(NotFound):
            S.get_concept(self.db, a["id"])

    def test_search_and_filter(self):
        self.concept("関数従属", "C9-2", keywords="候補キー")
        self.concept("TCP", "C10-3")
        self.assertEqual(len(S.list_concepts(self.db, q="候補")), 1)
        self.assertEqual(len(S.list_concepts(self.db, syllabus_id="C9")), 1)
        self.assertEqual(len(S.list_concepts(self.db, syllabus_id="F-T")), 2)


class BookTest(DbTestCase):
    def test_sections_and_progress(self):
        b = S.create_book(self.db, {"title": "本", "total_pages": 100})
        S.create_section(self.db, b["id"], {"title": "1章", "page_start": 1, "page_end": 40, "status": "read"})
        S.create_section(self.db, b["id"], {"title": "2章", "page_start": 41, "page_end": 100})
        S.create_section(self.db, b["id"], {"title": "付録", "page_start": 90, "page_end": 100, "in_scope": False})
        row = S.list_books(self.db)[0]
        self.assertEqual((row["scope_pages"], row["read_pages"]), (100, 40))
        self.assertAlmostEqual(row["progress"], 0.4)

    def test_page_validation(self):
        b = S.create_book(self.db, {"title": "本", "total_pages": 100})
        bad = [{"page_start": 10, "page_end": 9}, {"page_start": 0, "page_end": 5},
               {"page_start": 50, "page_end": 101}, {"page_start": "a", "page_end": 5}]
        for p in bad:
            with self.assertRaises(ValidationError):
                S.create_section(self.db, b["id"], {"title": "x", **p})
        S.create_section(self.db, b["id"], {"title": "境界", "page_start": 100, "page_end": 100})

    def test_cannot_shrink_total_pages_below_sections(self):
        b = S.create_book(self.db, {"title": "本", "total_pages": 100})
        S.create_section(self.db, b["id"], {"title": "x", "page_start": 1, "page_end": 80})
        with self.assertRaises(ValidationError):
            S.update_book(self.db, b["id"], {"total_pages": 79})
        S.update_book(self.db, b["id"], {"total_pages": 80})

    def test_read_on_set_when_read(self):
        b = S.create_book(self.db, {"title": "本"})
        s = S.create_section(self.db, b["id"], {"title": "x", "page_start": 1, "page_end": 2})
        s = S.update_section(self.db, s["id"], {"status": "read"})
        self.assertEqual(s["read_on"], "2026-12-17")


class QuestionTest(DbTestCase):
    def test_attempt_rules(self):
        q = self.question()
        with self.assertRaises(ValidationError):  # 不正解で自力正解は矛盾
            S.record_attempt(self.db, q["id"], {"result": "incorrect", "stage_after": 3, "error_cause": "careless"})
        with self.assertRaises(ValidationError):  # 誤答原因必須
            S.record_attempt(self.db, q["id"], {"result": "incorrect", "stage_after": 1})
        with self.assertRaises(ValidationError):  # 部分正解で自力説明は不可
            S.record_attempt(self.db, q["id"], {"result": "partial", "stage_after": 4, "error_cause": "expression",
                                                "explanation": "十分な長さの説明文です。"})
        with self.assertRaises(ValidationError):  # 未来日
            S.record_attempt(self.db, q["id"], {"result": "correct", "attempted_on": "2026-12-18"})
        with self.assertRaises(ValidationError):  # 自力説明には解説が必要
            S.record_attempt(self.db, q["id"], {"result": "correct", "stage_after": 4})
        with self.assertRaises(ValidationError):  # 段階 0 は記録できない
            S.record_attempt(self.db, q["id"], {"result": "incorrect", "stage_after": 0, "error_cause": "careless"})
        r = S.record_attempt(self.db, q["id"], {"result": "incorrect", "error_cause": "knowledge_gap"})
        self.assertEqual(r["stage"], 1)  # 既定の提案値
        self.assertEqual(r["review"]["due_on"], "2026-12-18")
        r = S.record_attempt(self.db, q["id"], {"result": "correct", "stage_after": 4,
                                                "explanation": "根拠と誤答肢の誤りを説明できる。"})
        self.assertEqual(r["stage"], 4)

    def test_correct_drops_irrelevant_cause(self):
        q = self.question()
        S.record_attempt(self.db, q["id"], {"result": "correct", "error_cause": "knowledge_gap"})
        self.assertIsNone(self.db.scalar("SELECT error_cause FROM attempts"))

    def test_delete_latest_attempt_only(self):
        q = self.question()
        S.record_attempt(self.db, q["id"], {"result": "incorrect", "error_cause": "careless", "attempted_on": "2026-12-10"})
        S.record_attempt(self.db, q["id"], {"result": "correct", "attempted_on": "2026-12-15"})
        attempts = S.get_question(self.db, q["id"])["attempt_list"]
        with self.assertRaises(ValidationError):
            S.delete_attempt(self.db, attempts[1]["id"])
        S.delete_attempt(self.db, attempts[0]["id"])
        self.assertEqual(S.get_question(self.db, q["id"])["stage"], 1)

    def test_b_field_only_for_b(self):
        q = self.question(exam_part="A", b_field="B-NW")
        self.assertIsNone(q["b_field"])
        q = self.question(exam_part="B", b_field="B-NW")
        self.assertEqual(q["b_field"], "B-NW")
        with self.assertRaises(ValidationError):
            self.question(exam_part="B", b_field="B-XX")
        with self.assertRaises(ValidationError):
            self.question(exam_part="C")

    def test_unmet_concepts_listed(self):
        a = self.concept("A")
        b = self.concept("B", prereq_ids=[a["id"]])
        q = self.question(concept_ids=[b["id"]])
        names = [c["name"] for c in S.get_question(self.db, q["id"])["unmet_concepts"]]
        self.assertEqual(names, ["A", "B"])

    def test_last_error_cause_is_latest(self):
        q = self.question()
        S.record_attempt(self.db, q["id"], {"result": "incorrect", "error_cause": "careless", "attempted_on": "2026-12-10"})
        S.record_attempt(self.db, q["id"], {"result": "correct", "attempted_on": "2026-12-11"})
        self.assertIsNone(S.list_questions(self.db)[0]["last_error_cause"])


class ReviewTest(DbTestCase):
    def test_complete_review_and_forgotten_concept(self):
        c = self.concept("A")
        S.set_understanding(self.db, c["id"], {"level": 3, "my_explanation": "自分の言葉で書いた説明。", "date": "2026-12-10"})
        due = S.list_reviews(self.db)
        self.assertEqual(len(due), 1)
        ns = S.complete_review(self.db, due[0]["id"], {"rating": 0})
        self.assertEqual(ns["due_on"], "2026-12-18")
        self.assertEqual(S.get_concept(self.db, c["id"])["understanding"], 2)
        with self.assertRaises(ValidationError):
            S.complete_review(self.db, due[0]["id"], {"rating": 4})

    def test_forecast_length(self):
        self.assertEqual(len(S.review_forecast(self.db, 14)), 14)


class SessionSettingsTest(DbTestCase):
    def test_minutes_boundaries(self):
        for bad in (0, 1441, -5):
            with self.assertRaises(ValidationError):
                S.create_session(self.db, {"minutes": bad})
        S.create_session(self.db, {"minutes": 1})
        S.create_session(self.db, {"minutes": 1440})
        with self.assertRaises(ValidationError):
            S.create_session(self.db, {"minutes": 10, "studied_on": "2026-02-30"})
        with self.assertRaises(ValidationError):
            S.create_session(self.db, {"minutes": 10, "book_id": 999})

    def test_settings(self):
        s = S.update_settings(self.db, {"exam_date": "2027-04-19", "b_fields": "B-NW,B-DB"})
        self.assertEqual(s["b_fields"], "B-SEC,B-NW,B-DB")  # 必須分野は自動で含める
        with self.assertRaises(ValidationError):
            S.update_settings(self.db, {"unknown": 1})
        with self.assertRaises(ValidationError):
            S.update_settings(self.db, {"theme": "pink"})
        with self.assertRaises(ValidationError):
            S.update_settings(self.db, {"exam_date": "2027/04/19"})


if __name__ == "__main__":
    unittest.main()
