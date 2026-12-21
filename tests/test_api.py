"""HTTP API の結合テスト(実サーバーを起動して検証)。"""
import json
import sqlite3
import unittest
from datetime import date, timedelta

from app.modules import all_migrations, build_registry
from tests.helpers import ServerTestCase

TODAY = date.today().isoformat()


class CrudTest(ServerTestCase):
    def test_project_crud_and_computed(self):
        p = self.ok("POST", "/api/v1/r/projects", {"title": "教材改訂", "status": "進行中", "tags": "Java, 研修"})
        self.assertEqual(p["progress"], 0)
        self.assertEqual(p["tags"], ["Java", "研修"])
        self.assertFalse(p["is_sample"])
        self.assertTrue(p["uid"])
        self.ok("POST", "/api/v1/r/tasks", {"title": "t1", "project_id": p["id"]})
        t2 = self.ok("POST", "/api/v1/r/tasks", {"title": "t2", "project_id": p["id"]})
        self.ok("PATCH", f"/api/v1/r/tasks/{t2['id']}", {"status": "完了"})
        got = self.ok("GET", f"/api/v1/r/projects/{p['id']}")
        self.assertEqual((got["task_total"], got["task_open"]), (2, 1))
        upd = self.ok("PATCH", f"/api/v1/r/projects/{p['id']}", {"status": "完了"})
        self.assertEqual(upd["progress"], 100)  # 完了時は進捗100%
        self.assertEqual(upd["title"], "教材改訂")  # 部分更新で他項目は保持

    def test_task_completed_at_set_and_cleared(self):
        t = self.ok("POST", "/api/v1/r/tasks", {"title": "x"})
        self.assertIsNone(t["completed_at"])
        t = self.ok("PATCH", f"/api/v1/r/tasks/{t['id']}", {"status": "完了"})
        self.assertTrue(t["completed_at"].startswith(TODAY))
        t = self.ok("PATCH", f"/api/v1/r/tasks/{t['id']}", {"status": "進行中"})
        self.assertIsNone(t["completed_at"])
        # completed_at は読み取り専用(クライアントから書き換え不可)
        status, data, _ = self.call("PATCH", f"/api/v1/r/tasks/{t['id']}", {"completed_at": "2000-01-01"})
        self.assertEqual(status, 200)
        self.assertIsNone(data["completed_at"])

    def test_validation_errors(self):
        status, data, _ = self.call("POST", "/api/v1/r/projects", {"title": "", "progress": 101, "due_date": "2026-02-30", "status": "不明"})
        self.assertEqual(status, 400)
        self.assertEqual(data["error"]["code"], "validation")
        self.assertEqual(set(data["error"]["fields"]), {"title", "progress", "due_date", "status"})
        status, data, _ = self.call("POST", "/api/v1/r/projects", {"title": "a", "start_date": "2026-05-02", "due_date": "2026-05-01"})
        self.assertEqual(status, 400)
        self.assertIn("due_date", data["error"]["fields"])
        status, data, _ = self.call("POST", "/api/v1/r/projects", {"title": "a", "unknown_field": 1})
        self.assertEqual(status, 400)
        status, data, _ = self.call("POST", "/api/v1/r/tasks", {"title": "a", "project_id": 9999})
        self.assertEqual(status, 400)
        self.assertIn("project_id", data["error"]["fields"])
        status, data, _ = self.call("POST", "/api/v1/r/projects", raw=b"{broken")
        self.assertEqual((status, data["error"]["code"]), (400, "invalid_json"))
        status, data, _ = self.call("POST", "/api/v1/r/projects", raw=b"[1,2]")
        self.assertEqual(status, 400)

    def test_learning_rules(self):
        plan = self.ok("POST", "/api/v1/r/learning_plans", {"title": "Java", "target_hours": 10})
        future = (date.today() + timedelta(days=1)).isoformat()
        status, data, _ = self.call("POST", "/api/v1/r/learning_logs", {"plan_id": plan["id"], "content": "x", "minutes": 30, "date": future})
        self.assertEqual(status, 400)
        self.assertIn("date", data["error"]["fields"])
        for minutes, expect in ((0, 400), (1, 201), (1440, 201), (1441, 400)):
            status, _, _ = self.call("POST", "/api/v1/r/learning_logs", {"plan_id": plan["id"], "content": "x", "minutes": minutes})
            self.assertEqual(status, expect, minutes)
        status, data, _ = self.call("POST", "/api/v1/r/learning_logs", {"content": "x", "minutes": 10})
        self.assertEqual(status, 400)  # 学習テーマ必須
        got = self.ok("GET", f"/api/v1/r/learning_plans/{plan['id']}")
        self.assertEqual((got["total_minutes"], got["log_count"]), (1441, 2))

    def test_books_rules(self):
        status, data, _ = self.call("POST", "/api/v1/r/books", {"title": "b", "total_pages": 100, "current_page": 101})
        self.assertEqual(status, 400)
        b = self.ok("POST", "/api/v1/r/books", {"title": "b", "total_pages": 100, "current_page": 10})
        b = self.ok("PATCH", f"/api/v1/r/books/{b['id']}", {"status": "読了"})
        self.assertEqual(b["current_page"], 100)
        for rating, expect in ((0, 400), (1, 201), (5, 201), (6, 400)):
            status, _, _ = self.call("POST", "/api/v1/r/books", {"title": "r", "rating": rating})
            self.assertEqual(status, expect, rating)

    def test_review_rules_and_summary(self):
        monday = date.today() - timedelta(days=date.today().weekday())
        tuesday = monday + timedelta(days=1)
        status, data, _ = self.call("POST", "/api/v1/r/reviews", {"title": "w", "period": "週次", "period_start": tuesday.isoformat()})
        self.assertEqual(status, 400)
        self.assertIn(monday.isoformat(), data["error"]["fields"]["period_start"])
        self.ok("POST", "/api/v1/r/reviews", {"title": "w", "period": "週次", "period_start": monday.isoformat()})
        status, data, _ = self.call("POST", "/api/v1/r/reviews", {"title": "w2", "period": "週次", "period_start": monday.isoformat()})
        self.assertEqual(status, 400)  # 同一期間の重複は不可
        plan = self.ok("POST", "/api/v1/r/learning_plans", {"title": "P"})
        self.ok("POST", "/api/v1/r/learning_logs", {"plan_id": plan["id"], "content": "c", "minutes": 45})
        t = self.ok("POST", "/api/v1/r/tasks", {"title": "done-task"})
        self.ok("PATCH", f"/api/v1/r/tasks/{t['id']}", {"status": "完了"})
        s = self.ok("GET", f"/api/v1/reviews-summary?period=%E9%80%B1%E6%AC%A1&start={TODAY}")
        self.assertEqual(s["start"], monday.isoformat())
        self.assertEqual(s["learning_minutes"], 45)
        self.assertEqual(len(s["tasks_completed"]), 1)
        self.assertIn("done-task", s["text"])
        status, _, _ = self.call("GET", "/api/v1/reviews-summary?period=x&start=2026-01-01")
        self.assertEqual(status, 400)
        # 月次: 月末日の計算(うるう年)
        s = self.ok("GET", "/api/v1/reviews-summary?period=%E6%9C%88%E6%AC%A1&start=2028-02-15")
        self.assertEqual((s["start"], s["end"]), ("2028-02-01", "2028-02-29"))
        s = self.ok("GET", "/api/v1/reviews-summary?period=%E6%9C%88%E6%AC%A1&start=2026-12-31")
        self.assertEqual((s["start"], s["end"]), ("2026-12-01", "2026-12-31"))


