import unittest

from tests.helpers import GOOD_SKILL
from aisam import checks
from aisam.platforms import load_profiles

P = load_profiles()


def skill(name="my-skill", desc="テスト用。テストのときに使う。", body="# T\n", extra_fm=""):
    return f"---\nname: {name}\ndescription: {desc}\n{extra_fm}---\n{body}".encode()


def levels(fs, level):
    return [f for f in fs if f["level"] == level]


class CommonChecksTest(unittest.TestCase):
    def test_good_package_has_no_errors(self):
        files = {"SKILL.md": GOOD_SKILL.encode(), "references/ref.md": "参照".encode()}
        r = checks.run_all(files, "skill", "my-skill", P)
        self.assertEqual(r["summary"].get("error", 0), 0, r["common"])
        for pid, s in r["platform_summary"].items():
            self.assertEqual(s.get("error", 0), 0, (pid, r["platforms"][pid]))

    def test_missing_entry_file(self):
        fs = checks.check_common({"README.md": b"x"}, "skill", "x")
        self.assertTrue(any(f["category"] == "required" for f in levels(fs, "error")))
        fs = checks.check_common({"SKILL.md": b"x"}, "agent", "x")
        self.assertTrue(any("AGENT.md" in f["message"] for f in fs))

    def test_skill_without_frontmatter(self):
        fs = checks.check_common({"SKILL.md": b"# no fm\n"}, "skill", "x")
        self.assertTrue(any(f["category"] == "frontmatter" for f in levels(fs, "error")))

    def test_broken_links(self):
        md = "[ok](a.md) [ng](b.md) [web](https://example.com) [anchor](#x) [up](../x.md) `scripts/run.py`\n```\n[in code](zzz.md)\n```\n"
        files = {"SKILL.md": skill(body=md), "a.md": b"x"}
        fs = checks.check_links(files, checks.text_map(files))
        msgs = " ".join(f["message"] for f in fs)
        self.assertIn("b.md", msgs)
        self.assertIn("../x.md", msgs)
        self.assertIn("scripts/run.py", msgs)
        self.assertNotIn("zzz.md", msgs)
        self.assertNotIn("example.com", msgs)
        self.assertNotIn("a.md が", msgs)

    def test_link_relative_to_subdir(self):
        files = {"SKILL.md": skill(body="[r](references/a.md)"), "references/a.md": b"[b](b.md)", "references/b.md": b"x"}
        fs = checks.check_links(files, checks.text_map(files))
        self.assertEqual(fs, [])

    def test_redundancy(self):
        body = "# 手順\n1. 出力前に必ず内容をもう一度確認してから出力してください。\n2. 出力前に必ず内容をもう一度確認してから出力してください。\n# 手順\n"
        fs = checks.check_redundancy({"SKILL.md": body})
        cats = [f["message"] for f in fs]
        self.assertTrue(any("重複" in m for m in cats))
        self.assertTrue(any("同じ見出し" in m for m in cats))

    def test_similar_sentences(self):
        a = "研修の到達目標と前提知識を必ず確認してから演習問題を作成すること。"
        b = "研修の到達目標と前提知識を必ず確認してから演習課題を作成すること。"
        fs = checks.check_redundancy({"SKILL.md": a + "\n" + b + "\n"})
        self.assertTrue(any("よく似た" in f["message"] for f in fs))

    def test_short_lines_not_flagged(self):
        fs = checks.check_redundancy({"SKILL.md": "- はい\n- はい\n"})
        self.assertEqual(fs, [])

    def test_identical_files(self):
        fs = checks.check_redundancy({"a.md": "同じ内容です", "b.md": "同じ内容です"})
        self.assertTrue(any("内容が同一" in f["message"] for f in fs))

    def test_secrets_and_placeholders(self):
        files = {"SKILL.md": skill(body="api_key = 'abcd1234efgh5678'\nsk-ant-" + "a" * 30 + "\nTODO: 書く\n")}
        fs = checks.check_content(checks.text_map(files), files)
        self.assertEqual(len([f for f in fs if f["category"] == "secret"]), 2)
        self.assertTrue(any("未完成" in f["message"] for f in fs))

    def test_non_utf8(self):
        files = {"SKILL.md": skill(), "ref.md": "日本語".encode("cp932")}
        fs = checks.check_content(checks.text_map(files), files)
        self.assertTrue(any(f["category"] == "encoding" for f in fs))

    def test_orphan(self):
        fs = checks.check_common({"SKILL.md": skill(), "unused.md": b"x"}, "skill", "my-skill")
        self.assertTrue(any(f["category"] == "orphan" and f["path"] == "unused.md" for f in fs))


