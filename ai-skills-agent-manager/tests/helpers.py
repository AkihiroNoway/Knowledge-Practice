import io
import os
import shutil
import sys
import tempfile
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

GOOD_SKILL = """---
name: my-skill
description: テスト用のスキル。テストのときに使う。
---

# 見出し

詳細は [参照](references/ref.md) を見る。
"""


def make_zip(entries, compression=zipfile.ZIP_DEFLATED):
    """entries: list of (name, data) or (ZipInfo, data)"""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=compression) as zf:
        for name, data in entries:
            if isinstance(data, str):
                data = data.encode("utf-8")
            zf.writestr(name, data)
    return buf.getvalue()


class TempDirMixin:
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="aisam-test-")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)
