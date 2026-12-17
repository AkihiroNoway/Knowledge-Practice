import io
import json
import os
import shutil
import sqlite3
import tempfile
import unittest
import zipfile
from xml.dom import minidom

from helpers import AppTestCase
from eqs.export_service import build_export, unique_path
from eqs.exporters import csv_io, split_code_blocks
from eqs.repository import ValidationError
from eqs.server import SAMPLE_PATH, App

try:
    import docx  # python-docx(テスト時の検証専用。アプリ本体は不使用)
except ImportError:  # pragma: no cover
    docx = None
try:
    import openpyxl
except ImportError:  # pragma: no cover
    openpyxl = None


def _read(path):
    with open(path, "rb") as f:
        return f.read()


class ExportTest(AppTestCase):
    def setUp(self):
        super().setUp()
        self.q1 = self.make(stem="<script>alert(1)</script> のうち正しいものはどれか。")
        self.q2 = self.make(exam="PYB", code="3", stem="出力はどれか。\n\n```python\nprint('a' * 2)\n```",
                            choices=[{"label": "A", "text": "=SUM(1,2)", "is_correct": True, "rationale": "正しい。"},
                                     {"label": "B", "text": "aa?", "is_correct": False, "rationale": "誤り。"}])

    def export(self, fmt, **kw):
        req = {"format": fmt, "scope": "ids", "ids": [self.q1["id"], self.q2["id"]], "title": "テスト/問題集", **kw}
        return build_export(self.repo, req, self.app.export_dir)

    def test_html_escapes_and_code(self):
        name, ctype, data = self.export("html")
        s = data.decode("utf-8")
        self.assertNotIn("<script>alert", s)
        self.assertIn("&lt;script&gt;", s)
        self.assertIn("<pre><code>print(&#x27;a&#x27; * 2)</code></pre>", s)
        self.assertIn("解答・解説", s)
        _, _, d2 = self.export("html", include_answers=False)
        self.assertNotIn("解答・解説", d2.decode("utf-8"))
        self.assertNotIn("/", name)

    def test_export_never_overwrites(self):
        n1, _, _ = self.export("csv")
        n2, _, _ = self.export("csv")
        self.assertNotEqual(n1, n2)
        self.assertTrue(os.path.exists(os.path.join(self.app.export_dir, n1)))
        self.assertTrue(os.path.exists(os.path.join(self.app.export_dir, n2)))
        p = unique_path(self.app.export_dir, n1)
        self.assertNotEqual(os.path.basename(p), n1)

    def test_csv_roundtrip_and_injection_guard(self):
        _, _, data = self.export("csv")
        text = data.decode("utf-8")
        self.assertTrue(text.startswith("\ufeff"))
        self.assertIn("'=SUM(1,2)", text)
        items, errors = csv_io.parse_questions(text)
        self.assertEqual(errors, [])
        self.assertEqual(items[1]["choices"][0]["text"], "=SUM(1,2)")  # 取込時に保護記号を除去
        self.assertEqual(items[1]["stem"], self.q2["stem"])
        self.assertTrue(items[1]["choices"][0]["is_correct"])
        # 別環境へ取込 → 同じ内容になる
        tmp = tempfile.mkdtemp()
        try:
            other = App(tmp)
            r = other.backups.import_question_dicts(items)
            self.assertEqual(r["created"], 2, r)
            q = other.repo.get_by_public_id(self.q2["public_id"])
            self.assertEqual(q["choices"], self.q2["choices"])
            self.assertEqual(q["syllabus_item_id"], other.db.one(
                "SELECT id FROM syllabus_items WHERE exam_code='PYB' AND code='3'")["id"])
            r2 = other.backups.import_question_dicts(items)  # 再取込は上書きせずスキップ
            self.assertEqual(r2["created"], 0)
            self.assertEqual(len(r2["skipped"]), 2)
            other.db.close()
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_csv_parse_errors(self):
        text = "public_id,exam_code,stem,choice1_label,choice1_text,correct_label,estimated_difficulty\n,IP,x,ア,y,イ,9\n"
        items, errors = csv_io.parse_questions(text)
        self.assertEqual(len(errors), 2)
        self.assertEqual(csv_io.parse_questions("")[1], ["CSV にヘッダ行がありません。"])

    def test_docx_structure(self):
        _, ctype, data = self.export("docx")
        z = zipfile.ZipFile(io.BytesIO(data))
        for part in ("word/document.xml", "word/styles.xml", "[Content_Types].xml", "word/footer1.xml"):
            minidom.parseString(z.read(part))  # 整形式 XML
        styles = z.read("word/styles.xml").decode()
        self.assertIn('w:ascii="Meiryo UI"', styles)
        self.assertIn('w:ascii="Cascadia Code"', styles)
        h1 = styles.split('w:styleId="Heading1"')[1].split("</w:style>")[0]
        self.assertIn("<w:pageBreakBefore/>", h1)
        if docx:
            d = docx.Document(io.BytesIO(data))
            heads = [p.text for p in d.paragraphs if p.style.name.lower() == "heading 1"]
            self.assertEqual(heads, ["問題", "解答一覧", "解説"])
            code = [p.text for p in d.paragraphs if p.style.name == "Code"]
            self.assertIn("print('a' * 2)", code)

    def test_xlsx_structure(self):
        _, _, data = self.export("xlsx")
        z = zipfile.ZipFile(io.BytesIO(data))
        for n in z.namelist():
            if n.endswith(".xml") or n.endswith(".rels"):
                minidom.parseString(z.read(n))
        if openpyxl:
            wb = openpyxl.load_workbook(io.BytesIO(data))
            self.assertEqual(wb.sheetnames, ["問題一覧", "選択肢", "出題履歴", "品質チェック"])
            ws = wb["問題一覧"]
            self.assertEqual(ws["A1"].value, "問題ID")
            self.assertEqual(ws["A2"].value, self.q1["public_id"])
            self.assertEqual(ws["J2"].value, 2)
            self.assertEqual(wb["選択肢"]["C6"].value, "=SUM(1,2)")  # 数式ではなく文字列
            self.assertEqual(wb["選択肢"]["C6"].data_type, "s")

    def test_mock_scope_and_errors(self):
        m = self.repo.save_mock_exam("模擬1", "IP", 30, [self.q1["id"]], {}, {})
        name, _, data = build_export(self.repo, {"format": "html", "scope": "mock", "mock_exam_id": m["id"]})
        self.assertIn("制限時間 30 分", data.decode())
        with self.assertRaises(ValidationError):
            build_export(self.repo, {"format": "pdf", "scope": "ids", "ids": [self.q1["id"]]})
        with self.assertRaises(ValidationError):
            build_export(self.repo, {"format": "csv", "scope": "filter", "filter": {"exam": "AP"}})

    def test_split_code_blocks(self):
        self.assertEqual(split_code_blocks("a\n```py\nx=1\n```\nb"), [("text", "a"), ("code", "x=1"), ("text", "b")])


