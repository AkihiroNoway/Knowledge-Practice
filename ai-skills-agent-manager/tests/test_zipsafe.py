import io
import unittest
import zipfile

from tests.helpers import GOOD_SKILL, make_zip
from aisam.zipsafe import Limits, analyze_zip, build_zip, normalize_member_path


def codes(rep, level="error"):
    return [i.code for i in rep.issues if i.level == level]


class ZipSafeTest(unittest.TestCase):
    def test_normal_and_strip_root(self):
        data = make_zip([("my-skill/SKILL.md", GOOD_SKILL), ("my-skill/references/ref.md", "x")])
        rep = analyze_zip(data)
        self.assertTrue(rep.ok)
        self.assertEqual(rep.stripped_root, "my-skill")
        self.assertEqual(sorted(rep.files), ["SKILL.md", "references/ref.md"])

    def test_no_strip_when_multiple_roots(self):
        rep = analyze_zip(make_zip([("SKILL.md", GOOD_SKILL), ("a/b.md", "x")]))
        self.assertEqual(rep.stripped_root, "")

    def test_path_traversal_rejected(self):
        for bad in ["../evil.md", "a/../../evil.md", "/etc/passwd", "C:/x.md", "a\\b.md", "a/\x01.md"]:
            rep = analyze_zip(make_zip([("SKILL.md", "x"), (bad, "y")]))
            self.assertFalse(rep.ok, bad)
            self.assertEqual(rep.files, {}, bad)

    def test_symlink_rejected(self):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as zf:
            info = zipfile.ZipInfo("link")
            info.create_system = 3
            info.external_attr = (0o120777 & 0xFFFF) << 16
            zf.writestr(info, "/etc/passwd")
        rep = analyze_zip(buf.getvalue())
        self.assertIn("symlink", codes(rep))

    def test_encrypted_flag_rejected(self):
        data = bytearray(make_zip([("SKILL.md", "x")], compression=zipfile.ZIP_STORED))
        # ローカルヘッダーと中央ディレクトリの汎用フラグに暗号化ビットを立てる
        lh = data.find(b"PK\x03\x04")
        data[lh + 6] |= 1
        cd = data.find(b"PK\x01\x02")
        data[cd + 8] |= 1
        rep = analyze_zip(bytes(data))
        self.assertIn("encrypted", codes(rep))

    def test_zip_bomb_ratio(self):
        rep = analyze_zip(make_zip([("SKILL.md", "x"), ("big.txt", b"0" * (5 * 1024 * 1024))]))
        self.assertIn("suspicious_ratio", codes(rep))

    def test_total_size_limit(self):
        lim = Limits(max_total_uncompressed=1000, max_ratio=1e9)
        rep = analyze_zip(make_zip([("a.md", "x" * 600), ("b.md", "y" * 600)]), lim)
        self.assertIn("total_too_large", codes(rep))

    def test_entry_count_boundary(self):
        lim = Limits(max_entries=3)
        ok = analyze_zip(make_zip([(f"f{i}.md", "x") for i in range(3)]), lim)
        self.assertTrue(ok.ok)
        ng = analyze_zip(make_zip([(f"f{i}.md", "x") for i in range(4)]), lim)
        self.assertIn("too_many_entries", codes(ng))

    def test_zip_size_limit(self):
        rep = analyze_zip(b"0" * 101, Limits(max_zip_bytes=100))
        self.assertIn("zip_too_large", codes(rep))

    def test_duplicate_and_case_conflict(self):
        import warnings
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            dup = analyze_zip(make_zip([("a.md", "1"), ("a.md", "2")]))
        self.assertIn("duplicate", codes(dup))
        case = analyze_zip(make_zip([("A.md", "1"), ("a.md", "2")]))
        self.assertIn("case_conflict", codes(case))

    def test_ignored_os_files(self):
        rep = analyze_zip(make_zip([("SKILL.md", "x"), ("__MACOSX/._SKILL.md", "y"), (".DS_Store", "z")]))
        self.assertTrue(rep.ok)
        self.assertEqual(list(rep.files), ["SKILL.md"])
        self.assertEqual(len(codes(rep, "info")), 2)

    def test_warnings_for_exe_and_nested_zip(self):
        rep = analyze_zip(make_zip([("SKILL.md", "x"), ("tool.exe", "MZ"), ("inner.zip", "PK")]))
        self.assertTrue(rep.ok)
        self.assertEqual(set(codes(rep, "warning")), {"executable", "nested_archive"})

    def test_bad_and_empty(self):
        self.assertIn("bad_zip", codes(analyze_zip(b"not a zip")))
        self.assertIn("empty", codes(analyze_zip(make_zip([]))))

    def test_build_zip_deterministic_and_safe(self):
        a = build_zip({"SKILL.md": "x", "r/a.md": b"y"}, root="s")
        b = build_zip({"r/a.md": b"y", "SKILL.md": "x"}, root="s")
        self.assertEqual(a, b)
        with zipfile.ZipFile(io.BytesIO(a)) as zf:
            self.assertEqual(zf.namelist(), ["s/SKILL.md", "s/r/a.md"])
        with self.assertRaises(ValueError):
            build_zip({"../x": "y"})

    def test_normalize(self):
        self.assertEqual(normalize_member_path("a/./b.md")[0], "a/b.md")
        self.assertIsNotNone(normalize_member_path("..")[1])


if __name__ == "__main__":
    unittest.main()
