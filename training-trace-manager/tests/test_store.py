"""データ管理(採番・検証・関連・履歴・承認・差分)のテスト。"""
import unittest

from tests.helpers import TempAppCase
from ttm.store import Conflict, NotFound, ValidationError


class ProjectTests(TempAppCase):
    def test_create_and_list(self):
        p = self.project("AB")
        self.assertEqual(p["code"], "AB")
        self.assertFalse(p["is_sample"])
        self.assertEqual([x["code"] for x in self.s.list_projects()], ["AB"])

    def test_code_lowercase_is_normalized(self):
        self.assertEqual(self.project("py2")["code"], "PY2")

    def test_code_validation_boundaries(self):
        for bad in ["A", "1AB", "ABCDEFGHI", "A-B", ""]:
            with self.subTest(code=bad), self.assertRaises(ValidationError):
                self.project(bad)
        self.assertEqual(self.project("AB")["code"], "AB")          # 最小 2 文字
        self.assertEqual(self.project("ABCDEFGH")["code"], "ABCDEFGH")  # 最大 8 文字

    def test_duplicate_code(self):
        self.project("AB")
        with self.assertRaises(Conflict):
            self.project("AB")

    def test_update_records_history_and_forbids_code_change(self):
        p = self.project()
        self.s.update_project(p["id"], {"total_minutes": 360}, "tester")
        h = self.s.list_history(p["id"], "project")
        self.assertEqual(h[0]["action"], "update")
        self.assertEqual(h[0]["diff"][0]["after"], 360)
        with self.assertRaises(ValidationError):
            self.s.update_project(p["id"], {"code": "ZZ"})

    def test_total_minutes_validation(self):
        with self.assertRaises(ValidationError):
            self.project(total_minutes=-1)
        with self.assertRaises(ValidationError):
            self.project(total_minutes="abc")
        self.assertEqual(self.project("B0", total_minutes=100000)["total_minutes"], 100000)
        with self.assertRaises(ValidationError):
            self.project("B1", total_minutes=100001)


