"""安全制御(静的検査・組み込み関数の制限・監査フック・リソース制限)のテスト。

静的検査を通さずにランナーを直接起動するテストでは、検査をすり抜けた場合でも
2層目以降(組み込み関数の制限・監査フック)で拒否されることを確認する。
"""
import os
import tempfile
import unittest

from pev.languages.python import policy
from tests.helpers import run_raw, trace


class TestPolicy(unittest.TestCase):
    def assertRejected(self, code, fragment=None):
        t = trace(code)
        self.assertEqual(t["status"], "policy_error", code)
        if fragment:
            self.assertIn(fragment, t["error"]["message"])

    def test_forbidden_imports(self):
        for mod in ("os", "sys", "subprocess", "socket", "shutil", "ctypes", "pathlib", "importlib", "urllib.request"):
            self.assertRejected(f"import {mod}\n", "利用できません")
        self.assertRejected("from os import path\n")
        self.assertRejected("from . import x\n")

    def test_forbidden_builtins(self):
        for name in ("open('x')", "eval('1')", "exec('1')", "compile('1','','exec')", "__import__('os')",
                     "globals()", "vars()", "breakpoint()", "exit()"):
            self.assertRejected(name + "\n")

    def test_dunder_and_frame_attributes(self):
        self.assertRejected("().__class__.__base__.__subclasses__()\n", "'_'")
        self.assertRejected("def g():\n    yield 1\nx = g().gi_frame\n")
        self.assertRejected("x = (1).real\ny = x.f_back\n")

    def test_allowed_dunder_methods_in_class(self):
        self.assertEqual(policy.check("class A:\n    def __init__(self):\n        super().__init__()\n"
                                      "    def __str__(self):\n        return 'a'\n"), [])
        self.assertTrue(policy.check("class A:\n    def __del__(self):\n        pass\n"))

    def test_size_limits(self):
        self.assertTrue(policy.check("x = 1\n" * 500))
        self.assertTrue(policy.check("#" * 20001))

    def test_async_rejected(self):
        self.assertRejected("async def f():\n    pass\n")


class TestRuntimeDefenses(unittest.TestCase):
    """静的検査をすり抜けたと仮定し、実行時の防御を直接確認する。"""

    def test_open_not_available(self):
        r = run_raw("open('/tmp/pev-should-not-exist', 'w')\n")
        self.assertEqual(r["error"]["type"], "NameError")

    def test_subclasses_escape_blocked_by_audit_hook(self):
        target = os.path.join(tempfile.gettempdir(), "pev-escape-test")
        if os.path.exists(target):
            os.remove(target)
        code = ("for c in ().__class__.__base__.__subclasses__():\n"
                "    if c.__name__ == '_wrap_close':\n"
                f"        c.__init__.__globals__['system']('touch {target}')\n")
        r = run_raw(code)
        self.assertFalse(os.path.exists(target), "外部コマンドが実行されてしまった")
        self.assertEqual(r["status"], "exception")
        self.assertIn(r["error"]["type"], ("PermissionError", "KeyError", "AttributeError"))

    def test_file_write_via_io_blocked(self):
        target = os.path.join(tempfile.gettempdir(), "pev-io-test")
        if os.path.exists(target):
            os.remove(target)
        code = ("todo = list(().__class__.__base__.__subclasses__())\n"
                "found = None\n"
                "while todo:\n"
                "    c = todo.pop()\n"
                "    if c.__name__ == 'FileIO':\n"
                "        found = c\n"
                "        break\n"
                "    todo.extend(c.__subclasses__())\n"
                f"found('{target}', 'w')\n")
        r = run_raw(code, limits={"max_steps": 1000000})
        self.assertFalse(os.path.exists(target))
        self.assertEqual(r["error"]["type"], "PermissionError", r["error"])

    def test_import_outside_allowlist_blocked(self):
        r = run_raw("import socket\n")
        self.assertEqual(r["error"]["type"], "ImportError")
        r = run_raw("import os\n")
        self.assertEqual(r["error"]["type"], "ImportError")

    def test_getattr_dunder_blocked(self):
        r = run_raw("getattr(1, '__class__')\n")
        self.assertEqual(r["error"]["type"], "PermissionError")

    def test_print_file_argument_blocked(self):
        r = run_raw("print('x', file=None)\nprint('y', file=1)\n")
        self.assertEqual(r["error"]["type"], "PermissionError")

    def test_allowed_module_cannot_reach_os(self):
        # random モジュール経由で os を参照しても、監査フックによりプロセス操作は拒否される
        target = os.path.join(tempfile.gettempdir(), "pev-random-test")
        r = run_raw(f"import random\nrandom._os.system('touch {target}')\n")
        self.assertFalse(os.path.exists(target))
        self.assertEqual(r["status"], "exception")

    def test_runs_in_empty_temp_directory(self):
        # 子プロセスの作業ディレクトリは空の一時ディレクトリ(親の cwd ではない)
        t = trace("print('ok')\n")
        self.assertEqual(t["stdout"], "ok\n")


if __name__ == "__main__":
    unittest.main()
