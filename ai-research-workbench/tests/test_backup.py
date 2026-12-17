"""バックアップ・復元・エクスポート・インポート・サンプル。"""
import json
import os
import unittest

from helpers import MINIMAL_PDF, SAMPLES, TempDir, make_project, new_db
from workbench import backup as bk
from workbench.db import ValidationError


class BackupTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TempDir()
        self.dir = self.tmp.__enter__()
        self.db = new_db(self.dir)
        self.bdir = os.path.join(self.dir, "backups")
        self.fdir = os.path.join(self.dir, "files")

    def tearDown(self):
        self.db.close()
        self.tmp.__exit__(None, None, None)

    def test_backup_and_restore_roundtrip(self):
        p = make_project(self.db, title="復元前")
        info = bk.create_backup(self.db, self.bdir)
        self.db.update("projects", p["id"], {"title": "変更後"})
        make_project(self.db, title="追加")
        result = bk.restore_backup(self.db, self.bdir, info["name"])
        self.assertEqual([x["title"] for x in self.db.list("projects")], ["復元前"])
        # 復元前の状態が安全バックアップとして残り、それを使って取り消せる
        self.assertTrue(os.path.isfile(os.path.join(self.bdir, result["safety_backup"])))
        bk.restore_backup(self.db, self.bdir, result["safety_backup"])
        self.assertEqual(sorted(x["title"] for x in self.db.list("projects")), ["変更後", "追加"])

    def test_backup_names_are_unique(self):
        names = {bk.create_backup(self.db, self.bdir)["name"] for _ in range(3)}
        self.assertEqual(len(names), 3)
        self.assertEqual(len(bk.list_backups(self.bdir)), 3)

    def test_restore_rejects_bad_input(self):
        os.makedirs(self.bdir, exist_ok=True)
        for name in ("../test.db", "workbench.db", "", None, "workbench_20260101_000000_x.db"):
            with self.assertRaises(ValidationError, msg=str(name)):
                bk.restore_backup(self.db, self.bdir, name)
        broken = os.path.join(self.bdir, "workbench_20260101_000000_broken.db")
        with open(broken, "wb") as fh:
            fh.write(b"not a database" * 100)
        with self.assertRaises(ValidationError):
            bk.restore_backup(self.db, self.bdir, os.path.basename(broken))
        self.assertEqual(len([n for n in os.listdir(self.bdir) if "before-restore" in n]), 0)

    def test_export_import_roundtrip_with_id_remap(self):
        with open(SAMPLES, encoding="utf-8") as fh:
            sample = json.load(fh)
        ids = bk.import_data(self.db, sample, self.fdir)
        self.assertEqual(len(ids), 3)
        exported = bk.export_data(self.db, self.fdir, project_ids=[ids[0]])
        before = self.db.project_bundle(ids[0])
        new_ids = bk.import_data(self.db, json.loads(json.dumps(exported)), self.fdir, force_sample=False)
        after = self.db.project_bundle(new_ids[0])
        for name in ("questions", "hypotheses", "sources", "evidence", "claims", "links", "challenges",
                     "conflicts", "ai_comparisons", "ai_responses", "report_sections"):
            self.assertEqual(len(before[name]), len(after[name]), name)
        self.assertEqual(after["project"]["is_sample"], 0)
        # 新しい主張IDに付け替えられている
        new_claim_ids = {c["id"] for c in after["claims"]}
        for sec in after["report_sections"]:
            for i in [int(x) for x in (sec["claim_ids"] or "").replace(" ", "").split(",") if x]:
                self.assertIn(i, new_claim_ids)
        alt = [h for h in after["hypotheses"] if h["role"] == "対立仮説"][0]
        self.assertIn(alt["parent_id"], {h["id"] for h in after["hypotheses"]})

    def test_export_excludes_samples_when_requested(self):
        make_project(self.db, title="実データ")
        make_project(self.db, title="サンプル", is_sample=1)
        data = bk.export_data(self.db, self.fdir, include_samples=False)
        self.assertEqual([b["project"]["title"] for b in data["projects"]], ["実データ"])

    def test_export_import_with_pdf(self):
        p = make_project(self.db)
        os.makedirs(self.fdir, exist_ok=True)
        fid = "a" * 32
        with open(os.path.join(self.fdir, fid + ".pdf"), "wb") as fh:
            fh.write(MINIMAL_PDF)
        self.db.create("sources", {"title": "PDF", "file_id": fid, "file_name": "x.pdf"}, p["id"])
        data = bk.export_data(self.db, self.fdir, include_files=True)
        self.assertIn(fid, data["files"])
        with TempDir() as other:
            db2 = new_db(other)
            fdir2 = os.path.join(other, "files")
            bk.import_data(db2, data, fdir2)
            with open(os.path.join(fdir2, fid + ".pdf"), "rb") as fh:
                self.assertEqual(fh.read(), MINIMAL_PDF)
            db2.close()

    def test_import_rejects_invalid_and_leaves_no_partial_data(self):
        with self.assertRaises(ValidationError):
            bk.import_data(self.db, {"format": "other"}, self.fdir)
        with self.assertRaises(ValidationError):
            bk.import_data(self.db, {"format": "ai-research-workbench", "version": 99, "projects": []}, self.fdir)
        bad = {"format": "ai-research-workbench", "version": 1, "projects": [
            {"project": {"title": "途中で失敗"}, "questions": [{"id": 1, "text": "Q"}],
             "sources": [{"id": 1, "title": "S", "url": "not-a-url"}]}]}
        with self.assertRaises(ValidationError):
            bk.import_data(self.db, bad, self.fdir)
        self.assertEqual(self.db.list("projects"), [])  # 途中まで作ったテーマはゴミ箱へ
        self.assertEqual(len(self.db.trash()), 1)

    def test_import_never_overwrites_existing(self):
        p = make_project(self.db, title="既存")
        data = {"format": "ai-research-workbench", "version": 1,
                "projects": [{"project": {"id": p["id"], "title": "同じIDの別データ"}}]}
        bk.import_data(self.db, data, self.fdir)
        self.assertEqual(self.db.get("projects", p["id"])["title"], "既存")
        self.assertEqual(len(self.db.list("projects")), 2)


if __name__ == "__main__":
    unittest.main()
