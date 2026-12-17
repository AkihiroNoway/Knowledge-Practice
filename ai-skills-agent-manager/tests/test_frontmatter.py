import unittest

from tests.helpers import ROOT  # noqa: F401
from aisam import frontmatter


class FrontMatterTest(unittest.TestCase):
    def test_basic(self):
        fm = frontmatter.parse("---\nname: a-b\ndescription: \"x: y\"\n---\nbody\n")
        self.assertTrue(fm.present)
        self.assertEqual(fm.data["name"], "a-b")
        self.assertEqual(fm.data["description"], "x: y")
        self.assertEqual(fm.body, "body\n")
        self.assertEqual(fm.body_start_line, 5)
        self.assertEqual(fm.errors, [])

    def test_nested_and_list_and_block(self):
        text = "---\nmetadata:\n  author: me\n  version: \"1.0\"\ntools:\n  - read\n  - search\nflow: [a, b]\ndesc: |\n  line1\n  line2\n---\n"
        fm = frontmatter.parse(text)
        self.assertEqual(fm.data["metadata"], {"author": "me", "version": "1.0"})
        self.assertEqual(fm.data["tools"], ["read", "search"])
        self.assertEqual(fm.data["flow"], ["a", "b"])
        self.assertEqual(fm.data["desc"], "line1\nline2")

    def test_absent(self):
        fm = frontmatter.parse("# title\n")
        self.assertFalse(fm.present)
        self.assertEqual(fm.body, "# title\n")

    def test_unclosed(self):
        fm = frontmatter.parse("---\nname: x\n")
        self.assertFalse(fm.present)
        self.assertTrue(fm.errors)

    def test_duplicate_key_and_bad_line(self):
        fm = frontmatter.parse("---\nname: a\nname: b\nthis is bad\n---\n")
        self.assertEqual(len(fm.errors), 2)

    def test_bom_and_crlf(self):
        fm = frontmatter.parse("\ufeff---\r\nname: x\r\n---\r\nbody")
        self.assertTrue(fm.present)
        self.assertEqual(fm.data["name"], "x")

    def test_dump_roundtrip(self):
        d = {"name": "x", "description": "a: b # c", "metadata": {"k": "v"}, "tools": ["read"]}
        fm = frontmatter.parse(frontmatter.dump(d) + "body")
        self.assertEqual(fm.data, d)


if __name__ == "__main__":
    unittest.main()
