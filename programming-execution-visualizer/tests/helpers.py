import json
import os
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from pev.core.sandbox import Limits  # noqa: E402
from pev.languages import get  # noqa: E402

RUNNER = os.path.join(ROOT, "pev", "languages", "python", "runner.py")


def trace(code, stdin="", **limits):
    return get("python").run(code, stdin, Limits(**limits))


def run_raw(code, stdin="", limits=None, timeout=20):
    """静的検査を通さずにランナーを直接起動する(多層防御の2層目以降を検証するため)。"""
    req = json.dumps({"code": code, "stdin": stdin, "limits": limits or {}}).encode()
    proc = subprocess.run([sys.executable, "-I", "-S", RUNNER], input=req, capture_output=True, timeout=timeout,
                          cwd=os.path.join(ROOT, "tests"))
    return json.loads(proc.stdout.decode())


def lines(t):
    return [s["line"] for s in t["steps"] if s["event"] == "line"]


def decisions(t):
    return [d for s in t["steps"] for d in s.get("decisions", [])]
