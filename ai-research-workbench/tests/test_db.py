"""永続化層: 入力検証(正常系・異常系・境界値)、論理削除・復元、再起動後の状態復元。"""
import os
import unittest

from helpers import TempDir, make_project, new_db
from workbench.db import Database, NotFound, ValidationError, validate_date, validate_url


class ValidatorTests(unittest.TestCase):
    def test_dates(self):
        for ok in ("2024", "2024-02", "2024-02-29", "1000-01-01", "2999-12-31"):
            self.assertIsNone(validate_date(ok), ok)
        for ng in ("2023-02-29", "2024-13", "2024-00", "24-01-01", "2024/01/01", "0999", "3000", "2024-1-1", "abcd"):
            self.assertIsNotNone(validate_date(ng), ng)

    def test_urls(self):
        self.assertIsNone(validate_url("https://example.com/a?b=c"))
        self.assertIsNone(validate_url("http://localhost:8000/"))
        for ng in ("ftp://example.com", "example.com", "https://", "https://exa mple.com", "javascript:alert(1)"):
            self.assertIsNotNone(validate_url(ng), ng)


class CrudTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TempDir()
        self.dir = self.tmp.__enter__()
        self.db = new_db(self.dir)
        self.p = make_project(self.db)

    def tearDown(self):
        self.db.close()
        self.tmp.__exit__(None, None, None)

    def test_required_title(self):
        with self.assertRaises(ValidationError) as cm:
            self.db.create("projects", {"title": "   "})
        self.assertIn("title", cm.exception.errors)

    def test_title_length_boundary(self):
        self.db.create("projects", {"title": "あ" * 200})
        with self.assertRaises(ValidationError):
            self.db.create("projects", {"title": "あ" * 201})

    def test_enum_and_defaults(self):
        q = self.db.create("questions", {"text": "問い"}, self.p["id"])
        self.assertEqual(q["level"], "主RQ")
        self.assertEqual(q["status"], "未着手")
        with self.assertRaises(ValidationError):
            self.db.create("questions", {"text": "問い", "level": "第3RQ"}, self.p["id"])

    def test_int_boundaries(self):
        pid = self.p["id"]
        for v in (0, 100):
            self.db.create("hypotheses", {"statement": "H", "confidence": v}, pid)
        for v in (-1, 101, "abc", True):
            with self.assertRaises(ValidationError, msg=str(v)):
                self.db.create("hypotheses", {"statement": "H", "confidence": v}, pid)

    def test_unknown_keys_and_control_chars(self):
        q = self.db.create("questions", {"text": "a\x00b\x07c\n改行", "id": 999, "created_at": "x"}, self.p["id"])
        self.assertNotEqual(q["id"], 999)
        self.assertEqual(q["text"], "abc\n改行")

    def test_ref_must_be_same_project(self):
        other = make_project(self.db, title="別テーマ")
        s = self.db.create("sources", {"title": "S"}, other["id"])
        with self.assertRaises(ValidationError) as cm:
            self.db.create("evidence", {"content": "E", "kind": "事実", "source_id": s["id"]}, self.p["id"])
        self.assertIn("source_id", cm.exception.errors)

    def test_self_reference_rejected(self):
        h = self.db.create("hypotheses", {"statement": "H"}, self.p["id"])
        with self.assertRaises(ValidationError):
            self.db.update("hypotheses", h["id"], {"parent_id": h["id"]})

    def test_links_validation(self):
        pid = self.p["id"]
        e = self.db.create("evidence", {"content": "E", "kind": "事実"}, pid)
        c = self.db.create("claims", {"text": "C", "kind": "解釈"}, pid)
        self.db.create("links", {"evidence_id": e["id"], "target_type": "claim", "target_id": c["id"]}, pid)
        with self.assertRaises(ValidationError):  # 重複
            self.db.create("links", {"evidence_id": e["id"], "target_type": "claim", "target_id": c["id"]}, pid)
        with self.assertRaises(ValidationError):  # 存在しない対象
            self.db.create("links", {"evidence_id": e["id"], "target_type": "claim", "target_id": 9999}, pid)
        with self.assertRaises(ValidationError):  # 必須欠落
            self.db.create("links", {"evidence_id": e["id"]}, pid)

    def test_scoped_entity_requires_project(self):
        with self.assertRaises(ValidationError):
            self.db.create("questions", {"text": "Q"}, 9999)

    def test_partial_update_cannot_clear_required(self):
        q = self.db.create("questions", {"text": "Q"}, self.p["id"])
        with self.assertRaises(ValidationError):
            self.db.update("questions", q["id"], {"text": ""})
        self.assertEqual(self.db.update("questions", q["id"], {"status": "回答済"})["status"], "回答済")

    def test_soft_delete_and_restore(self):
        pid = self.p["id"]
        q = self.db.create("questions", {"text": "Q"}, pid)
        self.db.soft_delete("questions", q["id"])
        self.assertEqual(self.db.list("questions", pid), [])
        self.assertEqual(len(self.db.trash(pid)), 1)
        with self.assertRaises(NotFound):
            self.db.get("questions", q["id"])
        self.db.restore("questions", q["id"])
        self.assertEqual(len(self.db.list("questions", pid)), 1)

    def test_restore_child_of_deleted_project_is_blocked(self):
        pid = self.p["id"]
        q = self.db.create("questions", {"text": "Q"}, pid)
        self.db.soft_delete("questions", q["id"])
        self.db.soft_delete("projects", pid)
        with self.assertRaises(ValidationError):
            self.db.restore("questions", q["id"])
        self.db.restore("projects", pid)
        self.db.restore("questions", q["id"])

    def test_unknown_entity(self):
        with self.assertRaises(NotFound):
            self.db.list("users")


class PersistenceTests(unittest.TestCase):
    def test_reopen_keeps_data(self):
        with TempDir() as d:
            path = os.path.join(d, "p.db")
            db = Database(path)
            p = db.create("projects", {"title": "再起動テスト"})
            db.create("claims", {"text": "主張", "kind": "事実"}, p["id"])
            db.soft_delete("projects", db.create("projects", {"title": "削除済"})["id"])
            db.close()
            db2 = Database(path)
            titles = [x["title"] for x in db2.list("projects")]
            self.assertEqual(titles, ["再起動テスト"])
            self.assertEqual(db2.list("claims", p["id"])[0]["text"], "主張")
            self.assertEqual(len(db2.trash()), 1)
            db2.close()


if __name__ == "__main__":
    unittest.main()
