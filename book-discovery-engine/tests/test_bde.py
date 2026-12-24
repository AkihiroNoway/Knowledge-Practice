import contextlib
import datetime as dt
import io
import os
import sqlite3
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from bde import db, ndl, outputs, repo  # noqa: E402
from bde.cli import main  # noqa: E402
from bde.explore import find_path, principle_map  # noqa: E402
from bde.importer import import_csv, import_json  # noqa: E402
from bde.knowledge import knowledge_gaps, knowledge_state, overlap_pairs  # noqa: E402
from bde.plan import purchase_candidates, reading_plan, theme_lists  # noqa: E402
from bde.recommend import STRATEGIES, recommend  # noqa: E402
from bde.sample import load_sample  # noqa: E402

FIXTURE = os.path.join(os.path.dirname(__file__), "fixtures", "ndl_opensearch_sample.xml")


def mem():
    return db.connect(":memory:")


class SampleCase(unittest.TestCase):
    def setUp(self):
        self.conn = mem()
        self.ids = load_sample(self.conn)
        self.lib = repo.load_library(self.conn)

    def tearDown(self):
        self.conn.close()


class TestRepo(unittest.TestCase):
    def test_isbn_normalize(self):
        self.assertEqual(repo.normalize_isbn("978-4-00-000000-0"), "9784000000000")
        # ISBN-10 → ISBN-13 変換(チェックディジット再計算)
        self.assertEqual(repo.normalize_isbn("0-306-40615-2"), "9780306406157")
        with self.assertRaises(ValueError):
            repo.normalize_isbn("978-4-00-000000-1")

    def test_category_and_status_validation(self):
        c = mem()
        bid = repo.add_book(c, "T", category="textbook", status="既読")
        b = repo.load_library(c).books[bid]
        self.assertEqual((b.category, b.status), ("体系的教科書", "read"))
        with self.assertRaises(ValueError):
            repo.add_book(c, "X", category="雑誌")
        with self.assertRaises(sqlite3.IntegrityError):
            c.execute("INSERT INTO books(title, category) VALUES ('Y', '雑誌')")

    def test_relation_validation(self):
        c = mem()
        a, b = repo.add_book(c, "A"), repo.add_book(c, "B")
        with self.assertRaises(ValueError):
            repo.add_relation(c, a, b, "unknown")
        with self.assertRaises(ValueError):
            repo.add_relation(c, a, 999, "sequel")

    def test_all_managed_items_roundtrip(self):
        c = mem()
        bid = repo.add_book(c, "T", authors=["著者1", "著者2"], publisher="出版社", fields=["分野"],
                            covers=["概念A:3"], prerequisites=["概念B:1"], principles=["原理C:2"],
                            category="原典", difficulty=5, owned=True, want=True, purpose="目的")
        repo.mark_read(c, bid, read_on="2026-12-01", gained=["概念A:2"], note="学び")
        b = repo.load_library(c).books[bid]
        self.assertEqual(b.authors, ["著者1", "著者2"])
        self.assertEqual(b.publisher, "出版社")
        self.assertEqual(b.covers, {"概念A": 3, "原理C": 2})
        self.assertEqual(b.prerequisites, {"概念B": 1})
        self.assertEqual(b.gained, {"概念A": 2})
        self.assertEqual(b.gained_notes, {"概念A": "学び"})
        self.assertTrue(b.owned and b.want and b.is_read)
        self.assertEqual(repo.load_library(c).topics["原理C"], "principle")


