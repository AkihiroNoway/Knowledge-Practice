import os
import shutil
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from eqs.server import App  # noqa: E402


def good_question(exam="IP", syl_id=None, **over):
    q = {
        "exam_code": exam,
        "syllabus_item_id": syl_id,
        "learning_objective": "テスト用の学習目標を説明できる。",
        "stem": "次のうち、テスト用の記述として最も適切なものはどれか。",
        "choices": [
            {"label": "ア", "text": "一つ目の選択肢の説明文です", "is_correct": False, "rationale": "誤り。理由を説明する。"},
            {"label": "イ", "text": "二つ目の選択肢であり正答となる文", "is_correct": True, "rationale": "正しい。根拠を説明する。"},
            {"label": "ウ", "text": "三つ目は別の観点からの記述", "is_correct": False, "rationale": "誤り。別の理由。"},
            {"label": "エ", "text": "四つ目は無関係な内容を述べる", "is_correct": False, "rationale": "誤り。無関係である。"},
        ],
        "explanation": "正解はイである。理由を説明する。",
        "estimated_difficulty": 2,
        "prerequisites": "基礎用語",
        "author": "テスト作問者",
        "originality_basis": "IPA 試験要綱 出題範囲に基づく",
        "originality_declared": True,
    }
    q.update(over)
    return q


class AppTestCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="eqs-test-")
        self.app = App(self.tmp)
        self.repo = self.app.repo

    def tearDown(self):
        try:
            self.app.db.close()
        except Exception:
            pass
        shutil.rmtree(self.tmp, ignore_errors=True)

    def syl(self, exam="IP", code="11"):
        return self.app.db.one("SELECT id FROM syllabus_items WHERE exam_code=? AND code=?", (exam, code))["id"]

    def make(self, exam="IP", code="11", sample=False, **over):
        return self.repo.create_question(good_question(exam, self.syl(exam, code), **over), is_sample=sample)