class ItemTests(TempAppCase):
    def setUp(self):
        super().setUp()
        self.p = self.project()

    def test_uid_format_and_sequence(self):
        a = self.item(self.p["id"], "CR")
        b = self.item(self.p["id"], "CR")
        c = self.item(self.p["id"], "OBJ")
        self.assertEqual([a["uid"], b["uid"], c["uid"]], ["TST-CR-001", "TST-CR-002", "TST-OBJ-001"])

    def test_uid_not_reused_after_delete(self):
        a = self.item(self.p["id"], "CR")
        self.s.delete_item(a["id"], "tester")
        b = self.item(self.p["id"], "CR")
        self.assertEqual(b["uid"], "TST-CR-002")

    def test_all_eleven_types(self):
        for t in ["CR", "TR", "CON", "LP", "OBJ", "CUR", "MAT", "EX", "EV", "FB", "CHG"]:
            self.assertEqual(self.item(self.p["id"], t)["type"], t)

    def test_title_required_and_length(self):
        with self.assertRaises(ValidationError):
            self.item(self.p["id"], "CR", title="   ")
        self.item(self.p["id"], "CR", title="あ" * 200)
        with self.assertRaises(ValidationError):
            self.item(self.p["id"], "CR", title="あ" * 201)

    def test_invalid_type_status_progress(self):
        with self.assertRaises(ValidationError):
            self.item(self.p["id"], "XX")
        with self.assertRaises(ValidationError):
            self.item(self.p["id"], "CR", status="完了")
        with self.assertRaises(ValidationError):
            self.item(self.p["id"], "CR", progress="終わり")

    def test_minutes_validation(self):
        self.assertEqual(self.item(self.p["id"], "EX", minutes="30")["minutes"], 30)
        self.assertEqual(self.item(self.p["id"], "EX", minutes=0)["minutes"], 0)
        self.assertIsNone(self.item(self.p["id"], "EX", minutes="")["minutes"])
        for bad in [-1, "1.5", 1.5, "abc", 100001, True]:
            with self.subTest(v=bad), self.assertRaises(ValidationError):
                self.item(self.p["id"], "EX", minutes=bad)

    def test_attrs_validation(self):
        it = self.item(self.p["id"], "EV", attrs={"method": "テスト", "weight": "40", "criteria": "70点"})
        self.assertEqual(it["attrs"], {"method": "テスト", "weight": 40, "criteria": "70点"})
        with self.assertRaises(ValidationError):
            self.item(self.p["id"], "EV", attrs={"unknown": 1})
        with self.assertRaises(ValidationError):
            self.item(self.p["id"], "EV", attrs={"method": "口頭"})
        with self.assertRaises(ValidationError):
            self.item(self.p["id"], "FB", attrs={"received_on": "2026-02-30"})
        with self.assertRaises(ValidationError):
            self.item(self.p["id"], "FB", attrs={"received_on": "2026/01/01"})

    def test_tags_normalized(self):
        it = self.item(self.p["id"], "CR", tags="a、 b ,,c")
        self.assertEqual(it["tags"], "a, b, c")

    def test_update_diff_and_version(self):
        it = self.item(self.p["id"], "CUR", title="旧", minutes=60)
        up = self.s.update_item(it["id"], {"title": "新", "minutes": 90}, "tester")
        self.assertEqual(up["version"], 2)
        h = self.s.list_history(self.p["id"], "item", it["id"])
        fields = {d["field"]: d for d in h[0]["diff"]}
        self.assertEqual(fields["title"]["before"], "旧")
        self.assertEqual(fields["minutes"]["after"], 90)

    def test_update_without_change_keeps_version(self):
        it = self.item(self.p["id"], "CR", title="同じ")
        self.assertEqual(self.s.update_item(it["id"], {"title": "同じ"})["version"], 1)

    def test_optimistic_lock(self):
        it = self.item(self.p["id"], "CR")
        self.s.update_item(it["id"], {"title": "1回目"}, expected_version=1)
        with self.assertRaises(Conflict):
            self.s.update_item(it["id"], {"title": "古い画面から"}, expected_version=1)

    def test_type_and_status_cannot_be_changed_by_update(self):
        it = self.item(self.p["id"], "CR")
        with self.assertRaises(ValidationError):
            self.s.update_item(it["id"], {"type": "TR"})
        with self.assertRaises(ValidationError):
            self.s.update_item(it["id"], {"status": "承認済"})

    def test_soft_delete_and_restore(self):
        a = self.item(self.p["id"], "CR")
        b = self.item(self.p["id"], "TR")
        self.s.create_link(self.p["id"], a["id"], b["id"])
        self.s.delete_item(a["id"], "tester")
        self.assertEqual(len(self.s.list_items(self.p["id"])), 1)
        self.assertEqual(len(self.s.list_links(self.p["id"])), 0)  # 削除項目の関連は非表示
        with self.assertRaises(ValidationError):
            self.s.update_item(a["id"], {"title": "x"})
        self.s.restore_item(a["id"], "tester")
        self.assertEqual(len(self.s.list_links(self.p["id"])), 1)  # 復元で関連も戻る

    def test_not_found(self):
        with self.assertRaises(NotFound):
            self.s.get_item(9999)
        with self.assertRaises(NotFound):
            self.s.create_item(9999, {"type": "CR", "title": "x"})


class ApprovalTests(TempAppCase):
    def setUp(self):
        super().setUp()
        self.p = self.project()
        self.it = self.item(self.p["id"], "OBJ", title="目標")

    def test_workflow(self):
        i = self.s.approval(self.it["id"], "submit", "作成者")
        self.assertEqual(i["status"], "レビュー待ち")
        i = self.s.approval(self.it["id"], "reject", "承認者", "根拠不足")
        self.assertEqual(i["status"], "差戻し")
        i = self.s.approval(self.it["id"], "approve", "承認者")
        self.assertEqual((i["status"], i["approved_by"]), ("承認済", "承認者"))
        i = self.s.approval(self.it["id"], "obsolete", "承認者", "不要になった")
        self.assertEqual(i["status"], "廃止")
        i = self.s.approval(self.it["id"], "reopen", "承認者")
        self.assertEqual(i["status"], "下書き")

    def test_invalid_transitions(self):
        with self.assertRaises(ValidationError):
            self.s.approval(self.it["id"], "reject", "x", "理由")  # 下書きからは差戻し不可
        with self.assertRaises(ValidationError):
            self.s.approval(self.it["id"], "unknown", "x")

    def test_comment_and_actor_required(self):
        self.s.approval(self.it["id"], "submit", "x")
        with self.assertRaises(ValidationError):
            self.s.approval(self.it["id"], "reject", "x", "")
        with self.assertRaises(ValidationError):
            self.s.approval(self.it["id"], "approve", "")

    def test_content_change_requires_reapproval(self):
        self.s.approval(self.it["id"], "approve", "承認者")
        up = self.s.update_item(self.it["id"], {"progress": "対応中"})
        self.assertEqual(up["status"], "承認済")  # 対応状況の変更は再承認不要
        up = self.s.update_item(self.it["id"], {"title": "目標(改)"}, "編集者")
        self.assertEqual(up["status"], "下書き")
        h = self.s.list_history(self.p["id"], "item", self.it["id"])[0]
        self.assertIn("再承認", h["comment"])

    def test_revert(self):
        self.s.update_item(self.it["id"], {"title": "第2版"})
        self.s.update_item(self.it["id"], {"title": "第3版"})
        hist = self.s.list_history(self.p["id"], "item", self.it["id"])
        create_entry = hist[-1]
        r = self.s.revert_item(self.it["id"], create_entry["id"], "tester")
        self.assertEqual(r["title"], "目標")
        self.assertEqual(r["version"], 4)
        with self.assertRaises(NotFound):
            self.s.revert_item(self.it["id"], 99999)


