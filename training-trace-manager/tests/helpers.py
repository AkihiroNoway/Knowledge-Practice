"""テスト共通ヘルパー。"""
from __future__ import annotations

import shutil
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from ttm.service import App  # noqa: E402


class TempAppCase(unittest.TestCase):
    """一時ディレクトリに DB を作るテストケース。"""

    with_samples = False

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="ttm-test-"))
        self.db_path = self.tmp / "data" / "ttm.sqlite3"
        self.app = App(self.db_path)
        self.s = self.app.store
        if self.with_samples:
            self.app.ensure_samples()

    def tearDown(self):
        self.app.close()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def reopen(self):
        """アプリの再起動を模擬する。"""
        self.app.close()
        self.app = App(self.db_path)
        self.s = self.app.store

    def project(self, code="TST", **kw):
        data = {"code": code, "name": "テスト研修", "total_minutes": 300, **kw}
        return self.s.create_project(data, "tester")

    def item(self, pid, type_, title="項目", **kw):
        return self.s.create_item(pid, {"type": type_, "title": title, **kw}, "tester")

    def pmo(self):
        return self.s.find_project_by_code("PMO")

    def py(self):
        return self.s.find_project_by_code("PY")