class BackupTest(AppTestCase):
    def test_backup_restore_roundtrip(self):
        q = self.make()
        b = self.app.backups.create("t")
        self.repo.update_question(q["id"], {"stem": "変更後の問題文はどれか。"})
        self.make(stem="追加した問題はどれか。")
        r = self.app.backups.restore(b["name"])
        self.assertEqual(self.repo.get_question(q["id"])["stem"], q["stem"])
        self.assertEqual(len(self.repo.all_questions()), 1)
        # 退避バックアップから復元すれば元に戻せる
        self.app.backups.restore(r["safety_backup"])
        self.assertEqual(len(self.repo.all_questions()), 2)

    def test_backup_names_unique_and_safe(self):
        a = self.app.backups.create("x")
        b = self.app.backups.create("x")
        self.assertNotEqual(a["name"], b["name"])
        for bad in ("../studio.db", "/etc/passwd", "a/b.db", "x.txt", ""):
            with self.assertRaises(ValidationError):
                self.app.backups.restore(bad)

    def test_upload_validation(self):
        with self.assertRaises(ValidationError):
            self.app.backups.restore_uploaded(b"not a database")
        p = os.path.join(self.tmp, "other.db")
        con = sqlite3.connect(p)
        con.execute("CREATE TABLE foo(x)")
        con.commit()
        con.close()
        with self.assertRaises(ValidationError):
            self.app.backups.restore_uploaded(_read(p))
        before = len(self.app.backups.list())
        self.make()
        good = self.app.backups.create("g")
        r = self.app.backups.restore_uploaded(_read(os.path.join(self.app.backups.dir, good["name"])))
        self.assertIn("safety_backup", r)
        self.assertGreater(len(self.app.backups.list()), before)

    def test_persistence_after_restart(self):
        q = self.make()
        self.repo.update_settings({"min_sample_size": "7"})
        self.app.db.close()
        app2 = App(self.tmp)
        self.assertEqual(app2.repo.get_question(q["id"])["stem"], q["stem"])
        self.assertEqual(app2.repo.settings()["min_sample_size"], "7")
        self.assertEqual(len(app2.repo.syllabus("IP")), 23)  # マスタは重複投入されない
        self.app = app2
        self.repo = app2.repo

    def test_samples_load_and_remove_keep_real(self):
        real = self.make(stem="実データの問題はどれか。")
        r = self.app.backups.load_samples(SAMPLE_PATH)
        self.assertEqual(r["created"], 24)
        self.assertEqual(r["errors"], [])
        again = self.app.backups.load_samples(SAMPLE_PATH)
        self.assertEqual(again["created"], 0)
        st = {q["public_id"]: q["review_status"] for q in self.repo.all_questions()}
        self.assertEqual(st["SMP-IP-000006"], "draft")
        self.assertEqual(st["SMP-IP-000001"], "approved")
        # 実データの模擬試験で使われたサンプルは残す
        smp = self.repo.get_by_public_id("SMP-AP-000001")
        self.repo.save_mock_exam("real", "AP", 10, [smp["id"]], {}, {}, is_sample=False)
        rm = self.app.backups.remove_samples()
        self.assertEqual(rm["blocked"], ["SMP-AP-000001"])
        left = [q["public_id"] for q in self.repo.all_questions()]
        self.assertIn(real["public_id"], left)
        self.assertEqual(len(left), 2)

    def test_json_export_import(self):
        self.make()
        payload = json.loads(json.dumps(self.app.backups.export_json(), default=str))
        self.assertEqual(payload["format"], "eqs-backup")
        tmp = tempfile.mkdtemp()
        try:
            other = App(tmp)
            r = other.backups.import_questions_json(payload)
            self.assertEqual(r["created"], 1)
            with self.assertRaises(ValidationError):
                other.backups.import_questions_json({"foo": 1})
            other.db.close()
        finally:
            shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
