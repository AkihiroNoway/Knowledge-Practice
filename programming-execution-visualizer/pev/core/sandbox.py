"""子プロセスでトレーサーを実行する、言語非依存の実行器。

- 一時ディレクトリを作業ディレクトリにし、環境変数を最小化して起動する。
- 親プロセス側でも実時間タイムアウトを設け、超過時は強制終了する。
- 子プロセスの出力サイズに上限を設ける。
"""

import json
import os
import subprocess
import sys
import tempfile
import threading
from dataclasses import dataclass, field

# 同時実行数の上限(サーバー全体)
_RUN_SEMAPHORE = threading.BoundedSemaphore(2)


@dataclass
class Limits:
    max_steps: int = 1000
    max_output: int = 20000          # 標準出力の最大文字数
    cpu_seconds: int = 5
    wall_seconds: int = 5
    memory_mb: int = 512
    recursion: int = 200
    max_result_bytes: int = 30 * 1024 * 1024

    def to_dict(self):
        return {
            "max_steps": self.max_steps, "max_output": self.max_output, "cpu_seconds": self.cpu_seconds,
            "wall_seconds": self.wall_seconds, "memory_mb": self.memory_mb, "recursion": self.recursion,
        }


@dataclass
class SandboxResult:
    ok: bool
    payload: dict = field(default_factory=dict)
    error: str = ""


class BusyError(RuntimeError):
    pass


def run_child(argv, request, limits: Limits):
    """argv で子プロセスを起動し、request(JSON)を標準入力に渡して JSON 結果を受け取る。"""
    if not _RUN_SEMAPHORE.acquire(timeout=10):
        raise BusyError("他の実行が混み合っています。しばらくしてから再実行してください。")
    try:
        with tempfile.TemporaryDirectory(prefix="pev-run-") as workdir:
            env = {"PYTHONIOENCODING": "utf-8", "PYTHONDONTWRITEBYTECODE": "1", "LANG": "C.UTF-8"}
            if os.name == "nt":
                env["SYSTEMROOT"] = os.environ.get("SYSTEMROOT", "C:\\Windows")
            kwargs = {}
            if os.name == "posix":
                kwargs["start_new_session"] = True
            proc = subprocess.Popen(
                argv, cwd=workdir, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                stderr=subprocess.PIPE, **kwargs)
            data = json.dumps(request, ensure_ascii=False).encode("utf-8")
            try:
                out, err = proc.communicate(data, timeout=limits.wall_seconds + 5)
            except subprocess.TimeoutExpired:
                _kill(proc)
                proc.communicate()
                return SandboxResult(False, error="実行時間の上限を超えたため強制終了しました。")
            if len(out) > limits.max_result_bytes:
                return SandboxResult(False, error="トレース結果が大きすぎます。ステップ数や出力を減らしてください。")
            if not out:
                msg = "実行環境が異常終了しました。"
                if proc.returncode is not None and proc.returncode < 0:
                    msg += f"(シグナル {-proc.returncode}: メモリやCPUの上限を超えた可能性があります)"
                tail = err.decode("utf-8", "replace").strip().splitlines()[-3:]
                if tail:
                    msg += " 詳細: " + " / ".join(tail)
                return SandboxResult(False, error=msg)
            try:
                return SandboxResult(True, payload=json.loads(out.decode("utf-8")))
            except (ValueError, UnicodeDecodeError):
                return SandboxResult(False, error="実行結果を読み取れませんでした。")
    finally:
        _RUN_SEMAPHORE.release()


def _kill(proc):
    try:
        if os.name == "posix":
            import signal
            os.killpg(proc.pid, signal.SIGKILL)
        else:
            proc.kill()
    except (ProcessLookupError, PermissionError, OSError):
        try:
            proc.kill()
        except OSError:
            pass


def python_child_argv(script_path):
    """隔離モード(-I)・site 無効(-S)で Python を起動する引数。"""
    return [sys.executable, "-I", "-S", "-X", "utf8", script_path]
