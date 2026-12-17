import os
import unittest

from tests.helpers import GOOD_SKILL, TempDirMixin
from aisam.store import Store, StoreError


class StoreTest(TempDirMixin, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self.db = os.path.join(self.tmp, "a.db")
        self.s = Store(self.db)
        self.p = self.s.create_package("my-skill", "skill", {"SKILL.md": GOOD_SKILL, "references/ref.md": "r"}, "表示", "説明", ["a"])

    def tearDown(self):
        self.s.close()
        super().tearDown()

    def test_create_and_original(self):
        v = self.s.latest_version(self.p["id"])
        self.assertEqual(v["number"], 1)
        self.assertTrue(v["is_original"])
        self.assertEqual(sorted(v["manifest"]), ["SKILL.md", "references/ref.md"])

    def test_name_validation_and_duplicates(self):
        for bad in ["", "A", "a_b", "-a", "a--b", "a" * 65]:
            with self.assertRaises(StoreError):
                self.s.create_package(bad, "skill", {"SKILL.md": "x"})
        self.s.create_package("a" * 64, "skill", {"SKILL.md": "x"})
        with self.assertRaises(StoreError) as cm:
            self.s.create_package("my-skill", "skill", {"SKILL.md": "x"})
        self.assertEqual(cm.exception.status, 409)
        with self.assertRaises(StoreError):
            self.s.create_package("ok-name", "unknown", {"SKILL.md": "x"})
        with self.assertRaises(StoreError):
            self.s.create_package("ok-name", "skill", {})
        with self.assertRaises(StoreError):
            self.s.create_package("ok-name2", "skill", {"../x": "y"})

    def test_draft_commit_keeps_original(self):
        pid = self.p["id"]
        self.s.draft_put_file(pid, "SKILL.md", GOOD_SKILL.replace("見出し", "見出し2").encode())
        with self.assertRaises(StoreError):
            self.s.commit_draft(pid, "  ")  # 変更理由が空
        v2 = self.s.commit_draft(pid, "見出しを修正")
        self.assertEqual(v2["number"], 2)
        self.assertEqual(v2["reason"], "見出しを修正")
        self.assertIn("変更1", v2["change_summary"])
        self.assertEqual(v2["change_detail"]["modified"], ["SKILL.md"])
        v1 = self.s.get_version(self.p["latest_version"]["id"])
        self.assertIn("見出し\n", self.s.read_blob(v1["manifest"]["SKILL.md"]["sha"]).decode())
        self.assertIsNone(self.s.get_draft(pid))

    def test_no_change_rejected(self):
        pid = self.p["id"]
        self.s.draft_put_file(pid, "SKILL.md", GOOD_SKILL.encode())
        with self.assertRaises(StoreError):
            self.s.commit_draft(pid, "変更なし")

    def test_optimistic_lock(self):
        pid = self.p["id"]
        with self.assertRaises(StoreError) as cm:
            self.s.draft_put_file(pid, "SKILL.md", b"x", expected_sha="wrong")
        self.assertEqual(cm.exception.status, 409)
        # 新規ファイルは expected_sha="" で作成できる
        self.s.draft_put_file(pid, "new.md", b"x", expected_sha="")

    def test_stale_draft_rejected(self):
        pid = self.p["id"]
        self.s.draft_put_file(pid, "a.md", b"x")
        with self.assertRaises(StoreError):
            self.s.add_version_from_files(pid, {"SKILL.md": "y"}, "取込")  # 下書きがある間は不可
        # 下書きの基準版を強制的に古くした場合
        self.s.discard_draft(pid)
        self.s.draft_put_file(pid, "a.md", b"x")
        self.s.conn.execute("UPDATE drafts SET base_version_id=-1 WHERE package_id=?", (pid,))
        with self.assertRaises(StoreError) as cm:
            self.s.commit_draft(pid, "x")
        self.assertEqual(cm.exception.status, 409)

    def test_rename_delete(self):
        pid = self.p["id"]
        self.s.draft_rename_file(pid, "references/ref.md", "references/ref2.md")
        with self.assertRaises(StoreError):
            self.s.draft_rename_file(pid, "references/ref2.md", "SKILL.md")
        self.s.draft_delete_file(pid, "references/ref2.md")
        with self.assertRaises(StoreError):
            self.s.draft_delete_file(pid, "SKILL.md")  # 最後の1ファイル
        v = self.s.commit_draft(pid, "整理")
        self.assertEqual(v["change_detail"]["removed"], ["references/ref.md"])

    def test_rename_detected_in_diff(self):
        pid = self.p["id"]
        self.s.draft_rename_file(pid, "references/ref.md", "references/moved.md")
        v = self.s.commit_draft(pid, "移動")
        self.assertEqual(v["change_detail"]["renamed"], [{"from": "references/ref.md", "to": "references/moved.md"}])

    def test_import_version_and_restore_and_diff(self):
        pid = self.p["id"]
        v1 = self.p["latest_version"]["id"]
        v2 = self.s.add_version_from_files(pid, {"SKILL.md": GOOD_SKILL + "追記\n"}, "外部で編集")
        d = self.s.diff_versions(pid, v1, v2["id"])
        self.assertEqual(d["manifest_diff"]["removed"], ["references/ref.md"])
        self.assertIn("+追記", next(f for f in d["files"] if f["path"] == "SKILL.md")["unified"])
        v3 = self.s.restore_version(pid, v1)
        self.assertEqual(v3["number"], 3)
        self.assertEqual(v3["source"], "restore")
        self.assertEqual(v3["manifest"], self.s.get_version(v1)["manifest"])
        self.assertEqual(len(self.s.list_versions(pid)), 3)

    def test_binary_diff(self):
        pid = self.p["id"]
        self.s.draft_put_file(pid, "img.bin", b"\xff\xfe\x00")
        d = self.s.diff_versions(pid, self.p["latest_version"]["id"], "draft")
        self.assertTrue(next(f for f in d["files"] if f["path"] == "img.bin")["binary"])

    def test_persistence_after_reopen(self):
        """再起動後の状態復元: 下書き・版・シナリオ・結果が保持される。"""
        pid = self.p["id"]
        self.s.draft_put_file(pid, "SKILL.md", b"draft")
        sc = self.s.create_scenario(pid, {"title": "t", "category": "normal", "expected": ["x"]})
        self.s.create_run(pid, self.p["latest_version"]["id"], "claude-skills", "m", "", "", [{"scenario_id": sc["id"], "verdict": "pass"}])
        self.s.close()
        s2 = Store(self.db)
        try:
            self.assertEqual(s2.read_blob(s2.get_draft(pid)["manifest"]["SKILL.md"]["sha"]), b"draft")
            self.assertEqual(len(s2.list_scenarios(pid)), 1)
            self.assertEqual(s2.list_runs(pid)[0]["counts"]["pass"], 1)
            self.assertEqual(s2.get_package(pid)["display_name"], "表示")
        finally:
            s2.close()
            self.s = Store(self.db)

    def test_list_filter_sort(self):
        self.s.create_package("b-agent", "agent", {"AGENT.md": "x"}, "B", "", ["tag2"], is_sample=True)
        self.assertEqual([p["name"] for p in self.s.list_packages(kind="agent")], ["b-agent"])
        self.assertEqual([p["name"] for p in self.s.list_packages(sample="real")], ["my-skill"])
        self.assertEqual([p["name"] for p in self.s.list_packages(sample="sample")], ["b-agent"])
        self.assertEqual([p["name"] for p in self.s.list_packages(sort="name_asc")], ["b-agent", "my-skill"])
        self.assertEqual([p["name"] for p in self.s.list_packages(q="説明")], ["my-skill"])
        self.assertEqual([p["name"] for p in self.s.list_packages(tag="tag2")], ["b-agent"])
        self.s.set_archived(self.p["id"], True)
        self.assertEqual([p["name"] for p in self.s.list_packages()], ["b-agent"])
        self.assertEqual([p["name"] for p in self.s.list_packages(archived=True)], ["my-skill"])

    def test_scenarios_validation_and_coverage(self):
        pid = self.p["id"]
        with self.assertRaises(StoreError):
            self.s.create_scenario(pid, {"title": "", "category": "normal", "expected": ["x"]})
        with self.assertRaises(StoreError):
            self.s.create_scenario(pid, {"title": "t", "category": "bad", "expected": ["x"]})
        with self.assertRaises(StoreError):
            self.s.create_scenario(pid, {"title": "t", "category": "normal", "expected": [" "], "forbidden": []})
        self.s.create_scenario(pid, {"title": "t", "category": "normal", "forbidden": ["x"]})
        cov = self.s.category_coverage(pid)
        self.assertEqual(cov["counts"]["normal"], 1)
        self.assertEqual(len(cov["missing"]), 5)

    def test_runs_and_regression(self):
        pid = self.p["id"]
        v1 = self.p["latest_version"]["id"]
        v2 = self.s.add_version_from_files(pid, {"SKILL.md": GOOD_SKILL + "x"}, "変更")["id"]
        ids = [self.s.create_scenario(pid, {"title": f"s{i}", "category": "normal", "expected": ["x"]})["id"] for i in range(5)]
        self.s.create_run(pid, v1, "p", "", "", "", [{"scenario_id": ids[0], "verdict": "pass"}, {"scenario_id": ids[1], "verdict": "fail"},
                                                     {"scenario_id": ids[2], "verdict": "pass"}, {"scenario_id": ids[3], "verdict": "pass"}])
        self.s.create_run(pid, v2, "p", "", "", "", [{"scenario_id": ids[0], "verdict": "fail"}, {"scenario_id": ids[1], "verdict": "pass"},
                                                     {"scenario_id": ids[2], "verdict": "pass"}, {"scenario_id": ids[4], "verdict": "pass"}])
        r = self.s.regression(pid, v1, v2)
        self.assertEqual(r["counts"], {"regressed": 1, "improved": 1, "same": 1, "new": 1, "untested": 1})
        self.assertEqual(r["verdict"], "回帰あり")
        # 同じ版で後から再実行した結果が優先される
        self.s.create_run(pid, v2, "p", "", "", "", [{"scenario_id": ids[0], "verdict": "pass"}, {"scenario_id": ids[3], "verdict": "pass"}])
        r = self.s.regression(pid, v1, v2)
        self.assertEqual(r["counts"]["regressed"], 0)
        self.assertEqual(r["verdict"], "回帰なし")
        # プラットフォームで絞り込み
        self.assertEqual(self.s.regression(pid, v1, v2, "other")["counts"]["untested"], 5)

    def test_run_validation(self):
        pid = self.p["id"]
        v1 = self.p["latest_version"]["id"]
        other = self.s.create_package("other", "skill", {"SKILL.md": "x"})
        osc = self.s.create_scenario(other["id"], {"title": "t", "category": "normal", "expected": ["x"]})
        with self.assertRaises(StoreError):
            self.s.create_run(pid, v1, results=[{"scenario_id": osc["id"], "verdict": "pass"}])
        with self.assertRaises(StoreError):
            self.s.create_run(pid, v1, results=[])
        sc = self.s.create_scenario(pid, {"title": "t", "category": "normal", "expected": ["x"]})
        with self.assertRaises(StoreError):
            self.s.create_run(pid, v1, results=[{"scenario_id": sc["id"], "verdict": "maybe"}])
        with self.assertRaises(StoreError):
            self.s.create_run(pid, other["latest_version"]["id"], results=[{"scenario_id": sc["id"], "verdict": "pass"}])
        self.assertEqual(self.s.list_runs(pid), [])  # 失敗時はロールバックされている

    def test_delete_and_gc(self):
        pid = self.p["id"]
        with self.assertRaises(StoreError):
            self.s.delete_package(pid, "wrong")
        self.s.delete_package(pid, "my-skill")
        self.assertEqual(self.s.list_packages(), [])
        self.assertEqual(self.s.conn.execute("SELECT COUNT(*) FROM blobs").fetchone()[0], 0)

    def test_file_size_limit(self):
        from aisam import store as st
        with self.assertRaises(StoreError):
            self.s.draft_put_file(self.p["id"], "big.bin", b"0" * (st.MAX_FILE_BYTES + 1))

    def test_audit_log(self):
        self.s.update_package_meta(self.p["id"], display_name="新")
        acts = [a["action"] for a in self.s.audit(package_id=self.p["id"])]
        self.assertIn("package.create", acts)
        self.assertIn("package.meta", acts)
        with self.assertRaises(StoreError):
            self.s.update_package_meta(self.p["id"], display_name=" ")


if __name__ == "__main__":
    unittest.main()
