"""永続化・再起動後の復元・バックアップ・入出力・Excel出力のテスト。"""
import io
import json
import unittest
import zipfile
import xml.etree.ElementTree as ET

from tests.helpers import TempAppCase
from ttm import xlsx
from ttm.exporter import build_workbook
from ttm.store import NotFound, ValidationError

NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}


class PersistenceTests(TempAppCase):
    def test_state_survives_restart(self):
        p = self.project()
        a = self.item(p["id"], "CR", title="再起動前")
        b = self.item(p["id"], "TR")
        self.s.create_link(p["id"], a["id"], b["id"])
        self.s.approval(a["id"], "approve", "承認者")
        self.s.create_baseline(p["id"], "BL1")
        self.reopen()
        self.assertEqual(self.s.get_item(a["id"])["status"], "承認済")
        self.assertEqual(len(self.s.list_links(p["id"])), 1)
        self.assertEqual(len(self.s.list_baselines(p["id"])), 1)
        self.assertGreaterEqual(self.s.count_history(p["id"]), 5)
        # 採番カウンタも再起動後に継続
        self.assertEqual(self.item(p["id"], "CR")["uid"], "TST-CR-002")

    def test_samples_only_on_first_start(self):
        self.assertEqual(len(self.app.ensure_samples()), 2)
        self.reopen()
        self.assertEqual(self.app.ensure_samples(), [])
        self.assertEqual(len(self.s.list_projects()), 2)

    def test_transaction_rollback_on_error(self):
        p = self.project()
        before = self.s.count_history(p["id"])
        with self.assertRaises(ValidationError):
            self.s.create_item(p["id"], {"type": "CR", "title": ""})
        self.assertEqual(self.s.count_history(p["id"]), before)
        self.assertEqual(self.s.list_items(p["id"]), [])


class BackupTests(TempAppCase):
    def test_backup_and_restore(self):
        p = self.project()
        self.item(p["id"], "CR", title="バックアップ時点")
        bk = self.app.create_backup("manual")
        self.item(p["id"], "CR", title="後から追加")
        self.assertEqual(len(self.s.list_items(p["id"])), 2)
        r = self.app.restore_backup(bk["name"])
        self.assertEqual(len(self.s.list_items(p["id"])), 1)
        names = [b["name"] for b in self.app.list_backups()]
        self.assertIn(r["safety_backup"], names)  # 復元前の状態も保全
        # 復元前の状態へさらに戻せる
        self.app.restore_backup(r["safety_backup"])
        self.assertEqual(len(self.s.list_items(p["id"])), 2)
        # 復元後も書き込み可能
        self.item(p["id"], "CR", title="復元後")
        self.reopen()
        self.assertEqual(len(self.s.list_items(p["id"])), 3)

    def test_restore_rejects_bad_names(self):
        for bad in ["../x.sqlite3", "ttm.sqlite3", "", "ttm-20260101-000000-x.sqlite3/../../a"]:
            with self.subTest(name=bad), self.assertRaises(ValidationError):
                self.app.restore_backup(bad)
        with self.assertRaises(NotFound):
            self.app.restore_backup("ttm-20990101-000000-manual.sqlite3")

    def test_restore_rejects_broken_file(self):
        self.app.backup_dir.mkdir(parents=True, exist_ok=True)
        (self.app.backup_dir / "ttm-20990101-000000-manual.sqlite3").write_bytes(b"not a database")
        p = self.project()
        with self.assertRaises(ValidationError):
            self.app.restore_backup("ttm-20990101-000000-manual.sqlite3")
        self.assertEqual(self.s.get_project(p["id"])["code"], "TST")  # 現データは無傷

    def test_delete_project_requires_code_and_backs_up(self):
        p = self.project()
        with self.assertRaises(ValidationError):
            self.app.delete_project(p["id"], "WRONG")
        self.assertEqual(len(self.s.list_projects()), 1)
        r = self.app.delete_project(p["id"], "tst")
        self.assertEqual(self.s.list_projects(), [])
        self.app.restore_backup(r["safety_backup"])
        self.assertEqual(len(self.s.list_projects()), 1)

    def test_reset_samples_keeps_real_data(self):
        self.app.ensure_samples()
        real = self.project("REAL")
        py = self.s.find_project_by_code("PY")
        self.s.create_item(py["id"], {"type": "CR", "title": "サンプルに追加"})
        r = self.app.reset_samples("tester")
        self.assertEqual(set(r["projects"]), {"PY", "PMO"})
        self.assertIsNotNone(self.s.find_project_by_code("REAL"))
        self.assertEqual(self.s.get_project(real["id"])["name"], "テスト研修")
        py2 = self.s.find_project_by_code("PY")
        self.assertFalse(any(i["title"] == "サンプルに追加" for i in self.s.list_items(py2["id"])))

    def test_reset_samples_refuses_when_code_used_by_real_data(self):
        self.project("PY")
        with self.assertRaises(ValidationError):
            self.app.reset_samples()
        self.assertFalse(self.s.find_project_by_code("PY")["is_sample"])