class LinkTests(TempAppCase):
    def setUp(self):
        super().setUp()
        self.p = self.project()
        self.cr = self.item(self.p["id"], "CR")
        self.tr = self.item(self.p["id"], "TR")
        self.mat = self.item(self.p["id"], "MAT")

    def test_direction_normalized_and_default_kind(self):
        l = self.s.create_link(self.p["id"], self.tr["id"], self.cr["id"])
        self.assertEqual((l["source_uid"], l["target_uid"], l["kind"]), ("TST-CR-001", "TST-TR-001", "派生"))

    def test_many_to_many(self):
        tr2 = self.item(self.p["id"], "TR")
        cr2 = self.item(self.p["id"], "CR")
        for c in (self.cr, cr2):
            for t in (self.tr, tr2):
                self.s.create_link(self.p["id"], c["id"], t["id"])
        self.assertEqual(len(self.s.list_links(self.p["id"])), 4)

    def test_duplicate_and_self(self):
        self.s.create_link(self.p["id"], self.cr["id"], self.tr["id"])
        with self.assertRaises(Conflict):
            self.s.create_link(self.p["id"], self.tr["id"], self.cr["id"])
        with self.assertRaises(ValidationError):
            self.s.create_link(self.p["id"], self.cr["id"], self.cr["id"])

    def test_cross_project_and_deleted(self):
        p2 = self.project("OT")
        other = self.item(p2["id"], "TR")
        with self.assertRaises(ValidationError):
            self.s.create_link(self.p["id"], self.cr["id"], other["id"])
        self.s.delete_item(self.mat["id"])
        with self.assertRaises(ValidationError):
            self.s.create_link(self.p["id"], self.cr["id"], self.mat["id"])

    def test_invalid_kind_and_ids(self):
        with self.assertRaises(ValidationError):
            self.s.create_link(self.p["id"], self.cr["id"], self.tr["id"], "謎")
        with self.assertRaises(ValidationError):
            self.s.create_link(self.p["id"], "x", self.tr["id"])

    def test_update_delete_history(self):
        l = self.s.create_link(self.p["id"], self.cr["id"], self.tr["id"])
        self.s.update_link(l["id"], {"kind": "関連", "note": "メモ"}, "tester")
        self.s.delete_link(l["id"], "tester")
        actions = [h["action"] for h in self.s.list_history(self.p["id"], "link")]
        self.assertEqual(actions, ["delete", "update", "create"])
        self.assertEqual(len(self.s.item_link_history(self.cr)), 3)


class BaselineTests(TempAppCase):
    def test_compare(self):
        p = self.project()
        a = self.item(p["id"], "CR", title="A")
        b = self.item(p["id"], "TR", title="B")
        self.s.create_link(p["id"], a["id"], b["id"])
        bl = self.s.create_baseline(p["id"], "v1", actor="tester")
        c = self.item(p["id"], "OBJ", title="C")
        self.s.update_item(a["id"], {"title": "A2"})
        self.s.delete_item(b["id"])
        self.s.create_link(p["id"], a["id"], c["id"])
        d = self.s.diff_baseline(bl["id"])
        self.assertEqual(d["summary"], {"items_added": 1, "items_removed": 1, "items_changed": 1,
                                        "links_added": 1, "links_removed": 1, "links_changed": 0})
        self.assertEqual(d["items_changed"][0]["diff"][0]["after"], "A2")
        bl2 = self.s.create_baseline(p["id"], "v2")
        d2 = self.s.diff_baseline(bl["id"], bl2["id"])
        self.assertEqual(d2["summary"]["items_added"], 1)
        self.assertEqual(self.s.diff_baseline(bl2["id"])["summary"]["items_changed"], 0)

    def test_name_required(self):
        p = self.project()
        with self.assertRaises(ValidationError):
            self.s.create_baseline(p["id"], " ")


if __name__ == "__main__":
    unittest.main()