class ListTest(ServerTestCase):
    def setUp(self):
        super().setUp()
        for i, (title, prio, status) in enumerate([("Alpha Java", "低", "進行中"), ("Beta 研修", "高", "計画中"),
                                                    ("Gamma Java 100%", "中", "完了")]):
            self.ok("POST", "/api/v1/r/projects", {"title": title, "priority": prio, "status": status,
                                                   "tags": ["Java"] if "Java" in title else ["研修"],
                                                   "due_date": f"2026-0{i + 1}-01"})

    def items(self, query):
        return [x["title"] for x in self.ok("GET", "/api/v1/r/projects" + query)["items"]]

    def test_search_filter_sort(self):
        self.assertEqual(sorted(self.items("?q=Java")), ["Alpha Java", "Gamma Java 100%"])
        self.assertEqual(self.items("?q=Java%20Alpha"), ["Alpha Java"])  # AND 検索
        self.assertEqual(self.items("?q=100%25"), ["Gamma Java 100%"])  # % をワイルドカード扱いしない
        self.assertEqual(self.items("?q=_"), [])
        self.assertEqual(self.items("?status=%E5%AE%8C%E4%BA%86"), ["Gamma Java 100%"])
        self.assertEqual(sorted(self.items("?status=%E5%AE%8C%E4%BA%86|%E8%A8%88%E7%94%BB%E4%B8%AD")), ["Beta 研修", "Gamma Java 100%"])
        self.assertEqual(self.items("?tags=%E7%A0%94%E4%BF%AE"), ["Beta 研修"])
        # 優先度は定義順(高→中→低)で並ぶ
        self.assertEqual(self.items("?sort=priority&order=asc"), ["Beta 研修", "Gamma Java 100%", "Alpha Java"])
        self.assertEqual(self.items("?sort=due_date&order=desc"), ["Gamma Java 100%", "Beta 研修", "Alpha Java"])
        self.assertEqual(self.items("?due_date_from=2026-02-01&due_date_to=2026-02-28"), ["Beta 研修"])

    def test_pagination_and_bad_params(self):
        data = self.ok("GET", "/api/v1/r/projects?limit=2&offset=0&sort=title&order=asc")
        self.assertEqual((data["total"], len(data["items"])), (3, 2))
        data = self.ok("GET", "/api/v1/r/projects?limit=2&offset=2&sort=title&order=asc")
        self.assertEqual(len(data["items"]), 1)
        for q in ("?sort=evil;drop", "?order=sideways", "?status=%E4%B8%8D%E6%98%8E", "?limit=abc", "?due_date_from=2026-99-01"):
            status, _, _ = self.call("GET", "/api/v1/r/projects" + q)
            self.assertEqual(status, 400, q)
        status, _, _ = self.call("GET", "/api/v1/r/nothing")
        self.assertEqual(status, 404)
        status, _, _ = self.call("GET", "/api/v1/r/projects/abc")
        self.assertEqual(status, 400)
        status, _, _ = self.call("GET", "/api/v1/r/projects/99999")
        self.assertEqual(status, 404)

    def test_trash_restore_purge(self):
        p = self.ok("GET", "/api/v1/r/projects?q=Beta")["items"][0]
        t = self.ok("POST", "/api/v1/r/tasks", {"title": "child", "project_id": p["id"]})
        self.ok("DELETE", f"/api/v1/r/projects/{p['id']}")
        self.assertNotIn("Beta 研修", self.items(""))
        self.assertEqual(self.items("?trash=1"), ["Beta 研修"])
        status, _, _ = self.call("PATCH", f"/api/v1/r/projects/{p['id']}", {"title": "x"})
        self.assertEqual(status, 409)  # ゴミ箱内は編集不可
        child = self.ok("GET", f"/api/v1/r/tasks/{t['id']}")
        self.assertTrue(child["project_id__deleted"])
        self.ok("POST", f"/api/v1/r/projects/{p['id']}/restore")
        self.assertIn("Beta 研修", self.items(""))
        status, _, _ = self.call("DELETE", f"/api/v1/r/projects/{p['id']}?purge=1")
        self.assertEqual(status, 409)  # ゴミ箱外は完全削除不可
        self.ok("DELETE", f"/api/v1/r/projects/{p['id']}")
        self.ok("DELETE", f"/api/v1/r/projects/{p['id']}?purge=1")
        status, _, _ = self.call("GET", f"/api/v1/r/projects/{p['id']}")
        self.assertEqual(status, 404)
        self.assertIsNone(self.ok("GET", f"/api/v1/r/tasks/{t['id']}")["project_id"])  # 子は残り参照のみ解除

    def test_purge_blocked_by_required_reference(self):
        plan = self.ok("POST", "/api/v1/r/learning_plans", {"title": "P"})
        self.ok("POST", "/api/v1/r/learning_logs", {"plan_id": plan["id"], "content": "c", "minutes": 5})
        self.ok("DELETE", f"/api/v1/r/learning_plans/{plan['id']}")
        status, data, _ = self.call("DELETE", f"/api/v1/r/learning_plans/{plan['id']}?purge=1")
        self.assertEqual(status, 409)

    def test_concurrent_edit_detection(self):
        p = self.ok("GET", "/api/v1/r/projects?q=Alpha")["items"][0]
        status, _, _ = self.call("PATCH", f"/api/v1/r/projects/{p['id']}", {"title": "A2", "_expected_updated_at": "1999-01-01"})
        self.assertEqual(status, 409)
        self.ok("PATCH", f"/api/v1/r/projects/{p['id']}", {"title": "A2", "_expected_updated_at": p["updated_at"]})

    def test_global_search(self):
        self.ok("POST", "/api/v1/r/notes", {"title": "Javaの例外", "body": "try-with-resources"})
        data = self.ok("GET", "/api/v1/search?q=Java")
        kinds = {x["resource"] for x in data["items"]}
        self.assertEqual(kinds, {"projects", "notes"})
        self.assertEqual(self.ok("GET", "/api/v1/search?q=")["items"], [])


