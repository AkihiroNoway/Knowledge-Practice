"""Python アダプター: 静的検査 → 子プロセスでトレース → 後処理(差分・制御構造・解説)。"""

import os
import time

from ...core import diff
from ...core.sandbox import BusyError, Limits, python_child_argv, run_child
from ..base import TRACE_SCHEMA, TRACE_VERSION, LanguageAdapter, empty_trace
from . import explain, policy

RUNNER_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "runner.py")


class PythonAdapter(LanguageAdapter):
    id = "python"
    name = "Python"
    available = True
    note = "Python 3 のコードを1ステップずつ実行・可視化します。"
    file_extension = ".py"

    def check(self, code):
        """構文と安全性の静的検査。問題があれば (status, error) を返す。"""
        try:
            problems = policy.check(code)
        except SyntaxError as e:
            return "syntax_error", {
                "type": "SyntaxError", "message": e.msg, "line": e.lineno, "col": e.offset,
                "hint": "文法の誤りがあります。かっこ・コロン(:)・字下げ・引用符の閉じ忘れを確認しましょう。"}
        if problems:
            problems.sort(key=lambda p: p.line)
            return "policy_error", {
                "type": "PolicyError", "message": problems[0].message, "line": problems[0].line,
                "problems": [p.to_dict() for p in problems],
                "hint": "学習用実行環境の安全のため、一部の機能は使えません。"}
        return None, None

    def run(self, code, stdin, limits: Limits):
        code = code.replace("\r\n", "\n").replace("\r", "\n")
        status, error = self.check(code)
        if status:
            return empty_trace(self.id, code, status, error)
        started = time.monotonic()
        try:
            result = run_child(python_child_argv(RUNNER_PATH),
                               {"code": code, "stdin": stdin or "", "limits": limits.to_dict()}, limits)
        except BusyError as e:
            return empty_trace(self.id, code, "busy", {"type": "Busy", "message": str(e), "line": None})
        if not result.ok:
            return empty_trace(self.id, code, "internal_error",
                               {"type": "ExecutionError", "message": result.error, "line": None})
        raw = result.payload
        steps = raw.get("steps", [])
        final_status, final_error = raw.get("status", "ok"), raw.get("error")
        if final_error and final_error.get("type") in explain.EXCEPTION_HINT:
            final_error["hint"] = explain.EXCEPTION_HINT[final_error["type"]]
        info = explain.SourceInfo(code)
        for idx, step in enumerate(steps):
            step["index"] = idx
        diff.compute_changes(steps)
        explain.annotate_control_flow(steps, info)
        explain.explain_steps(steps, info, final_status, final_error)
        self._mark_previous_lines(steps)
        if final_status == "exception" and steps:
            # 例外で終了した場合、例外が最初に発生したステップを記録する
            for step in steps:
                if step["event"] == "exception":
                    final_error["step"] = step["index"]
                    break
        return {
            "schema": TRACE_SCHEMA, "version": TRACE_VERSION, "language": self.id, "source": code,
            "status": final_status, "error": final_error, "stdout": raw.get("stdout", ""), "steps": steps,
            "meta": {"step_count": len(steps), "duration_ms": int((time.monotonic() - started) * 1000),
                     "limits": limits.to_dict()},
        }

    @staticmethod
    def _mark_previous_lines(steps):
        """各ステップに「直前に実行した行」(同じ画面上で薄く表示する)を記録する。"""
        last_line = None
        for step in steps:
            step["prev_line"] = last_line
            if step["event"] in ("line", "exception"):
                last_line = step["line"]
            elif step["event"] == "call":
                last_line = None
