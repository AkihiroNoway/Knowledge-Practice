"""業務ロジック(Store)の単体テスト: 正常系・異常系・境界値・ワークフロー・完成判定。"""

import os
import shutil
import tempfile
import unittest

from aorc.db import connect, init_db
from aorc.errors import Conflict, NotFound, ValidationError
from aorc.services import Store
from aorc import validation as V


class Base(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.db = os.path.join(self.dir, "t.db")
        init_db(self.db)
        self.conn = connect(self.db)
        self.s = Store(self.conn)
        self.crit = {c["key"]: c["id"] for c in self.s.list_criteria()}

    def tearDown(self):
        self.conn.close()
        shutil.rmtree(self.dir, ignore_errors=True)

    def make(self, content="line1\nline2\n", criteria=("requirement_fit", "logic"), **kw):
        data = {"title": "成果物A", "artifact_type": "document", "author": "作成者",
                "criterion_ids": [self.crit[k] for k in criteria],
                "initial_version": {"content": content, "ai_model": "model-x", "prompt": "p",
                                    "generated_at": "2026-12-01T10:00"}}
        data.update(kw)
        return self.s.create_artifact(data)

    def full_pass_review(self, aid, vid, reviewer="R"):
        r = self.s.create_review(aid, {"version_id": vid, "reviewer": reviewer})
        crit = self.s.selected_criteria(aid)
        reqs = self.s.list_requirements(aid)
        self.s.update_review(r["id"], {
            "verdict": "pass",
            "scores": [{"criterion_id": c["id"], "score": 4} for c in crit],
            "checks": [{"requirement_id": q["id"], "result": "met"} for q in reqs]})
        return self.s.complete_review(r["id"])


class TestInit(Base):
    def test_builtin_criteria_and_idempotent(self):
        init_db(self.db)  # 2回目でも重複しない
        names = [c["name"] for c in self.s.list_criteria()]
        self.assertEqual(names, ["要件適合性", "事実の正確性", "論理", "構成", "実用性", "再現性", "表記", "セキュリティ"])


class TestArtifact(Base):
    def test_create_records_metadata(self):
        a = self.make()
        v = self.s.latest_version(a["id"])
        self.assertEqual((v["version_no"], v["version_label"], v["ai_model"], v["prompt"], v["generated_at"], v["created_by"]),
                         (1, "v1", "model-x", "p", "2026-12-01T10:00", "作成者"))
        self.assertEqual(a["status"], "draft")
        self.assertEqual(len(self.s.selected_criteria(a["id"])), 2)

    def test_title_required_and_length_boundary(self):
        with self.assertRaises(ValidationError):
            self.s.create_artifact({"title": "   "})
        self.s.create_artifact({"title": "あ" * 200})  # 上限ちょうどは可
        with self.assertRaises(ValidationError):
            self.s.create_artifact({"title": "あ" * 201})

    def test_invalid_enum_and_type(self):
        with self.assertRaises(ValidationError):
            self.s.create_artifact({"title": "x", "artifact_type": "movie"})
        with self.assertRaises(ValidationError):
            self.s.create_artifact({"title": ["x"]})
        with self.assertRaises(ValidationError):
            self.s.create_artifact({"title": "x", "criterion_ids": [9999]})
        with self.assertRaises(ValidationError):
            self.s.create_artifact("not a dict")

    def test_tags_normalized(self):
        a = self.s.create_artifact({"title": "x", "tags": "Git、研修, Git ,,"})
        self.assertEqual(a["tags"], "Git, 研修")

    def test_not_found(self):
        with self.assertRaises(NotFound):
            self.s.get_artifact(999)

    def test_search_filter_sort(self):
        self.make(title="Python入門", tags="python")
        self.make(title="Git教材")
        self.assertEqual([a["title"] for a in self.s.list_artifacts({"q": "git"})], ["Git教材"])
        self.assertEqual(len(self.s.list_artifacts({"q": "model-x"})), 2)  # AIモデルでも検索できる
        titles = [a["title"] for a in self.s.list_artifacts({"sort": "title", "order": "asc"})]
        self.assertEqual(titles, sorted(titles))
        self.assertEqual(self.s.list_artifacts({"sample": "sample"}), [])

    def test_sql_injection_in_search_is_literal(self):
        self.make()
        self.assertEqual(self.s.list_artifacts({"q": "' OR 1=1 --"}), [])
        self.assertEqual(len(self.s.list_artifacts({"sort": "title; DROP TABLE artifacts"})), 1)


class TestVersion(Base):
    def test_version_numbering_and_fixed_findings(self):
        a = self.make()
        v1 = self.s.latest_version(a["id"])
        r = self.s.create_review(a["id"], {"version_id": v1["id"], "reviewer": "R"})
        f = self.s.add_finding(r["id"], {"location": "行1", "problem": "誤り", "severity": "major"})
        v2 = self.s.add_version(a["id"], {"content": "line1 fixed\n", "fixed_finding_ids": [f["id"]]})
        self.assertEqual(v2["version_no"], 2)
        f2 = self.s.get_finding(f["id"])
        self.assertEqual((f2["status"], f2["fixed_in_version_id"]), ("fixed", v2["id"]))
        self.assertEqual(self.s.get_artifact(a["id"])["status"], "re_review")

    def test_empty_content_rejected(self):
        a = self.make()
        with self.assertRaises(ValidationError):
            self.s.add_version(a["id"], {"content": "  \n "})

    def test_reviewed_version_content_is_immutable(self):
        a = self.make()
        v1 = self.s.latest_version(a["id"])
        self.s.update_version(v1["id"], {"content": "edited before review"})
        self.s.create_review(a["id"], {"version_id": v1["id"], "reviewer": "R"})
        with self.assertRaises(Conflict):
            self.s.update_version(v1["id"], {"content": "tampered"})
        self.s.update_version(v1["id"], {"change_note": "メタ情報は変更可"})
        with self.assertRaises(Conflict):
            self.s.delete_version(v1["id"])

    def test_generated_at_validation(self):
        a = self.make()
        with self.assertRaises(ValidationError):
            self.s.add_version(a["id"], {"content": "x", "generated_at": "昨日"})
        self.s.add_version(a["id"], {"content": "x", "generated_at": "2026-12-17T10:30:00+09:00"})

    def test_fixed_finding_from_other_artifact_rejected(self):
        a = self.make()
        b = self.make(title="B")
        rb = self.s.create_review(b["id"], {"version_id": self.s.latest_version(b["id"])["id"], "reviewer": "R"})
        fb = self.s.add_finding(rb["id"], {"location": "x", "problem": "y", "severity": "minor"})
        with self.assertRaises(ValidationError):
            self.s.add_version(a["id"], {"content": "z", "fixed_finding_ids": [fb["id"]]})


class TestReviewAndFindings(Base):
    def test_independent_requires_reviewer(self):
        a = self.make()
        v = self.s.latest_version(a["id"])
        with self.assertRaises(ValidationError):
            self.s.create_review(a["id"], {"version_id": v["id"], "review_type": "independent"})

    def test_ai_review_findings_are_candidates(self):
        a = self.make()
        v = self.s.latest_version(a["id"])
        r = self.s.create_review(a["id"], {"version_id": v["id"], "review_type": "ai_self"})
        self.assertEqual(r["reviewer"], "model-x")
        f = self.s.add_finding(r["id"], {"location": "x", "problem": "p", "severity": "critical"})
        self.assertEqual((f["status"], f["source"]), ("candidate", "ai_self"))
        # 候補は完成判定の阻害要因にならない(警告のみ)
        gate = {c["key"]: c["status"] for c in self.s.evaluate_gate(a["id"])["checks"]}
        self.assertEqual(gate["blocking_findings"], "pass")
        self.assertEqual(gate["candidates"], "warn")
        self.s.adopt_finding(f["id"], {"adopt": True})
        gate = {c["key"]: c["status"] for c in self.s.evaluate_gate(a["id"])["checks"]}
        self.assertEqual(gate["blocking_findings"], "fail")
        with self.assertRaises(Conflict):
            self.s.adopt_finding(f["id"], {"adopt": False})

    def test_finding_required_fields_and_priority_suggestion(self):
        a = self.make()
        r = self.s.create_review(a["id"], {"version_id": self.s.latest_version(a["id"])["id"], "reviewer": "R"})
        with self.assertRaises(ValidationError):
            self.s.add_finding(r["id"], {"problem": "p", "severity": "major"})  # 該当箇所なし
        with self.assertRaises(ValidationError):
            self.s.add_finding(r["id"], {"location": "x", "problem": "p"})  # 重大度なし
        with self.assertRaises(ValidationError):
            self.s.add_finding(r["id"], {"location": "x", "problem": "p", "severity": "huge"})
        expect = {"critical": "P1", "major": "P2", "minor": "P3", "info": "P3"}
        for sev, pr in expect.items():
            self.assertEqual(self.s.add_finding(r["id"], {"location": "x", "problem": "p", "severity": sev})["priority"], pr)
        f = self.s.add_finding(r["id"], {"location": "x", "problem": "p", "severity": "info", "priority": "P1"})
        self.assertEqual(f["priority"], "P1")
        self.assertEqual(f["missing_fields"], ["根拠", "影響", "修正案"])
        self.assertEqual(f["finding_no"], 5)

    def test_score_boundaries(self):
        a = self.make()
        r = self.s.create_review(a["id"], {"version_id": self.s.latest_version(a["id"])["id"], "reviewer": "R"})
        cid = self.crit["logic"]
        for bad in (0, 6, "x", 2.5, True):
            with self.assertRaises(ValidationError):
                self.s.update_review(r["id"], {"scores": [{"criterion_id": cid, "score": bad}]})
        for ok in (1, 5, None):
            self.s.update_review(r["id"], {"scores": [{"criterion_id": cid, "score": ok}]})

    def test_complete_independent_requires_verdict(self):
        a = self.make()
        r = self.s.create_review(a["id"], {"version_id": self.s.latest_version(a["id"])["id"], "reviewer": "R"})
        with self.assertRaises(ValidationError):
            self.s.complete_review(r["id"])
        self.s.update_review(r["id"], {"verdict": "fail"})
        self.s.complete_review(r["id"])
        with self.assertRaises(Conflict):
            self.s.complete_review(r["id"])
        with self.assertRaises(Conflict):
            self.s.delete_review(r["id"])

    def test_wont_fix_and_reject_need_reason(self):
        a = self.make()
        r = self.s.create_review(a["id"], {"version_id": self.s.latest_version(a["id"])["id"], "reviewer": "R"})
        f = self.s.add_finding(r["id"], {"location": "x", "problem": "p", "severity": "major"})
        with self.assertRaises(ValidationError):
            self.s.update_finding(f["id"], {"status": "wont_fix"})
        with self.assertRaises(ValidationError):
            self.s.update_finding(f["id"], {"status": "verified"})
        self.s.update_finding(f["id"], {"status": "wont_fix", "resolution_note": "仕様どおり"})
        with self.assertRaises(Conflict):
            self.s.delete_finding(f["id"])

    def test_verify_requires_independent_review_and_note_for_reopen(self):
        a = self.make()
        v1 = self.s.latest_version(a["id"])
        r = self.s.create_review(a["id"], {"version_id": v1["id"], "reviewer": "R"})
        f = self.s.add_finding(r["id"], {"location": "x", "problem": "p", "severity": "major"})
        v2 = self.s.add_version(a["id"], {"content": "new", "fixed_finding_ids": [f["id"]]})
        ai = self.s.create_review(a["id"], {"version_id": v2["id"], "review_type": "ai_assist"})
        with self.assertRaises(ValidationError):
            self.s.verify_finding(f["id"], {"result": "verified", "review_id": ai["id"]})
        r2 = self.s.create_review(a["id"], {"version_id": v2["id"], "reviewer": "R"})
        self.assertEqual([c["id"] for c in self.s.get_review(r2["id"])["carry_over"]], [f["id"]])
        with self.assertRaises(ValidationError):
            self.s.verify_finding(f["id"], {"result": "reopened", "review_id": r2["id"]})
        self.s.verify_finding(f["id"], {"result": "reopened", "review_id": r2["id"], "note": "未修正"})
        self.assertEqual(self.s.get_finding(f["id"])["status"], "reopened")
        self.s.verify_finding(f["id"], {"result": "verified", "review_id": r2["id"]})
        got = self.s.get_finding(f["id"])
        self.assertEqual(got["status"], "verified")
        self.assertEqual([x["result"] for x in got["verifications"]], ["reopened", "verified"])


class TestGateAndWorkflow(Base):
    def test_full_workflow_to_approval(self):
        a = self.make()
        aid = a["id"]
        wf = self.s.workflow(aid)
        self.assertEqual(wf["current"], 2)  # 要求未登録
        self.s.add_requirement(aid, {"text": "必須要求", "priority": "must"})
        self.s.add_requirement(aid, {"text": "推奨要求", "priority": "should"})
        v1 = self.s.latest_version(aid)
        r = self.s.create_review(aid, {"version_id": v1["id"], "reviewer": "R"})
        f = self.s.add_finding(r["id"], {"location": "行1", "problem": "誤り", "severity": "critical",
                                         "evidence": "e", "impact": "i", "suggestion": "s"})
        self.s.update_review(r["id"], {"verdict": "fail"})
        self.s.complete_review(r["id"])
        self.assertEqual(self.s.get_artifact(aid)["status"], "revising")
        gate = self.s.evaluate_gate(aid)
        self.assertFalse(gate["can_approve"])
        with self.assertRaises(ValidationError):
            self.s.record_decision(aid, {"decision": "approved", "judged_by": "J"})
        v2 = self.s.add_version(aid, {"content": "fixed", "fixed_finding_ids": [f["id"]]})
        # 旧版の独立レビューは最新版の根拠にならない
        self.assertIn("fail", [c["status"] for c in self.s.evaluate_gate(aid)["checks"] if c["key"] == "independent_review"])
        r2 = self.s.create_review(aid, {"version_id": v2["id"], "reviewer": "R"})
        self.s.verify_finding(f["id"], {"result": "verified", "review_id": r2["id"]})
        reqs = self.s.list_requirements(aid)
        self.s.update_review(r2["id"], {"verdict": "pass",
                                        "scores": [{"criterion_id": c["id"], "score": 4} for c in self.s.selected_criteria(aid)],
                                        "checks": [{"requirement_id": reqs[0]["id"], "result": "met"}]})
        self.s.complete_review(r2["id"])
        gate = self.s.evaluate_gate(aid)
        self.assertTrue(gate["can_approve"], gate)
        warn = [c["key"] for c in gate["checks"] if c["status"] == "warn"]
        self.assertIn("other_requirements", warn)  # 推奨要求は未判定なので警告
        with self.assertRaises(ValidationError):
            self.s.record_decision(aid, {"decision": "approved"})  # 判定者なし
        d = self.s.record_decision(aid, {"decision": "approved", "judged_by": "J"})
        self.assertEqual(self.s.get_artifact(aid)["status"], "approved")
        self.assertIn('"can_approve": true', d["gate_snapshot"])
        wf = self.s.workflow(aid)
        self.assertTrue(all(s["state"] == "done" for s in wf["steps"]))
        self.assertIsNone(wf["current"])

    def test_conditional_requires_reason(self):
        a = self.make()
        with self.assertRaises(ValidationError):
            self.s.record_decision(a["id"], {"decision": "conditional", "judged_by": "J"})
        self.s.record_decision(a["id"], {"decision": "conditional", "judged_by": "J", "reason": "残課題あり"})
        self.assertEqual(self.s.get_artifact(a["id"])["status"], "conditional")

    def test_gate_requires_all_selected_criteria_scored(self):
        a = self.make(criteria=("logic", "security"))
        self.s.add_requirement(a["id"], {"text": "r"})
        v = self.s.latest_version(a["id"])
        r = self.s.create_review(a["id"], {"version_id": v["id"], "reviewer": "R"})
        req = self.s.list_requirements(a["id"])[0]
        self.s.update_review(r["id"], {"verdict": "pass", "scores": [{"criterion_id": self.crit["logic"], "score": 5}],
                                       "checks": [{"requirement_id": req["id"], "result": "met"}]})
        self.s.complete_review(r["id"])
        gate = {c["key"]: c for c in self.s.evaluate_gate(a["id"])["checks"]}
        self.assertEqual(gate["criteria"]["status"], "fail")
        self.assertIn("セキュリティ", gate["criteria"]["detail"])

    def test_ai_self_review_never_counts_for_gate(self):
        a = self.make()
        self.s.add_requirement(a["id"], {"text": "r"})
        v = self.s.latest_version(a["id"])
        r = self.s.create_review(a["id"], {"version_id": v["id"], "review_type": "ai_self"})
        self.s.update_review(r["id"], {"verdict": "pass", "scores": [{"criterion_id": c["id"], "score": 5}
                                                                     for c in self.s.selected_criteria(a["id"])]})
        self.s.complete_review(r["id"])
        self.assertFalse(self.s.evaluate_gate(a["id"])["can_approve"])

    def test_first_pass_marks_diff_and_rereview_skippable(self):
        a = self.make()
        self.s.add_requirement(a["id"], {"text": "r"})
        self.full_pass_review(a["id"], self.s.latest_version(a["id"])["id"])
        states = {s["key"]: s["state"] for s in self.s.workflow(a["id"])["steps"]}
        self.assertEqual((states["diff"], states["rereview"]), ("skipped", "skipped"))
        self.assertTrue(self.s.evaluate_gate(a["id"])["can_approve"])

    def test_no_version_gate(self):
        a = self.s.create_artifact({"title": "空"})
        gate = self.s.evaluate_gate(a["id"])
        self.assertFalse(gate["can_approve"])
        with self.assertRaises(ValidationError):
            self.s.record_decision(a["id"], {"decision": "on_hold", "judged_by": "J", "reason": "x"})

    def test_events_recorded(self):
        a = self.make()
        actions = [e["action"] for e in self.s.events(a["id"])]
        self.assertIn("create", actions)


class TestCriteria(Base):
    def test_custom_criterion(self):
        c = self.s.create_criterion({"name": "教育効果", "description": "学習目標に寄与するか"})
        self.assertTrue(c["key"].startswith("custom_"))
        with self.assertRaises(Conflict):
            self.s.create_criterion({"name": "教育効果"})
        self.s.update_criterion(c["id"], {"name": "教育効果", "active": False})
        self.assertNotIn(c["id"], [x["id"] for x in self.s.list_criteria(include_inactive=False)])


class TestValidationHelpers(unittest.TestCase):
    def test_integer(self):
        self.assertEqual(V.integer({"a": "3"}, "a", "a"), 3)
        self.assertEqual(V.integer({"a": 3.0}, "a", "a"), 3)
        for bad in ("x", 3.5, True, [1]):
            with self.assertRaises(ValidationError):
                V.integer({"a": bad}, "a", "a")

    def test_text_rejects_nul(self):
        with self.assertRaises(ValidationError):
            V.text({"a": "x\x00y"}, "a", "a")


if __name__ == "__main__":
    unittest.main()