class TestKnowledge(SampleCase):
    def test_knowledge_state_has_evidence(self):
        ks = knowledge_state(self.lib)
        self.assertEqual(ks.known("フィードバック"), 2)
        self.assertEqual(ks.known("プログラミング"), 3)
        self.assertEqual(ks.known("確率論"), 0)
        for t in ks.level:
            self.assertTrue(ks.evidence[t], t)

    def test_gained_overrides_covers_inference(self):
        # 既読10は gained を記録済みなので covers(教育設計:3)からの推定は使わない
        ks = knowledge_state(self.lib)
        self.assertTrue(all("扱う内容から推定" not in e for e in ks.evidence["教育設計"]))

    def test_gaps(self):
        gaps = {g["topic"]: g for g in knowledge_gaps(self.lib)}
        self.assertIn("確率論", gaps)
        self.assertEqual(gaps["確率論"]["required_level"], 2)
        self.assertIn(self.ids[6], gaps["確率論"]["covering_books"])
        self.assertNotIn("微分積分", gaps)  # 既読で充足

    def test_overlap(self):
        pairs = {tuple(p["books"]) for p in overlap_pairs(self.lib)}
        self.assertIn((self.ids[1], self.ids[13]), pairs)


class TestRecommend(SampleCase):
    def test_excludes_read_and_sorted(self):
        for s in STRATEGIES:
            recs = recommend(self.lib, strategy=s, limit=0)
            self.assertTrue(all(not r.book.is_read for r in recs))
            scores = [r.score for r in recs]
            self.assertEqual(scores, sorted(scores, reverse=True))
            self.assertTrue(all(0 <= x <= 1 for x in scores))

    def test_no_self_referential_gap_reason(self):
        for r in recommend(self.lib, limit=0):
            for reason in r.reasons:
                if reason.startswith("知識不足"):
                    self.assertNotIn(f"「{r.book.title}」の前提", reason)

    def test_missing_data_is_not_scored(self):
        r = {x.book.id: x for x in recommend(self.lib, limit=0)}
        # 6 は前提知識未登録 → readiness は評価対象外
        self.assertIsNone(r[self.ids[6]].axes["readiness"])
        self.assertTrue(any("評価対象外" in c for c in r[self.ids[6]].cautions))
        # 11 には既読・読みたい書籍との関係がない(未読の前提書のみ)→ connection は評価対象外
        self.assertIsNone(r[self.ids[11]].axes["connection"])

    def test_overlap_penalized(self):
        r = {x.book.id: x for x in recommend(self.lib, limit=0)}
        self.assertEqual(r[self.ids[13]].axes["novelty"], 0.0)
        self.assertTrue(any("既知" in c for c in r[self.ids[13]].cautions))

    def test_reasons_reference_existing_records(self):
        titles = {b.title for b in self.lib.books.values()}
        for r in recommend(self.lib, limit=0):
            for reason in r.reasons + r.cautions:
                for quoted in __import__("re").findall(r"(?:既読|書籍|前提書)「([^」]+)」", reason):
                    self.assertIn(quoted, titles, reason)

    def test_scope(self):
        self.assertTrue(all(not r.book.owned for r in recommend(self.lib, scope="buy", limit=0)))
        self.assertTrue(all(r.book.owned for r in recommend(self.lib, scope="owned", limit=0)))

    def test_explore_strategy_prefers_cross_field(self):
        top = recommend(self.lib, strategy="explore", limit=3)
        self.assertTrue(all(r.axes["cross_field"] == 1.0 for r in top))

    def test_empty_library(self):
        self.assertEqual(recommend(repo.load_library(mem())), [])


