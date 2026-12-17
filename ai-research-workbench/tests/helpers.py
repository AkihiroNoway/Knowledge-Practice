"""テスト共通の補助関数。"""
import os
import shutil
import sys
import tempfile

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BASE not in sys.path:
    sys.path.insert(0, BASE)

from workbench.db import Database  # noqa: E402

SAMPLES = os.path.join(BASE, "samples", "sample_data.json")
STATIC = os.path.join(BASE, "static")


class TempDir:
    def __enter__(self):
        self.path = tempfile.mkdtemp(prefix="arw-test-")
        return self.path

    def __exit__(self, *exc):
        shutil.rmtree(self.path, ignore_errors=True)


def new_db(tmp):
    return Database(os.path.join(tmp, "test.db"))


def make_project(db, **kw):
    data = {"title": "テストテーマ"}
    data.update(kw)
    return db.create("projects", data)


MINIMAL_PDF = (b"%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 0/Kids[]>>endobj\n"
               b"trailer<</Root 1 0 R>>\n%%EOF\n")