class SecurityTest(ServerTestCase):
    def test_csrf_header_required(self):
        status, data, _ = self.call("POST", "/api/v1/r/projects", {"title": "x"}, headers={"X-KC-Client": ""})
        self.assertEqual(status, 403)

    def test_host_header_checked(self):
        status, data, _ = self.call("GET", "/api/v1/meta", headers={"Host": "attacker.example:80"})
        self.assertEqual((status, data["error"]["code"]), (403, "forbidden_host"))
        status, _, _ = self.call("GET", "/api/v1/meta", headers={"Host": "localhost:1234"})
        self.assertEqual(status, 200)

    def test_security_headers_and_static(self):
        status, body, headers = self.call("GET", "/")
        self.assertEqual(status, 200)
        self.assertIn("NoWay Knowledge Cockpit", body)
        self.assertIn("default-src 'self'", headers["Content-Security-Policy"])
        self.assertEqual(headers["X-Content-Type-Options"], "nosniff")
        for path in ("/static/../app/config.py", "/static/%2e%2e/app/config.py", "/static/..%2fapp%2fconfig.py", "/etc/passwd"):
            status, _, _ = self.call("GET", path)
            self.assertEqual(status, 404, path)

    def test_backup_name_traversal_rejected(self):
        for name in ("..%2Fcockpit.db", "kc-x.db", "cockpit.db"):
            status, _, _ = self.call("POST", f"/api/v1/backups/{name}/restore")
            self.assertIn(status, (400, 404), name)
            status, _, _ = self.call("GET", f"/api/v1/backups/{name}/download")
            self.assertEqual(status, 404, name)

    def test_xss_payload_stored_as_text(self):
        payload = '<img src=x onerror="alert(1)">'
        p = self.ok("POST", "/api/v1/r/projects", {"title": payload})
        self.assertEqual(p["title"], payload)  # 保存はそのまま、表示側は textContent で描画

    def test_body_size_limit(self):
        # 本文を送る前にサーバーが 413 を返すことを、宣言サイズのみ大きい要求で確認する
        import socket
        with socket.create_connection(("127.0.0.1", self.port), timeout=5) as s:
            s.sendall(b"POST /api/v1/r/notes HTTP/1.1\r\nHost: 127.0.0.1\r\nX-KC-Client: t\r\n"
                      b"Content-Type: application/json\r\nContent-Length: 6000000\r\n\r\n{}")
            head = s.recv(4096).decode("latin-1")
        self.assertTrue(head.startswith("HTTP/1.1 413"), head[:40])
        self.assertIn("Connection: close", head)


