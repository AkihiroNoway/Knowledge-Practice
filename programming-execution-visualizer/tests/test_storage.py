"""利用者データの保存・検証・エクスポート/インポート・バックアップ/復元・再起動後の復元のテスト。"""
import json
import os
import shutil
import tempfile
import unittest

from pev.storage import UserStore, ValidationError, empty_data, validate


class TestStorage(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="pev-test-")
        self.store = UserStore(self.dir)

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_save_update_and_persist_after_restart(self):
        s = self.store.save_snippet({"title": "テスト", "code": "x = 1\n", "stdin": "a"})
        self.assertTrue(s["id"].startswith("u-"))
        self.assertEqual(s["origin"], "user")
        self.store.save_snippet({"id": s["id"], "title": "変更後", "code": "x = 2\n"})
        self.store.record_progress("q-range-sum", "correct", "10")
        restarted = UserStore(self.dir)  # 再起動を想定して読み直す
        data = restarted.snapshot()
        self.assertEqual(len(data["snippets"]), 1)
        self.assertEqual(data["snippets"][0]["title"], "変更後")
        self.assertEqual(data["snippets"][0]["code"], "x = 2\n")
        self.assertEqual(data["progress"]["q-range-sum"]["status"], "correct")

    def test_input_validation(self):
        with self.assertRaises(ValidationError):
            self.store.save_snippet({"title": "x" * 101, "code": ""})
        with self.assertRaises(ValidationError):
            self.store.save_snippet({"title": "t", "code": "x" * 20001})
        with self.assertRaises(ValidationError):
            self.store.save_snippet({"id": "../../etc", "title": "t", "code": ""})
        with self.assertRaises(ValidationError):
            self.store.record_progress("q1", "unknown")
        with self.assertRaises(ValidationError):
            self.store.record_progress("bad id!", "correct")
        # 境界値: ちょうど上限は保存できる
        s = self.store.save_snippet({"title": "x" * 100, "code": "y" * 20000})
        self.assertEqual(len(s["title"]), 100)

    def test_viewed_does_not_override_result(self):
        self.store.record_progress("q1", "incorrect")
        self.store.record_progress("q1", "viewed")
        p = self.store.snapshot()["progress"]["q1"]
        self.assertEqual((p["status"], p["attempts"]), ("incorrect", 1))

    def test_delete_creates_backup(self):
        s = self.store.save_snippet({"title": "消す", "code": "x = 1\n"})
        self.assertTrue(self.store.delete_snippet(s["id"]))
        self.assertFalse(self.store.delete_snippet(s["id"]))
        backups = self.store.list_backups()
        self.assertEqual(len(backups), 1)
        self.assertIn("before-delete", backups[0]["name"])
        self.store.restore_backup(backups[0]["name"])
        self.assertEqual(len(self.store.snapshot()["snippets"]), 1)

    def test_export_import_merge_and_replace(self):
        a = self.store.save_snippet({"title": "A", "code": "a = 1\n"})
        exported = self.store.export()
        self.assertEqual(exported["schema"], "pev-userdata")
        other_dir = tempfile.mkdtemp(prefix="pev-test-")
        try:
            other = UserStore(other_dir)
            other.save_snippet({"title": "B", "code": "b = 1\n"})
            res = other.import_data(json.loads(json.dumps(exported)), "merge")
            self.assertEqual(res["snippets"], 2)
            self.assertTrue(res["backup"].startswith("userdata-"))
            res = other.import_data(exported, "replace")
            self.assertEqual(res["snippets"], 1)
            self.assertEqual(other.snapshot()["snippets"][0]["id"], a["id"])
        finally:
            shutil.rmtree(other_dir, ignore_errors=True)

    def test_invalid_import_is_rejected_without_changes(self):
        self.store.save_snippet({"title": "keep", "code": "k = 1\n"})
        before = self.store.snapshot()
        bad_inputs = [
            None, [], {"schema": "other", "version": 1},
            {"schema": "pev-userdata", "version": 99},
            {"schema": "pev-userdata", "version": 1, "snippets": "x"},
            {"schema": "pev-userdata", "version": 1, "snippets": [{"id": "a", "title": "t", "code": "", "language": "ruby"}]},
            {"schema": "pev-userdata", "version": 1, "snippets": [{"id": "a", "title": "t", "code": ""}, {"id": "a", "title": "t", "code": ""}]},
            {"schema": "pev-userdata", "version": 1, "progress": {"q": {"status": "hacked"}}},
        ]
        for bad in bad_inputs:
            with self.subTest(bad=bad):
                with self.assertRaises(ValidationError):
                    self.store.import_data(bad, "replace")
        self.assertEqual(self.store.snapshot(), before)
        with self.assertRaises(ValidationError):
            self.store.import_data(empty_data(), "overwrite")

    def test_corrupted_file_is_preserved_and_app_starts(self):
        with open(os.path.join(self.dir, "userdata.json"), "w", encoding="utf-8") as fp:
            fp.write("{broken")
        store = UserStore(self.dir)
        self.assertEqual(store.snapshot()["snippets"], [])
        self.assertTrue(any(n.startswith("userdata.json.broken-") for n in os.listdir(self.dir)))

    def test_restore_rejects_bad_names(self):
        for name in ("../userdata.json", "x.json", "", "userdata-20240101-000000-000000.json"):
            with self.assertRaises(ValidationError):
                self.store.restore_backup(name)

    def test_backup_rotation(self):
        for _ in range(35):
            self.store.create_backup("manual")
        self.assertEqual(len(self.store.list_backups()), 30)

    def test_validate_normalizes_origin(self):
        data = validate({"schema": "pev-userdata", "version": 1,
                         "snippets": [{"id": "x1", "title": "t", "code": "c", "origin": "sample"}]})
        self.assertEqual(data["snippets"][0]["origin"], "user")

    def test_bundled_sample_userdata_is_importable(self):
        path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "sample-data",
                            "sample-userdata.json")
        with open(path, encoding="utf-8") as fp:
            res = self.store.import_data(json.load(fp), "merge")
        self.assertEqual(res["snippets"], 2)
        titles = [s["title"] for s in self.store.snapshot()["snippets"]]
        self.assertTrue(all(t.startswith("【サンプル】") for t in titles))


if __name__ == "__main__":
    unittest.main()
