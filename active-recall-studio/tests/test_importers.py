import json
import unittest

from ars import importers
from ars.importers import ImportFormatError
from tests.helpers import SAMPLES

MD = """# 分野: IT

## Q: コードを含む問題
形式: 誤りの指摘
タグ: Python, テスト
難易度: 3
前提知識: 関数, 引数

### 問題
次のコードの誤りは?

```python
### これはコード内のコメントで見出しではない
def f(x=[]):
    return x
```

### 模範解答
既定値の共有。

### 重要な要素
- 既定値は定義時に評価
- 呼び出し間で
  共有される

### 未知の見出し
無視される

## 2問目
- 形式: definition
- 分野: 英語

### 問題
p2
### 模範解答
a2
"""


class MarkdownTest(unittest.TestCase):
    def test_parse(self):
        res = importers.analyze("md", MD)
        self.assertEqual(len(res), 2)
        first, second = res[0], res[1]
        self.assertEqual(first["errors"], [])
        d = first["data"]
        self.assertEqual(d["title"], "コードを含む問題")
        self.assertEqual(d["domain"], "IT")
        self.assertEqual(d["qtype"], "error_spotting")
        self.assertIn("### これはコード内のコメント", d["prompt"])
        self.assertEqual(d["key_points"], ["既定値は定義時に評価", "呼び出し間で 共有される"])
        self.assertEqual(d["prerequisites"], ["関数", "引数"])
        self.assertTrue(any("未知の見出し" in w for w in first["warnings"]))
        self.assertEqual(first["line"], 3)
        self.assertEqual(second["data"]["domain"], "英語")
        self.assertEqual(second["data"]["qtype"], "definition")

    def test_no_questions(self):
        with self.assertRaises(ImportFormatError):
            importers.parse("md", "# 見出しだけ\n本文")

    def test_figure_fence_stripped(self):
        text = "## t\n形式: 図の説明\n分野: x\n### 問題\np\n### 図\n```text\nA --> B\n```\n### 模範解答\na\n"
        d = importers.analyze("md", text)[0]["data"]
        self.assertEqual(d["figure_text"], "A --> B")


class CsvJsonTest(unittest.TestCase):
    CSV = "分野,形式,タイトル,問題,模範解答,重要な要素,難易度\nIT,用語の定義,t1,p1,a1,k1|k2,2\nIT,unknown,t2,p2,a2,,9\n\n"

    def test_csv(self):
        res = importers.analyze("csv", self.CSV)
        self.assertEqual(len(res), 2)
        self.assertEqual(res[0]["errors"], [])
        self.assertEqual(res[0]["data"]["key_points"], ["k1", "k2"])
        self.assertEqual(res[0]["line"], 2)
        self.assertEqual(len(res[1]["errors"]), 2)

    def test_csv_cp932_and_bom(self):
        raw = self.CSV.encode("cp932")
        self.assertEqual(importers.decode_bytes(raw), self.CSV)
        self.assertEqual(importers.decode_bytes(b"\xef\xbb\xbf" + self.CSV.encode()), self.CSV)

    def test_tsv(self):
        res = importers.analyze("csv", self.CSV.replace(",", "\t"))
        self.assertEqual(res[0]["data"]["title"], "t1")

    def test_csv_no_known_header(self):
        with self.assertRaises(ImportFormatError):
            importers.parse("csv", "a,b,c\n1,2,3\n")

    def test_default_domain(self):
        res = importers.analyze("csv", "形式,タイトル,問題,模範解答\n用語の定義,t,p,a\n", default_domain="物理")
        self.assertEqual(res[0]["data"]["domain"], "物理")

    def test_json_variants(self):
        one = {"domain": "d", "qtype": "definition", "title": "t", "prompt": "p", "model_answer": "a"}
        for text in (json.dumps([one]), json.dumps({"questions": [one]}), json.dumps(one)):
            self.assertEqual(importers.analyze("json", text)[0]["errors"], [])
        for bad in ("{", "[1, 2]", '"x"'):
            with self.assertRaises(ImportFormatError):
                importers.parse("json", bad)

    def test_unknown_format_and_size(self):
        with self.assertRaises(ImportFormatError):
            importers.parse("xml", "<a/>")
        with self.assertRaises(ImportFormatError):
            importers.parse("json", " " * (importers.MAX_IMPORT_BYTES + 1))


class RoundTripTest(unittest.TestCase):
    """全サンプルを各形式で書き出し → 再取込して内容が一致することを確認."""

    FIELDS = ["domain", "qtype", "title", "prompt", "figure_text", "model_answer", "key_points", "misconceptions", "related",
              "concept", "prerequisites", "tags", "difficulty", "answer_value", "tolerance", "unit", "source"]

    def test_roundtrip(self):
        items = [dict(q, domain_name=q["domain"]) for q in SAMPLES]
        expected = [importers.analyze("json", json.dumps([q]))[0]["data"] for q in SAMPLES]
        for fmt, fn in (("json", importers.export_json), ("csv", importers.export_csv), ("md", importers.export_markdown)):
            text = fn(items)
            res = importers.analyze(fmt, text.lstrip("\ufeff"))
            self.assertEqual(len(res), len(SAMPLES), fmt)
            for r, e in zip(res, expected):
                self.assertEqual(r["errors"], [], (fmt, r["data"]["title"]))
                for f in self.FIELDS:
                    self.assertEqual(r["data"][f], e[f], (fmt, e["title"], f))


if __name__ == "__main__":
    unittest.main()
