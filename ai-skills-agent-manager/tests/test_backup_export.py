import io
import os
import unittest
import zipfile
from datetime import date

from tests.helpers import GOOD_SKILL, TempDirMixin, make_zip
from aisam import backup, exporter
from aisam.platforms import load_profiles
from aisam.sample import load_samples, remove_samples
from aisam.store import Store, StoreError

P = load_profiles()


class BackupTest(TempDirMixin, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self.s = Store(os.path.join(self.tmp, "a.db"))
        self.bdir = os.path.join(self.tmp, "backups")

    def tearDown(self):
        self.s.close()
        super().tearDown()

    def test_roundtrip(self):
        p = self.s.create_package("my-skill", "skill", {"SKILL.md": GOOD_SKILL})
        b = backup.create_backup(self.s, self.bdir, "t")
        self.assertTrue(os.path.isfile(b["path"]))
        self.s.create_package("later", "skill", {"SKILL.md": "x"})
        self.s.delete_package(p["id"], "my-skill")
        with open(b["path"], "rb") as f:
            r = backup.restore_backup(self.s, f.read(), self.bdir)
        self.assertEqual([x["name"] for x in self.s.list_packages()], ["my-skill"])
        self.assertTrue(r["safety_backup"].startswith("aisam-backup-"))
        self.assertEqual(len(backup.list_backups(self.bdir)), 2)
        # 復元前の自動バックアップから「later」を戻せる
        data = backup.read_backup_file(self.bdir, r["safety_backup"])
        backup.restore_backup(self.s, data, self.bdir)
        self.assertEqual([x["name"] for x in self.s.list_packages()], ["later"])

    def test_invalid_backups_rejected_without_change(self):
        self.s.create_package("keep", "skill", {"SKILL.md": "x"})
        for bad in [b"junk", make_zip([("x.txt", "y")]), make_zip([("aisam-backup.json", "{}"), ("aisam.db", b"not sqlite")]),
                    make_zip([("aisam-backup.json", '{"schema_version": 99}'), ("aisam.db", b"x")]), make_zip([("../evil", "x")])]:
            with self.assertRaises(StoreError):
                backup.restore_backup(self.s, bad, self.bdir)
        self.assertEqual([x["name"] for x in self.s.list_packages()], ["keep"])
        self.assertEqual(backup.list_backups(self.bdir), [])  # 検証失敗時は自動バックアップも作らない

    def test_backup_filename_validation(self):
        for bad in ["../x.zip", "x.zip", "aisam-backup-../../a.zip"]:
            with self.assertRaises(StoreError):
                backup.read_backup_file(self.bdir, bad)


class SampleTest(TempDirMixin, unittest.TestCase):
    def test_load_and_remove_samples_keeps_real_data(self):
        s = Store(os.path.join(self.tmp, "a.db"))
        try:
            s.create_package("real-one", "skill", {"SKILL.md": "x"})
            r = load_samples(s)
            self.assertEqual(len(r["created"]), 5)
            self.assertTrue(all(p["is_sample"] for p in s.list_packages(sample="sample")))
            self.assertEqual(load_samples(s)["skipped"], r["created"])  # 二重投入しない
            pid = next(p["id"] for p in s.list_packages() if p["name"] == "writing-training-exercises")
            self.assertEqual(s.get_package(pid)["version_count"], 2)
            self.assertEqual(len(s.category_coverage(pid)["missing"]), 0)
            remove_samples(s)
            self.assertEqual([p["name"] for p in s.list_packages()], ["real-one"])
        finally:
            s.close()


class ExportTest(TempDirMixin, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self.s = Store(os.path.join(self.tmp, "a.db"))

    def tearDown(self):
        self.s.close()
        super().tearDown()

    def _export(self, name, kind, files, pid_, allow=False):
        p = self.s.create_package(name, kind, files)
        v = self.s.latest_version(p["id"])
        return exporter.export(self.s.get_package(p["id"]), v, self.s.files_of(v["manifest"]), P[pid_], P, allow, date(2026, 12, 17))

    def names(self, data):
        return sorted(zipfile.ZipFile(io.BytesIO(data)).namelist())

    def test_claude_layout(self):
        r = self._export("my-skill", "skill", {"SKILL.md": GOOD_SKILL, "references/ref.md": "r"}, "claude-skills")
        self.assertTrue(r["ok"], r.get("message"))
        self.assertEqual(self.names(r["zip"]), ["my-skill/SKILL.md", "my-skill/references/ref.md"])
        self.assertIn("互換性を保証しません", r["report"])
        self.assertIn("確認日 2026-12-17", r["report"])

    def test_copilot_skill_layout(self):
        r = self._export("my-skill", "skill", {"SKILL.md": GOOD_SKILL, "references/ref.md": "r"}, "copilot-skills")
        self.assertEqual(self.names(r["zip"]), [".github/skills/my-skill/SKILL.md", ".github/skills/my-skill/references/ref.md"])

    def test_instruction_strip_frontmatter(self):
        r = self._export("rev", "instruction", {"INSTRUCTIONS.md": "---\ndescription: d\n---\n\n# 指示\n", "extra.md": "x"}, "copilot-instructions")
        z = zipfile.ZipFile(io.BytesIO(r["zip"]))
        self.assertEqual(z.namelist(), [".github/copilot-instructions.md"])
        self.assertEqual(z.read(".github/copilot-instructions.md").decode(), "# 指示\n")
        self.assertEqual(r["skipped"], ["extra.md"])

    def test_prompt_and_agent_and_path_instructions(self):
        r = self._export("explain", "prompt", {"PROMPT.md": "---\ndescription: d\n---\nx"}, "copilot-prompt")
        self.assertEqual(self.names(r["zip"]), [".github/prompts/explain.prompt.md"])
        r = self._export("planner", "agent", {"AGENT.md": "---\ndescription: d\n---\nx"}, "copilot-agent")
        self.assertEqual(self.names(r["zip"]), [".github/agents/planner.agent.md"])
        r = self._export("py", "instruction", {"INSTRUCTIONS.md": "---\napplyTo: \"**/*.py\"\n---\nx"}, "copilot-path-instructions")
        self.assertEqual(self.names(r["zip"]), [".github/instructions/py.instructions.md"])
        r = self._export("am", "instruction", {"INSTRUCTIONS.md": "x"}, "agents-md")
        self.assertEqual(self.names(r["zip"]), ["AGENTS.md"])

    def test_gpt_layout_and_unverified(self):
        r = self._export("gpt", "skill", {"SKILL.md": GOOD_SKILL, "references/ref.md": "r"}, "chatgpt-gpt")
        self.assertEqual(self.names(r["zip"]), ["instructions.txt", "knowledge/references/ref.md"])
        self.assertIn("未確認", r["report"])

    def test_errors_block_export_unless_allowed(self):
        files = {"SKILL.md": "---\nname: Bad\ndescription: d\n---\n"}
        r = self._export("bad-one", "skill", files, "claude-skills")
        self.assertFalse(r["ok"])
        self.assertNotIn("zip", r)
        p = self.s.list_packages()[0]
        v = self.s.latest_version(p["id"])
        r2 = exporter.export(self.s.get_package(p["id"]), v, self.s.files_of(v["manifest"]), P["claude-skills"], P, True)
        self.assertTrue(r2["ok"])
        self.assertGreater(r2["error_count"], 0)

    def test_kind_not_supported(self):
        r = self._export("p1", "prompt", {"PROMPT.md": "x"}, "claude-skills")
        self.assertFalse(r["ok"])

    def test_stale_spec_warning(self):
        p = self.s.create_package("my-skill", "skill", {"SKILL.md": GOOD_SKILL})
        v = self.s.latest_version(p["id"])
        r = exporter.export(self.s.get_package(p["id"]), v, self.s.files_of(v["manifest"]), P["agent-skills"], P, True, date(2027, 12, 31))
        self.assertIn("再確認を推奨", r["report"])


if __name__ == "__main__":
    unittest.main()