class TestExploreAndPlan(SampleCase):
    def test_principle_map(self):
        pm = {p["topic"]: p for p in principle_map(self.lib)}
        self.assertIn("フィードバック", pm)
        self.assertEqual(set(pm["フィードバック"]["fields"]), {"工学", "教育学", "生物学"})

    def test_path(self):
        path = find_path(self.lib, self.ids[10], self.ids[11])
        self.assertIsNotNone(path)
        self.assertEqual(path[0][0], ("book", self.ids[10]))
        self.assertEqual(path[-1][2], ("book", self.ids[11]))

    def test_plan_respects_prerequisites(self):
        p = reading_plan(self.lib, count=6, start=dt.date(2027, 1, 4))
        order = [r["book"] for r in p["rows"]]
        self.assertLess(order.index(self.ids[4]), order.index(self.ids[3]))   # 力学入門 → 解析力学
        self.assertLess(order.index(self.ids[6]), order.index(self.ids[11]))  # 統計 → 機械学習
        # 日程は連続し重ならない
        for a, b in zip(p["rows"], p["rows"][1:]):
            self.assertEqual(dt.date.fromisoformat(a["end"]) + dt.timedelta(days=1), dt.date.fromisoformat(b["start"]))

    def test_plan_adds_prerequisite_book(self):
        p = reading_plan(self.lib, book_ids=[self.ids[3]], start=dt.date(2027, 1, 4))
        self.assertEqual([r["book"] for r in p["rows"]], [self.ids[4], self.ids[3]])
        self.assertTrue(p["notes"])

    def test_plan_unknown_pages_assumption_is_stated(self):
        p = reading_plan(self.lib, theme="物理の学び直し", start=dt.date(2027, 1, 4))
        row = [r for r in p["rows"] if r["book"] == self.ids[14]][0]
        self.assertIn("仮定", row["basis"])

    def test_plan_cycle(self):
        c = mem()
        a = repo.add_book(c, "A", pages=20)
        b = repo.add_book(c, "B", pages=20)
        repo.add_relation(c, a, b, "prerequisite_of")
        repo.add_relation(c, b, a, "prerequisite_of")
        p = reading_plan(repo.load_library(c), book_ids=[a, b])
        self.assertEqual(len(p["rows"]), 2)
        self.assertTrue(any("循環" in n for n in p["notes"]))

    def test_purchase_only_unowned(self):
        recs = purchase_candidates(self.lib)
        self.assertTrue(recs)
        self.assertTrue(all(not r.book.owned and not r.book.is_read for r in recs))

    def test_theme_order_by_stage(self):
        t = {x["theme"]: x for x in theme_lists(self.lib)}["物理の学び直し"]
        cats = [self.lib.books[i].category for i, _ in t["books"]]
        self.assertEqual(cats, ["入門", "入門", "体系的教科書", "原典"])


class TestIO(SampleCase):
    def test_json_roundtrip(self):
        text = outputs.export_json(self.lib)
        c2 = mem()
        import_json(c2, text)
        lib2 = repo.load_library(c2)
        self.assertEqual(len(lib2.books), len(self.lib.books))
        self.assertEqual(len(lib2.relations), len(self.lib.relations))
        self.assertEqual(lib2.interests, self.lib.interests)
        self.assertEqual(
            [r.book.title for r in recommend(lib2, limit=0)],
            [r.book.title for r in recommend(self.lib, limit=0)],
        )

    def test_csv_import(self):
        with tempfile.NamedTemporaryFile("w", suffix=".csv", delete=False, encoding="utf-8") as f:
            f.write("title,authors,fields,category,difficulty,owned,status,covers,prerequisites,principles\n")
            f.write("CSV本,著者X;著者Y,数学,入門,2,1,未読,集合:2;論理:1,,抽象化:1\n")
            path = f.name
        c = mem()
        ids = import_csv(c, path)
        os.unlink(path)
        b = repo.load_library(c).books[ids[0]]
        self.assertEqual(b.authors, ["著者X", "著者Y"])
        self.assertEqual(b.covers, {"集合": 2, "論理": 1, "抽象化": 1})
        self.assertTrue(b.owned)

    def test_markdown_outputs(self):
        rep = outputs.md_report(self.lib, start=dt.date(2027, 1, 4))
        for h in ("次に読む候補", "知識不足", "読書計画", "購入候補", "読書テーマ別", "分野横断の共通原理", "内容重複", "知識体系"):
            self.assertIn(h, rep)
        self.assertIn("価格・在庫・販売状況は管理していません", rep)