class ImportExportTests(TempAppCase):
    with_samples = True

    def test_project_roundtrip_with_new_code(self):
        py = self.py()
        self.s.create_baseline(py["id"], "提案版")
        it = self.s.list_items(py["id"])[0]
        self.s.delete_item(it["id"], "tester")
        data = json.loads(json.dumps(self.s.export_project(py["id"])))
        with self.assertRaises(ValidationError):
            self.app.import_json(data, "tester")  # コード重複
        r = self.app.import_json(data, "tester", new_code="PY2")
        p2 = self.s.find_project_by_code("PY2")
        self.assertEqual(r["projects"][0]["code"], "PY2")
        self.assertTrue(p2["is_sample"])  # サンプル区分を保持
        self.assertEqual(len(self.s.list_items(p2["id"], include_deleted=True)), len(self.s.list_items(py["id"], include_deleted=True)))
        self.assertEqual(len(self.s.list_items(p2["id"])), len(self.s.list_items(py["id"])))
        self.assertEqual(len(self.s.list_links(p2["id"], True)), len(self.s.list_links(py["id"], True)))
        self.assertTrue(all(i["uid"].startswith("PY2-") for i in self.s.list_items(p2["id"], True)))
        self.assertGreater(self.s.count_history(p2["id"]), 50)  # 履歴も移行
        bl = self.s.list_baselines(p2["id"])[0]
        snap = self.s.get_baseline(bl["id"])["snapshot"]
        self.assertTrue(all(u.startswith("PY2-") for u in snap["items"]))
        # 取込後も採番が衝突しない
        new = self.s.create_item(p2["id"], {"type": "CR", "title": "追加"})
        self.assertEqual(new["uid"], "PY2-CR-004")

    def test_full_replace(self):
        full = self.app.export_all()
        self.project("EXTRA")
        r = self.app.import_json(full, "tester", mode="replace")
        self.assertEqual({p["code"] for p in self.s.list_projects()}, {"PY", "PMO"})
        self.assertTrue(r["safety_backup"])

    def test_invalid_imports(self):
        with self.assertRaises(ValidationError):
            self.app.import_json({"format": "other"})
        with self.assertRaises(ValidationError):
            self.app.import_json([], "x")
        with self.assertRaises(ValidationError):
            self.app.import_json(self.s.export_project(self.py()["id"]), mode="replace")
        bad = self.s.export_project(self.py()["id"])
        bad["links"].append({"source_uid": "PY-CR-999", "target_uid": "PY-TR-001", "kind": "派生"})
        before = len(self.s.list_projects())
        with self.assertRaises(ValidationError):
            self.app.import_json(bad, new_code="PYX")
        self.assertEqual(len(self.s.list_projects()), before)  # 失敗時は何も残らない


class ExcelTests(TempAppCase):
    with_samples = True

    def test_workbook_structure(self):
        data, name = build_workbook(self.s, self.py()["id"])
        self.assertTrue(name.startswith("SAMPLE_PY_traceability_"))
        z = zipfile.ZipFile(io.BytesIO(data))
        self.assertIsNone(z.testzip())
        wb = ET.fromstring(z.read("xl/workbook.xml"))
        names = [s.get("name") for s in wb.find("m:sheets", NS)]
        self.assertEqual(names, ["概要", "項目一覧", "関連一覧", "対応表_要求×教材", "対応表_教材×演習", "対応表_演習×評価",
                                 "検出結果", "変更影響", "未承認・未対応", "変更履歴"])
        for i in range(1, len(names) + 1):
            ET.fromstring(z.read(f"xl/worksheets/sheet{i}.xml"))  # 整形式 XML であること

    def test_openpyxl_can_read(self):
        try:
            import openpyxl
        except ImportError:
            self.skipTest("openpyxl 未インストールのため省略")
        data, _ = build_workbook(self.s, self.pmo()["id"])
        wb = openpyxl.load_workbook(io.BytesIO(data))
        ws = wb["項目一覧"]
        self.assertEqual(ws["A1"].value, "ID")
        self.assertEqual(ws.max_row - 1, len(self.s.list_items(self.pmo()["id"])))
        self.assertEqual(ws["A1"].font.name, "Meiryo UI")
        m = wb["対応表_要求×教材"]
        marks = {c.value for row in m.iter_rows(min_row=5) for c in row[3:]}
        self.assertTrue({"●", "○"} & marks)
        self.assertIn("サンプルデータ", str([c.value for c in wb["概要"]["B"]]))

    def test_xlsx_escaping_and_sheet_names(self):
        wb = xlsx.Workbook()
        sh = wb.add_sheet("a/b:c*?[x]" * 5)
        self.assertLessEqual(len(sh.name), 31)
        self.assertNotRegex(sh.name, r"[\[\]:*?/\\]")
        sh2 = wb.add_sheet(sh.name)
        self.assertNotEqual(sh.name, sh2.name)
        sh.append(["<script>&\"'", "\x01制御文字", 12, 1.5, True, None])
        z = zipfile.ZipFile(io.BytesIO(wb.to_bytes()))
        ET.fromstring(z.read("xl/worksheets/sheet1.xml"))
        self.assertEqual(xlsx.col_letter(0), "A")
        self.assertEqual(xlsx.col_letter(25), "Z")
        self.assertEqual(xlsx.col_letter(26), "AA")
        self.assertEqual(xlsx.col_letter(701), "ZZ")
        self.assertEqual(xlsx.col_letter(702), "AAA")

    def test_empty_project_export(self):
        p = self.project("EMPTY")
        data, _ = build_workbook(self.s, p["id"])
        self.assertIsNone(zipfile.ZipFile(io.BytesIO(data)).testzip())


if __name__ == "__main__":
    unittest.main()
