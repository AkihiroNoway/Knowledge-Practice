import json
import unittest

from apls import backup as B
from apls import services as S
from apls.db import USER_TABLES
from apls.validation import Conflict, NotFound, ValidationError

from .helpers import SAMPLE, DbTestCase


def snapshot(db):
    return {t: db.query(f"SELECT * FROM {t} ORDER BY 1, 2") for t in USER_TABLES}


class ExportImportTest(DbTestCase):
    def test_roundtrip(self):
        B.load_sample(self.db, SAMPLE)
        before = snapshot(self.db)
        data = json.loads(json.dumps(B.export_data(self.db)))
        S.create_concept(self.db, {"name": "後から追加", "syllabus_id": "C1-1"})
        res = B.import_data(self.db, data, self.backups)
        self.assertEqual(snapshot(self.db), before)
        self.assertTrue((self.backups / res["backup"]).exists())

    def test_invalid_import_keeps_data(self):
        S.create_concept(self.db, {"name": "実データ", "syllabus_id": "C1-1"})
        before = snapshot(self.db)
        bad = [
            [], {"app": "other"}, {"app": B.APP_ID, "format_version": 99, "tables": {}},
            {"app": B.APP_ID, "format_version": 1, "tables": {"evil": []}},
            {"app": B.APP_ID, "format_version": 1, "tables": {"concepts": [{"name": "x", "bogus": 1}]}},
            {"app": B.APP_ID, "format_version": 1, "tables": {"concepts": "x"}},
        ]
        for b in bad:
            with self.assertRaises(ValidationError):
                B.import_data(self.db, b, self.backups)
        # 参照整合性エラー (存在しない概念への前提関係) は巻き戻される
        broken = {"app": B.APP_ID, "format_version": 1, "tables": {"concept_prereqs": [{"concept_id": 1, "prereq_id": 2}]}}
        with self.assertRaises(ValidationError):
            B.import_data(self.db, broken, self.backups)
        self.assertEqual(snapshot(self.db), before)

    def test_export_exclude_sample(self):
        B.load_sample(self.db, SAMPLE)
        S.create_concept(self.db, {"name": "実データ", "syllabus_id": "C1-1"})
        data = B.export_data(self.db, sample="exclude")
        self.assertEqual([c["name"] for c in data["tables"]["concepts"]], ["実データ"])
        self.assertEqual(data["tables"]["attempts"], [])


class BackupRestoreTest(DbTestCase):
    def test_backup_and_restore(self):
        S.create_concept(self.db, {"name": "A", "syllabus_id": "C1-1"})
        b = B.create_backup(self.db, self.backups, "manual")
        S.create_concept(self.db, {"name": "B", "syllabus_id": "C1-1"})
        res = B.restore_backup(self.db, self.backups, b["name"])
        self.assertEqual([c["name"] for c in S.list_concepts(self.db)], ["A"])
        names = [x["name"] for x in B.list_backups(self.backups)]
        self.assertIn(res["backup"], names)  # 復元前の状態も保存されている
        # 復元前バックアップから戻すと B も戻る
        B.restore_backup(self.db, self.backups, res["backup"])
        self.assertEqual(len(S.list_concepts(self.db)), 2)

    def test_restore_rejects_bad_names(self):
        for name in ("../apls.sqlite3", "x.sqlite3", "", None, "apls-20261217-000000-manual.sqlite3"):
            with self.assertRaises((ValidationError, NotFound)):
                B.restore_backup(self.db, self.backups, name)

    def test_restore_rejects_corrupt_file(self):
        self.backups.mkdir(parents=True, exist_ok=True)
        p = self.backups / "apls-20261217-000000-manual.sqlite3"
        p.write_bytes(b"not a database")
        with self.assertRaises(ValidationError):
            B.restore_backup(self.db, self.backups, p.name)
        self.assertEqual(self.db.scalar("SELECT COUNT(*) FROM syllabus_nodes") > 0, True)

    def test_daily_backup_once(self):
        self.assertIsNone(B.daily_backup(self.db, self.backups))  # データなしでは作らない
        S.create_concept(self.db, {"name": "A", "syllabus_id": "C1-1"})
        self.assertIsNotNone(B.daily_backup(self.db, self.backups))
        self.assertIsNone(B.daily_backup(self.db, self.backups))


class SampleTest(DbTestCase):
    def test_load_twice_conflicts(self):
        B.load_sample(self.db, SAMPLE)
        with self.assertRaises(Conflict):
            B.load_sample(self.db, SAMPLE)

    def test_clear_keeps_real_data(self):
        B.load_sample(self.db, SAMPLE)
        sample_concept = S.list_concepts(self.db, sample="only")[0]
        real = S.create_concept(self.db, {"name": "実データ", "syllabus_id": "C1-1", "prereq_ids": [sample_concept["id"]]})
        rq = S.create_question(self.db, {"title": "実問題", "exam_part": "A", "concept_ids": [sample_concept["id"]]})
        S.record_attempt(self.db, rq["id"], {"result": "correct"})
        res = B.clear_sample(self.db, self.backups)
        self.assertTrue((self.backups / res["backup"]).exists())
        self.assertEqual([c["name"] for c in S.list_concepts(self.db)], ["実データ"])
        self.assertEqual(S.get_concept(self.db, real["id"])["prereqs"], [])
        self.assertEqual(len(S.list_questions(self.db)), 1)
        self.assertEqual(self.db.scalar("SELECT COUNT(*) FROM attempts"), 1)
        self.assertEqual(self.db.scalar("SELECT COUNT(*) FROM review_items"), 1)
        for t in ("concepts", "books", "questions", "attempts", "study_sessions", "review_items", "review_logs"):
            self.assertEqual(self.db.scalar(f"SELECT COUNT(*) FROM {t} WHERE is_sample=1"), 0, t)
        self.assertFalse(B.sample_status(self.db)["loaded"])


if __name__ == "__main__":
    unittest.main()
