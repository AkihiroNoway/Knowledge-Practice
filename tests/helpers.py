"""テスト共通: 一時ディレクトリにデータを置き、実サーバーを別スレッドで起動する。"""
from __future__ import annotations

import json
import shutil
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from app.config import Config
from app.core import App
from app.server import make_server


class ServerTestCase(unittest.TestCase):
    """各テストクラスごとに独立したデータディレクトリとサーバーを用意する。"""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="kc-test-"))
        self.start()

    def tearDown(self):
        self.stop()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def start(self):
        self.config = Config(data_dir=self.tmp, port=0)
        self.app = App(self.config)
        self.server = make_server(self.app, host="127.0.0.1", port=0, quiet=True)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def stop(self):
        self.server.shutdown()
        self.server.server_close()

    def restart(self):
        self.stop()
        self.start()

    # ---- HTTP
    def call(self, method: str, path: str, body=None, headers: dict | None = None, raw: bytes | None = None):
        url = f"http://127.0.0.1:{self.port}{path}"
        data = raw if raw is not None else (json.dumps(body).encode("utf-8") if body is not None else None)
        hdrs = {"Content-Type": "application/json"}
        if method != "GET":
            hdrs["X-KC-Client"] = "test"
        hdrs.update(headers or {})
        req = urllib.request.Request(url, data=data, method=method, headers=hdrs)
        try:
            with urllib.request.urlopen(req, timeout=10) as res:
                raw_body = res.read()
                ctype = res.headers.get("Content-Type", "")
                if not (ctype.startswith("text/") or "json" in ctype):
                    return res.status, raw_body, res.headers
                text = raw_body.decode("utf-8")
                return res.status, (json.loads(text) if "json" in ctype and text else text), res.headers
        except urllib.error.HTTPError as err:
            text = err.read().decode("utf-8")
            try:
                payload = json.loads(text)
            except ValueError:
                payload = text
            return err.code, payload, err.headers

    def ok(self, method, path, body=None, expect=(200, 201)):
        status, data, _ = self.call(method, path, body)
        self.assertIn(status, expect if isinstance(expect, tuple) else (expect,), f"{method} {path} -> {status} {data}")
        return data