class DataManagementTest(ServerTestCase):
    def test_export_import_roundtrip_to_new_instance(self):
        p = self.ok("POST", "/api/v1/r/projects", {"title": "移行PJ", "tags": ["移行"]})
        self.ok("POST", "/api/v1/r/tasks", {"title": "移行タスク", "project_id": p["id"], "status": "完了"})
        plan = self.ok("POST", "/api/v1/r/learning_plans", {"title": "移行学習"})
        self.ok("POST", "/api/v1/r/learning_logs", {"plan_id": plan["id"], "content": "c", "minutes": 20})
        self.ok("POST", "/api/v1/r/notes", {"title": "削除済みノート"})
        n = self.ok("GET", "/api/v1/r/notes")["items"][0]
        self.ok("DELETE", f"/api/v1/r/notes/{n['id']}")
        exported = self.ok("GET", "/api/v1/export")
        self.assertEqual(exported["format"], "noway-knowledge-cockpit-export")
        task = exported["data"]["tasks"][0]
        self.assertEqual(task["project_id__uid"], p["uid"])
        self.assertNotIn("project_id", task)

        # 別インスタンス(空のDB)へ取り込み
        self.restart_with_new_data()
        result = self.ok("POST", "/api/v1/import", exported)
        self.assertTrue(result["backup"].endswith("pre-import.db"))
        self.assertEqual(result["summary"]["tasks"]["created"], 1)
        tasks = self.ok("GET", "/api/v1/r/tasks")["items"]
        self.assertEqual(tasks[0]["project_id__title"], "移行PJ")
        self.assertTrue(tasks[0]["completed_at"])
        self.assertEqual(self.ok("GET", "/api/v1/r/learning_plans")["items"][0]["total_minutes"], 20)
        self.assertEqual(len(self.ok("GET", "/api/v1/r/notes?trash=1")["items"]), 1)  # 削除状態も保持
        # 再取込は重複しない(冪等)
        result = self.ok("POST", "/api/v1/import", exported)
        self.assertEqual(result["summary"]["tasks"], {"created": 0, "updated": 0, "skipped": 1})
        self.assertEqual(self.ok("GET", "/api/v1/r/tasks")["total"], 1)

    def restart_with_new_data(self):
        import shutil
        import tempfile
        from pathlib import Path
        self.stop()
        shutil.rmtree(self.tmp, ignore_errors=True)
        self.tmp = Path(tempfile.mkdtemp(prefix="kc-test-"))
        self.start()

    def test_import_rejects_invalid_files_atomically(self):
        for bad in ({}, {"format": "other"}, {"format": "noway-knowledge-cockpit-export", "format_version": 99, "data": {}},
                    {"format": "noway-knowledge-cockpit-export", "format_version": 1, "data": {"unknown": []}},
                    {"format": "noway-knowledge-cockpit-export", "format_version": 1, "data": {"projects": [{"uid": "bad uid"}]}}):
            status, _, _ = self.call("POST", "/api/v1/import", bad)
            self.assertEqual(status, 400, bad)
        # 途中で不正なレコードがあれば全体をロールバック
        payload = {"format": "noway-knowledge-cockpit-export", "format_version": 1, "data": {"projects": [
            {"uid": "valid-uid-00001", "title": "ok"}, {"uid": "valid-uid-00002", "title": "", "status": "進行中"}]}}
        status, data, _ = self.call("POST", "/api/v1/import", payload)
        self.assertEqual(status, 400)
        self.assertIn("2件目", data["error"]["fields"]["file"])
        self.assertEqual(self.ok("GET", "/api/v1/r/projects")["total"], 0)

    def test_samples_are_separated_from_real_data(self):
        real = self.ok("POST", "/api/v1/r/notes", {"title": "実データのメモ"})
        r = self.ok("POST", "/api/v1/samples")
        self.assertGreater(sum(v["created"] for v in r["summary"].values()), 30)
        sample_projects = self.ok("GET", "/api/v1/r/projects?sample=sample")["items"]
        self.assertTrue(sample_projects and all(p["is_sample"] for p in sample_projects))
        self.assertEqual([n["title"] for n in self.ok("GET", "/api/v1/r/notes?sample=real")["items"]], ["実データのメモ"])
        # 実データからサンプルを参照していても、削除で実データは消えない
        self.ok("PATCH", f"/api/v1/r/notes/{real['id']}", {"project_id": sample_projects[0]["id"]})
        dash = self.ok("GET", "/api/v1/dashboard")
        self.assertGreater(dash["sample_count"], 0)
        self.assertTrue(dash["projects"])
        # 読み込みを2回行っても重複しない
        self.ok("POST", "/api/v1/samples")
        self.assertEqual(self.ok("GET", "/api/v1/r/projects?sample=sample")["total"], len(sample_projects))
        removed = self.ok("DELETE", "/api/v1/samples")
        self.assertTrue(removed["backup"].endswith("pre-sample.db"))
        self.assertEqual(self.ok("GET", "/api/v1/dashboard")["sample_count"], 0)
        notes = self.ok("GET", "/api/v1/r/notes")["items"]
        self.assertEqual([(n["title"], n["project_id"]) for n in notes], [("実データのメモ", None)])
        # エクスポートは既定でサンプルを含まない
        self.ok("POST", "/api/v1/samples")
        exported = self.ok("GET", "/api/v1/export")
        self.assertTrue(all(not x["is_sample"] for recs in exported["data"].values() for x in recs))
        self.assertGreater(len(self.ok("GET", "/api/v1/export?include_sample=1")["data"]["projects"]), 0)

    def test_sample_dates_are_relative_to_today(self):
        self.ok("POST", "/api/v1/samples")
        dash = self.ok("GET", "/api/v1/dashboard")
        self.assertTrue(dash["today"]["tasks"], "サンプルの今日のタスクが表示される")
        reviews = self.ok("GET", "/api/v1/r/reviews?period=%E9%80%B1%E6%AC%A1")["items"]
        for r in reviews:  # 週次の開始日は月曜に正規化されている
            self.assertEqual(date.fromisoformat(r["period_start"]).weekday(), 0)

    def test_backup_and_restore(self):
        self.ok("POST", "/api/v1/r/projects", {"title": "バックアップ前"})
        b = self.ok("POST", "/api/v1/backups")
        self.ok("POST", "/api/v1/r/projects", {"title": "バックアップ後"})
        names = [x["name"] for x in self.ok("GET", "/api/v1/backups")["items"]]
        self.assertIn(b["name"], names)
        r = self.ok("POST", f"/api/v1/backups/{b['name']}/restore")
        self.assertTrue(r["safety_backup"].endswith("pre-restore.db"))
        titles = [p["title"] for p in self.ok("GET", "/api/v1/r/projects")["items"]]
        self.assertEqual(titles, ["バックアップ前"])
        # 復元前の状態にも戻せる
        self.ok("POST", f"/api/v1/backups/{r['safety_backup']}/restore")
        titles = sorted(p["title"] for p in self.ok("GET", "/api/v1/r/projects")["items"])
        self.assertEqual(titles, ["バックアップ前", "バックアップ後"])
        status, body, headers = self.call("GET", f"/api/v1/backups/{b['name']}/download")
        self.assertEqual(status, 200)
        self.assertTrue(body.startswith(b"SQLite format 3"))

    def test_restore_rejects_corrupt_backup(self):
        bdir = self.config.backup_dir
        bdir.mkdir(parents=True, exist_ok=True)
        (bdir / "kc-20200101-000000-manual.db").write_bytes(b"not a database" * 100)
        status, data, _ = self.call("POST", "/api/v1/backups/kc-20200101-000000-manual.db/restore")
        self.assertEqual(status, 400)
        self.ok("GET", "/api/v1/r/projects")  # 現在のDBは無傷

    def test_csv_export(self):
        self.ok("POST", "/api/v1/r/projects", {"title": 'カンマ,と"引用符"', "tags": ["a", "b"]})
        status, text, headers = self.call("GET", "/api/v1/export?format=csv&resource=projects")
        self.assertEqual(status, 200)
        self.assertTrue(text.startswith("\ufeff"))
        self.assertIn('"カンマ,と""引用符"""', text)
        self.assertIn("a, b", text)


