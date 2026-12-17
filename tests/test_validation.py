"""入力検証(Field.clean)の単体テスト: 正常系・異常系・境界値。"""
import unittest

from app.resource import LONGTEXT_MAX, TAG_MAX_COUNT, TAG_MAX_LEN, TEXT_MAX, Field


class FieldCleanTest(unittest.TestCase):
    def test_required(self):
        f = Field("title", "名称", required=True, max_len=200)
        self.assertEqual(f.clean("  abc ")[0], "abc")
        for empty in (None, "", "   "):
            value, err = f.clean(empty)
            self.assertIsNotNone(err, repr(empty))

    def test_text_length_boundary(self):
        f = Field("title", "名称", max_len=200)
        self.assertIsNone(f.clean("あ" * 200)[1])
        self.assertIn("200文字以内", f.clean("あ" * 201)[1])
        g = Field("memo", "メモ")
        self.assertIsNone(g.clean("a" * TEXT_MAX)[1])
        self.assertIsNotNone(g.clean("a" * (TEXT_MAX + 1))[1])

    def test_text_newlines_collapsed(self):
        f = Field("title", "名称")
        self.assertEqual(f.clean("a\nb")[0], "a b")

    def test_longtext_boundary_and_keeps_whitespace(self):
        f = Field("body", "本文", "longtext")
        self.assertIsNone(f.clean("x" * LONGTEXT_MAX)[1])
        self.assertIsNotNone(f.clean("x" * (LONGTEXT_MAX + 1))[1])
        self.assertEqual(f.clean("  インデント\n  保持")[0], "  インデント\n  保持")

    def test_int_range(self):
        f = Field("progress", "進捗", "int", min=0, max=100)
        self.assertEqual(f.clean(0), (0, None))
        self.assertEqual(f.clean(100), (100, None))
        self.assertEqual(f.clean("50"), (50, None))
        self.assertEqual(f.clean(3.0), (3, None))
        for bad in (-1, 101, "abc", 1.5, True, [1]):
            self.assertIsNotNone(f.clean(bad)[1], repr(bad))

    def test_date(self):
        f = Field("d", "日付", "date")
        self.assertEqual(f.clean("2026-02-28"), ("2026-02-28", None))
        self.assertEqual(f.clean("2028-02-29"), ("2028-02-29", None))  # うるう年
        for bad in ("2026-02-29", "2026-13-01", "2026/01/01", "20260101", "1899-12-31", "2201-01-01", 20260101):
            self.assertIsNotNone(f.clean(bad)[1], repr(bad))
        self.assertEqual(f.clean("1900-01-01")[1], None)
        self.assertEqual(f.clean("2200-12-31")[1], None)

    def test_enum(self):
        f = Field("s", "状態", "enum", options=["A", "B"])
        self.assertEqual(f.clean("A"), ("A", None))
        self.assertIsNotNone(f.clean("C")[1])
        self.assertEqual(f.clean("")[0], None)

    def test_tags(self):
        f = Field("tags", "タグ", "tags")
        self.assertEqual(f.clean("Java, 研修、 #AI ,Java")[0], ["Java", "研修", "AI"])
        self.assertEqual(f.clean(["x", " y "])[0], ["x", "y"])
        self.assertEqual(f.clean("")[0], [])
        self.assertIsNone(f.clean(["t"] * 1 + [str(i) for i in range(TAG_MAX_COUNT - 1)])[1])
        self.assertIsNotNone(f.clean([str(i) for i in range(TAG_MAX_COUNT + 1)])[1])
        self.assertIsNone(f.clean(["a" * TAG_MAX_LEN])[1])
        self.assertIsNotNone(f.clean(["a" * (TAG_MAX_LEN + 1)])[1])
        self.assertIsNotNone(f.clean(['a"b'])[1])
        self.assertIsNotNone(f.clean(123)[1])

    def test_bool(self):
        f = Field("p", "ピン", "bool")
        self.assertEqual(f.clean(True)[0], 1)
        self.assertEqual(f.clean("false")[0], 0)
        self.assertEqual(f.clean(None)[0], 0)
        self.assertIsNotNone(f.clean("maybe")[1])

    def test_url(self):
        f = Field("u", "URL", "url")
        for good in ("https://example.com", "file:///c/x", "/home/a", "C:\\docs\\a.md", "~/notes"):
            self.assertIsNone(f.clean(good)[1], good)
        self.assertIsNotNone(f.clean("javascript:alert(1)")[1])


if __name__ == "__main__":
    unittest.main()
