import json
import shutil
import tempfile
from pathlib import Path

from ars.db import connect, init_db

ROOT = Path(__file__).resolve().parent.parent
SAMPLES = json.loads((ROOT / "samples" / "sample_questions.json").read_text(encoding="utf-8"))["questions"]


def base_question(**kw):
    q = {
        "domain": "IT",
        "qtype": "definition",
        "title": "テスト用語",
        "prompt": "テスト用語を定義してください。",
        "model_answer": "テスト用語とは、テストのための用語である。",
        "key_points": ["テストのため", "用語である"],
    }
    q.update(kw)
    return q


class TempDB:
    def __init__(self):
        self.dir = Path(tempfile.mkdtemp(prefix="ars-test-"))
        self.path = self.dir / "ars.sqlite3"
        init_db(self.path)
        self.conn = connect(self.path)

    def close(self):
        self.conn.close()
        shutil.rmtree(self.dir, ignore_errors=True)