class PersistenceTest(ServerTestCase):
    def test_restart_keeps_data_and_migrations_idempotent(self):
        self.ok("POST", "/api/v1/r/projects", {"title": "永続化"})
        self.restart()
        self.assertEqual(self.ok("GET", "/api/v1/r/projects")["items"][0]["title"], "永続化")
        self.assertFalse(any("マイグレーション" in m for m in self.app.startup_messages))

    def test_new_migration_creates_backup_first(self):
        self.ok("POST", "/api/v1/r/projects", {"title": "既存"})
        self.stop()
        # 新しい版のマイグレーションを擬似的に追加
        from app import modules
        from app.modules import projects as pmod
        original = list(pmod.MIGRATIONS)
        pmod.MIGRATIONS.append(("projects", 2, "ALTER TABLE projects ADD COLUMN extra_note TEXT"))
        try:
            self.start()
            self.assertTrue(any("pre-migration" in m for m in self.app.startup_messages), self.app.startup_messages)
            self.assertEqual(self.ok("GET", "/api/v1/r/projects")["items"][0]["title"], "既存")
            self.assertEqual(self.ok("GET", "/api/v1/meta")["schema"]["projects"], 2)
        finally:
            pmod.MIGRATIONS[:] = original
        del modules

    def test_auto_backup_rotation_keeps_manual(self):
        from app import db as dbmod
        bdir = self.config.backup_dir
        manual = dbmod.create_backup(self.config.db_path, bdir, "manual")
        for _ in range(5):
            dbmod.auto_backup(self.config.db_path, bdir, keep=2, interval_hours=0)
        autos = list(bdir.glob("*-auto.db"))
        self.assertEqual(len(autos), 2)
        self.assertTrue(manual.exists())