class TestNDL(unittest.TestCase):
    def setUp(self):
        with open(FIXTURE, "rb") as f:
            self.recs = ndl.parse_opensearch(f.read(), retrieved_at="2026-12-21T00:00:00")

    def test_parse(self):
        r = self.recs[0]
        self.assertEqual(r["title"], "架空の書名")  # dc:title を優先
        self.assertEqual(r["authors"], ["架空 太郎", "架空 花子"])
        self.assertEqual(r["publisher"], "架空出版")
        self.assertEqual(r["isbn"], "978-4-00-000000-0")
        self.assertEqual(r["pages"], 245)
        self.assertEqual(r["ndc"], "NDC10: 410")

    def test_missing_fields_stay_none(self):
        r = self.recs[1]
        self.assertEqual(r["title"], "項目が欠けた架空の書名")
        for k in ("publisher", "published", "isbn", "pages", "ndc"):
            self.assertIsNone(r[k], k)
        self.assertEqual(r["authors"], [])

    def test_apply_does_not_overwrite_manual(self):
        c = mem()
        bid = repo.add_book(c, "手入力の書名", authors=["手入力著者"], publisher="手入力出版", pages=100)
        ndl.apply_record(c, self.recs[0], book_id=bid)
        b = repo.load_library(c).books[bid]
        self.assertEqual((b.title, b.authors, b.publisher, b.pages), ("手入力の書名", ["手入力著者"], "手入力出版", 100))
        self.assertEqual(b.isbn, "9784000000000")  # 空欄のみ補完
        self.assertEqual(b.bib_source, "ndlsearch")
        self.assertEqual(b.bib_retrieved_at, "2026-12-21T00:00:00")

    def test_add_from_record(self):
        c = mem()
        bid = ndl.apply_record(c, self.recs[1])
        b = repo.load_library(c).books[bid]
        self.assertIsNone(b.publisher)
        self.assertIsNone(b.isbn)
        self.assertEqual(b.bib_source, "ndlsearch")

    def test_error_response(self):
        xml = (b'<?xml version="1.0" encoding="UTF-8"?><error><code>429</code>'
               b'<message>Too Many Requests</message></error>')
        with self.assertRaises(ndl.NDLError) as cm:
            ndl.parse_opensearch(xml)
        self.assertEqual(cm.exception.code, "429")

    def test_build_url(self):
        u = ndl.build_url(isbn="9784000000000", cnt=999)
        self.assertTrue(u.startswith("https://ndlsearch.ndl.go.jp/api/opensearch?"))
        self.assertIn("cnt=500", u)
        with self.assertRaises(ValueError):
            ndl.build_url()


class TestCLI(unittest.TestCase):
    def run_cli(self, *args):
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            code = main(["--db", self.db, *args])
        return code, out.getvalue()

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = os.path.join(self.tmp.name, "t.db")

    def tearDown(self):
        self.tmp.cleanup()

    def test_workflow(self):
        self.assertEqual(self.run_cli("sample")[0], 0)
        self.assertEqual(self.run_cli("sample")[0], 2)  # 二重投入防止
        code, out = self.run_cli("add", "新しい本", "-a", "著者", "-c", "実務書", "-d", "3", "-f", "情報科学",
                                 "--covers", "確率論:2", "--want")
        self.assertEqual(code, 0)
        for cmd in (["recommend"], ["recommend", "--json"], ["gaps"], ["knowledge"], ["overlaps"],
                    ["explore", "principles"], ["explore", "book", "1"], ["explore", "path", "1", "11"],
                    ["plan", "--start", "2027-01-04"], ["purchase", "--csv"], ["themes"], ["list", "--want"],
                    ["show", "15"], ["read", "15", "-g", "確率論:2"], ["export"]):
            code, out = self.run_cli(*cmd)
            self.assertEqual(code, 0, f"{cmd}: {out}")
        code, out = self.run_cli("report", "--dir", os.path.join(self.tmp.name, "out"), "--start", "2027-01-04")
        self.assertEqual(code, 0)
        for f in ("report.md", "reading_plan.csv", "purchase_candidates.csv", "theme_lists.csv"):
            self.assertTrue(os.path.exists(os.path.join(self.tmp.name, "out", f)))

    def test_errors_are_reported(self):
        self.assertEqual(self.run_cli("show", "99")[0], 2)
        self.assertEqual(self.run_cli("add", "X", "-c", "雑誌")[0], 2)

    def test_lookup_from_file(self):
        code, out = self.run_cli("lookup", "--from-file", FIXTURE, "--add", "1")
        self.assertEqual(code, 0)
        self.assertIn("国立国会図書館サーチ", out)


if __name__ == "__main__":
    unittest.main()
