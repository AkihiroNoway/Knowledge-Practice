"""テスト共通: 一時ディレクトリ上の DB と、固定した「今日」。"""
import shutil
import tempfile
import unittest
from pathlib import Path

from apls import services as S
from apls import validation as V
from apls.db import Database

ROOT = Path(__file__).resolve().parent.parent
SAMPLE = ROOT / "samples" / "sample_data.json"
TODAY = "2026-12-17"


class DbTestCase(unittest.TestCase):
    def setUp(self):
        V.set_today(TODAY)
        self.tmp = tempfile.mkdtemp(prefix="apls-test-")
        self.db = Database(Path(self.tmp) / "t.sqlite3")
        self.backups = Path(self.tmp) / "backups"

    def tearDown(self):
        self.db.close()
        S._node_cache.clear()
        V.set_today(None)
        shutil.rmtree(self.tmp, ignore_errors=True)

    # 便利関数
    def concept(self, name="概念", syllabus_id="C9-2", **kw):
        return S.create_concept(self.db, {"name": name, "syllabus_id": syllabus_id, **kw})

    def question(self, title="問題", exam_part="A", **kw):
        return S.create_question(self.db, {"title": title, "exam_part": exam_part, **kw})