class SchemaConsistencyTest(unittest.TestCase):
    """項目定義(Field)とテーブル定義(マイグレーション)が一致していることを確認する。"""

    def test_fields_match_columns(self):
        conn = sqlite3.connect(":memory:")
        self.addCleanup(conn.close)
        for _, _, sql in all_migrations():
            for stmt in [s for s in sql.split(";") if s.strip()]:
                conn.execute(stmt)
        registry = build_registry()
        for res in registry.resources.values():
            cols = {r[1] for r in conn.execute(f"PRAGMA table_info({res.table})")}
            for f in res.fields:
                self.assertIn(f.name, cols, f"{res.name}.{f.name}")
            for c in ("id", "uid", "is_sample", "created_at", "updated_at", "deleted_at"):
                self.assertIn(c, cols)
            for f in res.ref_fields:
                self.assertIn(f.ref, registry.resources)

    def test_meta_is_json_serializable(self):
        registry = build_registry()
        json.dumps({k: r.meta() for k, r in registry.resources.items()}, ensure_ascii=False)


class AiTest(ServerTestCase):
    def test_local_provider(self):
        meta = self.ok("GET", "/api/v1/meta")
        self.assertEqual(meta["ai"]["provider"], "local")
        self.assertFalse(meta["ai"]["external"])
        text = "生成AIは業務効率を高める。一方で情報漏えいのリスクがある。生成AIの出力には誤りが含まれることがある。研修では生成AIのリスク管理を扱う。"
        r = self.ok("POST", "/api/v1/ai/assist", {"action": "summarize", "text": text})
        self.assertEqual(r["provider"], "local")
        self.assertTrue(r["result"].startswith("- "))
        r = self.ok("POST", "/api/v1/ai/assist", {"action": "keywords", "text": text})
        self.assertEqual(r["keywords"][0]["word"], "生成AI")
        r = self.ok("POST", "/api/v1/ai/assist", {"action": "prompt", "purpose": "教材作成", "title": "例外処理", "text": "演習3問"})
        self.assertIn("例外処理", r["result"])
        self.assertIn("演習3問", r["result"])
        r = self.ok("POST", "/api/v1/ai/assist", {"action": "run", "text": "hello"})
        self.assertEqual(r["result"], "")  # 外部AI無効時は送信しない
        status, _, _ = self.call("POST", "/api/v1/ai/assist", {"action": "unknown", "text": "x"})
        self.assertEqual(status, 400)
        status, _, _ = self.call("POST", "/api/v1/ai/assist", {"action": "summarize", "text": "x" * 50_001})
        self.assertEqual(status, 400)
        r = self.ok("POST", "/api/v1/ai/assist", {"action": "summarize", "text": ""})
        self.assertIn("要約できる文がありません", r["result"])

    def test_anthropic_requested_without_sdk_falls_back(self):
        from app.services.ai_provider import AIProvider
        p = AIProvider("anthropic")
        try:
            import anthropic  # noqa: F401
            has_sdk = True
        except ImportError:
            has_sdk = False
        if not has_sdk:
            self.assertEqual(p.active, "local")
            self.assertTrue(p.status()["note"])
        self.assertEqual(p.assist("keywords", "生成AI 生成AI 研修")["provider"] in ("local", "anthropic"), True)


