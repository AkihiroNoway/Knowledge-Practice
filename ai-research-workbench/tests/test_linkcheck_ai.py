"""リンク検査(ローカルHTTPサーバーで検証)と AI 機能(モックAPIで検証)。"""
import json
import os
import socket
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import helpers  # noqa: F401  (sys.path 設定)
from workbench import ai
from workbench.linkcheck import check_many, check_url

PROXY_VARS = ["http_proxy", "https_proxy", "HTTP_PROXY", "HTTPS_PROXY", "all_proxy", "ALL_PROXY"]


class _Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _route(self, head):
        p = self.path
        if p == "/ok":
            self._reply(200)
        elif p == "/missing":
            self._reply(404)
        elif p == "/gone":
            self._reply(410)
        elif p == "/forbidden":
            self._reply(403)
        elif p == "/nohead":
            self._reply(405 if head else 200)
        elif p == "/redirect":
            self.send_response(302)
            self.send_header("Location", "/ok")
            self.send_header("Content-Length", "0")
            self.end_headers()
        else:
            self._reply(500)

    def _reply(self, code):
        body = b"x" * 10
        self.send_response(code)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command == "GET":
            self.wfile.write(body)

    def do_HEAD(self):
        self._route(True)

    def do_GET(self):
        self._route(False)

    # AI API モック
    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(length))
        self.server.last = {"path": self.path, "headers": self.headers, "body": body}
        if self.path == "/v1/chat/completions":
            res = {"choices": [{"message": {"content": "OpenAI回答 " + body["messages"][0]["content"]}}]}
        elif self.path == "/v1/messages":
            if body["messages"][0]["content"] == "refuse":
                res = {"stop_reason": "refusal", "content": []}
            else:
                res = {"stop_reason": "end_turn", "content": [{"type": "text", "text": "Claude回答"}]}
        elif self.path.startswith("/v1beta/models/"):
            res = {"candidates": [{"content": {"parts": [{"text": "Gemini"}, {"text": "回答"}]}}]}
        else:
            self.send_response(401)
            self.send_header("Content-Length", "9")
            self.end_headers()
            self.wfile.write(b"bad token")
            return
        data = json.dumps(res).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


class LocalServerCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.saved_env = {k: os.environ.pop(k) for k in list(os.environ) if k in PROXY_VARS or k.startswith(("OPENAI_", "ANTHROPIC_", "GEMINI_", "WORKBENCH_"))}
        cls.srv = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        cls.base = "http://127.0.0.1:%d" % cls.srv.server_address[1]
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()
        for k in list(os.environ):
            if k.startswith(("OPENAI_", "ANTHROPIC_", "GEMINI_", "WORKBENCH_")):
                del os.environ[k]
        os.environ.update(cls.saved_env)


class LinkCheckTests(LocalServerCase):
    def test_status_classification(self):
        b = self.base
        self.assertEqual(check_url(b + "/ok")[0], "正常")
        self.assertEqual(check_url(b + "/missing")[0], "リンク切れ")
        self.assertEqual(check_url(b + "/gone")[0], "リンク切れ")
        self.assertEqual(check_url(b + "/forbidden")[0], "エラー")
        self.assertEqual(check_url(b + "/nohead")[0], "正常")  # HEAD 拒否 → GET で再試行
        st, detail = check_url(b + "/redirect")
        self.assertEqual(st, "リダイレクト")
        self.assertIn("/ok", detail)

    def test_unreachable_and_unsupported(self):
        s = socket.socket()
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
        s.close()  # 確実に閉じているポート
        self.assertEqual(check_url("http://127.0.0.1:%d/" % port, timeout=2)[0], "到達不能")
        self.assertEqual(check_url("ftp://example.com/")[0], "対象外")
        self.assertEqual(check_url("")[0], "対象外")

    def test_check_many_deduplicates(self):
        res = check_many([self.base + "/ok", self.base + "/ok", self.base + "/missing", None])
        self.assertEqual(set(res), {self.base + "/ok", self.base + "/missing"})