class PlatformRulesTest(unittest.TestCase):
    def run_p(self, files, pid, name="my-skill", kind="skill"):
        return checks.apply_platform(files, kind, name, P[pid])

    def test_name_length_boundary(self):
        n64, n65 = "a" * 64, "a" * 65
        self.assertEqual(levels(self.run_p({"SKILL.md": skill(name=n64)}, "agent-skills", n64), "error"), [])
        errs = levels(self.run_p({"SKILL.md": skill(name=n65)}, "agent-skills", n65), "error")
        self.assertTrue(any(f["rule"] == "name-maxlen" for f in errs))

    def test_description_length_boundary(self):
        self.assertFalse(any(f["rule"] == "desc-maxlen" for f in self.run_p({"SKILL.md": skill(desc="あ" * 1024)}, "agent-skills")))
        self.assertTrue(any(f["rule"] == "desc-maxlen" for f in self.run_p({"SKILL.md": skill(desc="あ" * 1025)}, "agent-skills")))

    def test_name_pattern(self):
        for bad in ["My-Skill", "-a", "a-", "a--b", "a_b"]:
            fs = self.run_p({"SKILL.md": skill(name=bad)}, "agent-skills", bad)
            self.assertTrue(any(f["rule"] == "name-pattern" for f in fs), bad)

    def test_name_must_match_package(self):
        fs = self.run_p({"SKILL.md": skill(name="other")}, "agent-skills", "my-skill")
        self.assertTrue(any(f["rule"] == "name-matches-dir" for f in fs))

    def test_claude_reserved_words_and_xml(self):
        fs = self.run_p({"SKILL.md": skill(name="claude-helper", desc="<b>x</b>")}, "claude-skills", "claude-helper")
        rules = {f["rule"] for f in fs}
        self.assertIn("name-reserved", rules)
        self.assertIn("no-xml-desc", rules)
        # 標準仕様のみのプロファイルでは予約語は違反にならない
        fs2 = self.run_p({"SKILL.md": skill(name="claude-helper")}, "agent-skills", "claude-helper")
        self.assertNotIn("name-reserved", {f["rule"] for f in fs2})

    def test_body_lines_boundary(self):
        b500 = "\n".join(["x"] * 500) + "\n"
        b501 = "\n".join(["x"] * 501) + "\n"
        self.assertFalse(any(f["rule"] == "body-lines" for f in self.run_p({"SKILL.md": skill(body=b500)}, "agent-skills")))
        self.assertTrue(any(f["rule"] == "body-lines" for f in self.run_p({"SKILL.md": skill(body=b501)}, "agent-skills")))

    def test_reference_depth(self):
        files = {"SKILL.md": skill(body="[a](a.md)"), "a.md": b"[b](b.md)", "b.md": b"x"}
        fs = self.run_p(files, "agent-skills")
        self.assertTrue(any(f["rule"] == "ref-depth" and f["path"] == "b.md" for f in fs))

    def test_unverified_rule_reported_as_unverified(self):
        files = {"INSTRUCTIONS.md": ("x" * 8001).encode()}
        fs = checks.apply_platform(files, "instruction", "x", P["chatgpt-gpt"])
        self.assertTrue(fs)
        self.assertTrue(all(f["level"] == "unverified" for f in fs))
        self.assertEqual(fs[0]["status"], "unverified")
        self.assertIn("url", fs[0]["source"])

    def test_findings_have_sources(self):
        fs = self.run_p({"SKILL.md": skill(name="Bad")}, "claude-skills", "Bad")
        for f in fs:
            self.assertTrue(f["source"]["url"].startswith("https://"))
            self.assertRegex(f["source"]["checked_on"], r"^\d{4}-\d{2}-\d{2}$")

    def test_windows_path(self):
        fs = self.run_p({"SKILL.md": skill(body="scripts\\run.py を実行\n")}, "claude-skills")
        self.assertTrue(any(f["rule"] == "no-backslash-path" for f in fs))

    def test_kind_mismatch(self):
        fs = checks.apply_platform({"SKILL.md": skill()}, "skill", "my-skill", P["copilot-prompt"])
        self.assertEqual(fs[0]["level"], "info")

    def test_copilot_path_instructions(self):
        fs = checks.apply_platform({"INSTRUCTIONS.md": b"# x"}, "instruction", "x", P["copilot-path-instructions"])
        self.assertTrue(any(f["rule"] == "applyto-or-desc" for f in fs))
        fs = checks.apply_platform({"INSTRUCTIONS.md": b"---\napplyTo: \"**/*.py\"\n---\n# x"}, "instruction", "x", P["copilot-path-instructions"])
        self.assertFalse(any(f["rule"] == "applyto-or-desc" for f in fs))


class PlatformConfigTest(unittest.TestCase):
    def test_all_configs_valid(self):
        self.assertGreaterEqual(len(P), 5)
        for pid, p in P.items():
            self.assertEqual(p["_config_errors"], [], pid)

    def test_validate_detects_missing_source(self):
        from aisam.platforms import validate_profile
        bad = {"id": "x", "label": "x", "kinds": ["skill"], "spec_checked_on": "2026-01-01",
               "sources": [{"id": "s", "url": "https://e", "checked_on": "2026-01-01"}],
               "rules": [{"id": "r", "type": "fm_required", "source": "nope", "status": "verified", "severity": "error"}], "export": {}}
        self.assertTrue(any("根拠" in e for e in validate_profile(bad)))


if __name__ == "__main__":
    unittest.main()