if __name__ == "__main__":
    unittest.main()


class FakeAnthropicTest(unittest.TestCase):
    """外部AI経路を、偽の anthropic モジュールで検証する(実通信なし)。"""

    def _provider(self, behavior):
        import sys
        import types

        class Block:
            def __init__(self, text):
                self.type, self.text = "text", text

        class Resp:
            def __init__(self, stop_reason, text=""):
                self.stop_reason, self.content = stop_reason, [Block(text)]

        calls = []

        class Messages:
            def create(self, **kw):
                calls.append(kw)
                if behavior == "error":
                    raise RuntimeError("network down")
                if behavior == "refusal":
                    return Resp("refusal")
                return Resp("end_turn", "生成結果")

        class Client:
            def __init__(self):
                self.beta = types.SimpleNamespace(messages=Messages())

        fake = types.ModuleType("anthropic")
        fake.Anthropic = Client
        sys.modules["anthropic"] = fake
        try:
            from app.services.ai_provider import AIProvider
            return AIProvider("anthropic", "claude-opus-5-5"), calls
        finally:
            del sys.modules["anthropic"]

    def test_success_and_request_shape(self):
        p, calls = self._provider("ok")
        self.assertEqual(p.active, "anthropic")
        r = p.assist("run", "プロンプト")
        self.assertEqual((r["provider"], r["result"]), ("anthropic", "生成結果"))
        self.assertEqual(calls[0]["model"], "claude-opus-5-5")
        self.assertEqual(calls[0]["messages"][0]["content"], "プロンプト")

    def test_refusal_and_error_fall_back(self):
        p, _ = self._provider("refusal")
        self.assertIn("refusal", p.assist("run", "x")["error"])
        p, _ = self._provider("error")
        r = p.assist("summarize", "生成AIは便利である。生成AIには誤りもある。研修で扱う。最後に検証が大切である。")
        self.assertEqual(r["provider"], "local")  # 失敗時はローカル要約へフォールバック
        self.assertIn("ローカル処理", r["note"])
        self.assertTrue(p.assist("run", "x")["error"])