class AITests(LocalServerCase):
    def setUp(self):
        for k in list(os.environ):
            if k.startswith(("OPENAI_", "ANTHROPIC_", "GEMINI_", "WORKBENCH_")):
                del os.environ[k]

    def test_disabled_by_default(self):
        st = ai.provider_status()
        self.assertFalse(st["enabled"])
        self.assertFalse(any(p["ready"] for p in st["providers"].values()))
        self.assertEqual(st["providers"]["Claude"]["model"], "claude-opus-5-5")
        with self.assertRaises(ai.AIError):
            ai.call_provider("Claude", "hello")

    def test_status_never_contains_keys(self):
        os.environ["ANTHROPIC_API_KEY"] = "sk-secret-value"
        self.assertNotIn("sk-secret-value", json.dumps(ai.provider_status()))

    def test_env_file_loading(self):
        with helpers.TempDir() as d:
            path = os.path.join(d, ".env")
            with open(path, "w", encoding="utf-8") as fh:
                fh.write("# comment\nWORKBENCH_ENABLE_AI_API=1\nOPENAI_MODEL='m1'\nbroken line\n")
            os.environ["OPENAI_MODEL"] = "preset"
            ai.load_env_file(path)
            self.assertEqual(os.environ["WORKBENCH_ENABLE_AI_API"], "1")
            self.assertEqual(os.environ["OPENAI_MODEL"], "preset")  # 既存の環境変数を優先
        ai.load_env_file(None)  # 存在しない場合も例外にならない

    def _enable(self):
        os.environ.update({
            "WORKBENCH_ENABLE_AI_API": "1",
            "OPENAI_API_KEY": "k1", "OPENAI_MODEL": "gpt-test", "OPENAI_BASE_URL": self.base + "/v1",
            "ANTHROPIC_API_KEY": "k2", "ANTHROPIC_BASE_URL": self.base,
            "GEMINI_API_KEY": "k3", "GEMINI_MODEL": "gem-test", "GEMINI_BASE_URL": self.base + "/v1beta",
        })

    def test_providers_with_mock(self):
        self._enable()
        self.assertEqual(ai.call_provider("ChatGPT", "質問"), ("gpt-test", "OpenAI回答 質問"))
        self.assertEqual(self.srv.last["headers"]["Authorization"], "Bearer k1")
        self.assertEqual(ai.call_provider("Claude", "質問"), ("claude-opus-5-5", "Claude回答"))
        self.assertEqual(self.srv.last["headers"]["x-api-key"], "k2")
        self.assertEqual(self.srv.last["headers"]["anthropic-version"], "2023-06-01")
        self.assertEqual(ai.call_provider("Gemini", "質問"), ("gem-test", "Gemini\n回答"))
        self.assertTrue(self.srv.last["path"].endswith("/models/gem-test:generateContent"))

    def test_provider_errors(self):
        self._enable()
        with self.assertRaises(ai.AIError):
            ai.call_provider("Claude", "refuse")
        with self.assertRaises(ai.AIError):
            ai.call_provider("Claude", "   ")
        with self.assertRaises(ai.AIError):
            ai.call_provider("Unknown", "x")
        os.environ["OPENAI_BASE_URL"] = self.base + "/wrong"
        with self.assertRaises(ai.AIError) as cm:
            ai.call_provider("ChatGPT", "x")
        self.assertIn("401", str(cm.exception))
        del os.environ["GEMINI_MODEL"]
        with self.assertRaises(ai.AIError):
            ai.call_provider("Gemini", "x")

    def test_analyze_responses(self):
        res = ai.analyze_responses([
            {"id": 1, "provider": "A", "response": "学習効果は可能性があると考えられる。出典 https://example.com/x 。成績は20%向上した。"},
            {"id": 2, "provider": "B", "response": "学習効果は必ず高まる。すべての学習者に絶対に効く。"},
        ], registered_urls=["https://example.com/x/"])
        a, b = res["responses"]
        self.assertEqual(a["urls"], [{"url": "https://example.com/x", "registered": True}])
        self.assertGreaterEqual(a["hedges"], 2)
        self.assertGreaterEqual(b["assertive"], 3)
        self.assertTrue(a["numeric_statements"])
        self.assertIn("学習効果", res["common_terms"])
        self.assertNotIn("https", res["common_terms"])
        self.assertTrue(any("断定" in n for n in res["notes"]))
        self.assertEqual(ai.analyze_responses([])["responses"], [])


if __name__ == "__main__":
    unittest.main()
