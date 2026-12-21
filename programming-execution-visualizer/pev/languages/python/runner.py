"""子プロセス内で学習者のコードをトレース実行するランナー。

このファイルは親プロセス(サーバー)から `python -I -S runner.py` として起動される。
標準入力で JSON {code, stdin, limits} を受け取り、標準出力に生トレース JSON を1回だけ書き出す。

設計上の要点:
- sys.settrace で line / call / return / exception イベントを捕捉し、各時点の状態を丸ごと保存する。
- 状態は言語非依存のトレース形式(docs/TRACE_FORMAT.md)で表現する。
  値はプリミティブならインライン、それ以外はヒープ上のオブジェクトへの参照 {"ref": n}。
- ステップ上限・出力上限・時間上限に達したら、その時点までの結果を書き出して即終了する。
- リソース制限・監査フック・組み込み関数の制限で、ファイル・ネットワーク・プロセス操作を拒否する。
  (完全な隔離は保証しない。詳細は ARCHITECTURE.md の「安全性」を参照)
"""

import ast
import builtins
import io
import json
import os
import signal
import sys

USER_FILENAME = "<user_code>"

# 学習者が import してよいモジュール(副作用やI/Oのない標準ライブラリに限定)
ALLOWED_MODULES = (
    "math", "random", "string", "collections", "itertools", "functools",
    "statistics", "fractions", "decimal", "copy", "heapq", "bisect",
    "dataclasses", "typing", "enum", "re", "datetime", "operator",
)

# 実行中に許可しない監査イベント(前方一致)
BLOCKED_AUDIT_PREFIXES = (
    "open", "os.", "socket.", "subprocess.", "shutil.", "ctypes.", "urllib.",
    "http.", "ftplib.", "smtplib.", "telnetlib.", "webbrowser.", "pty.",
    "sys._getframe", "sys.settrace", "sys.setprofile", "sys.addaudithook",
    "sys._current_frames", "code.__new__", "function.__new__", "marshal.",
    "pickle.", "glob.", "tempfile.", "sqlite3.", "winreg.", "_winapi.",
    "msvcrt.", "mmap.", "fcntl.", "resource.", "signal.", "syslog.",
    "builtins.input", "cpython.run_", "exec", "compile", "import",
    "gc.get_referrers", "gc.get_referents", "gc.get_objects", "object.__getattr__",
    "object.__setattr__", "object.__delattr__",
)

PRIMITIVE_TYPES = (int, float, complex, bool, str, type(None))
MAX_STR = 200
MAX_ITEMS = 100
MAX_HEAP_PER_STEP = 300


class _State:
    in_user = False      # True の間だけ監査フックが拒否判定を行う
    started = False      # 学習者コードの実行開始後 True
    finished = False


STATE = _State()
_REAL_STDOUT_FD = 1


def _emit_and_exit(result):
    """結果を書き出して即時終了する(ユーザーコードに制御を戻さない)。"""
    STATE.in_user = False
    STATE.finished = True
    try:
        sys.settrace(None)
    except Exception:
        pass
    data = json.dumps(result, ensure_ascii=False).encode("utf-8")
    view = memoryview(data)
    while view:
        n = os.write(_REAL_STDOUT_FD, view)
        view = view[n:]
    os._exit(0)


def _audit_hook(event, args):
    if not STATE.in_user:
        return
    for prefix in BLOCKED_AUDIT_PREFIXES:
        if prefix.endswith("."):
            hit = event.startswith(prefix)
        else:
            hit = event == prefix or event.startswith(prefix + ".")
        if hit:
            raise PermissionError(f"この操作は学習用実行環境では許可されていません: {event}")


class LimitedOutput(io.TextIOBase):
    """print の出力をメモリに貯め、上限を超えたら打ち切る。"""

    def __init__(self, limit, on_overflow):
        self.parts = []
        self.size = 0
        self.limit = limit
        self.on_overflow = on_overflow

    def writable(self):
        return True

    def write(self, s):
        if not isinstance(s, str):
            raise TypeError("write() argument must be str")
        self.parts.append(s)
        self.size += len(s)
        if self.size > self.limit:
            self.on_overflow()
        return len(s)

    def getvalue(self):
        return "".join(self.parts)


class Tracer:
    def __init__(self, code, stdin_text, limits):
        self.code = code
        self.limits = limits
        self.max_steps = int(limits.get("max_steps", 1000))
        self.max_depth = int(limits.get("recursion", 200))
        self.depth = 0
        self.steps = []
        self.heap_ids = {}        # id(obj) -> 連番
        self.keep_alive = []      # id の再利用を防ぐため参照を保持する
        self.frame_ids = {}       # id(frame) -> 連番
        self.frame_keep = []
        self.pending_exception = {}
        self.stdout = LimitedOutput(int(limits.get("max_output", 20000)), self._output_overflow)
        self.stdin_lines = stdin_text.splitlines()
        self.stdin_pos = 0
        self.module_globals = None
        self.stmt_at_line = {}
        self.last_exception = None
        try:
            tree = ast.parse(code)
            for node in ast.walk(tree):
                if isinstance(node, (ast.If, ast.While)):
                    self.stmt_at_line.setdefault(node.lineno, node)
        except SyntaxError:
            pass

    # ---- 終了処理 ------------------------------------------------------
    def result(self, status, error=None):
        return {
            "status": status,
            "steps": self.steps,
            "stdout": self.stdout.getvalue(),
            "error": error,
        }

    def _output_overflow(self):
        self._stop("output_limit", "出力が上限を超えたため実行を打ち切りました。")

    def _stop(self, status, message):
        error = {"type": "ExecutionLimit", "message": message, "line": self.steps[-1]["line"] if self.steps else None,
                 "limit": status}
        _emit_and_exit(self.result(status, error))

    # ---- 値のエンコード ---------------------------------------------------
    def encode(self, value, heap):
        if isinstance(value, bool) or value is None:
            return {"t": type(value).__name__ if value is not None else "None", "v": value}
        if type(value) is int:
            if abs(value) < 2 ** 53:
                return {"t": "int", "v": value}
            text = repr(value) if value.bit_length() < 4000 else "(非常に大きな整数)"
            return {"t": "int", "v": text if len(text) <= MAX_STR else text[:MAX_STR] + "…", "big": True}
        if type(value) is float:
            if value != value or value in (float("inf"), float("-inf")):
                return {"t": "float", "v": repr(value), "special": True}
            return {"t": "float", "v": value}
        if type(value) is str:
            if len(value) > MAX_STR:
                return {"t": "str", "v": value[:MAX_STR], "truncated": True, "len": len(value)}
            return {"t": "str", "v": value}
        if type(value) is complex:
            return {"t": "complex", "v": repr(value)}
        ref = self._heap_id(value)
        if ref not in heap and len(heap) < MAX_HEAP_PER_STEP:
            heap[ref] = None  # 循環参照対策の仮登録
            heap[ref] = self.encode_heap(value, heap)
        return {"ref": ref}

    def _heap_id(self, value):
        key = id(value)
        if key not in self.heap_ids:
            self.heap_ids[key] = len(self.heap_ids) + 1
            self.keep_alive.append(value)
        return self.heap_ids[key]

    def encode_heap(self, value, heap):
        tp = type(value)
        if tp in (list, tuple, set, frozenset):
            items = list(value)
            if tp in (set, frozenset):
                try:
                    items = sorted(items, key=repr)
                except Exception:
                    pass
            enc = [self.encode(v, heap) for v in items[:MAX_ITEMS]]
            return {"type": tp.__name__, "items": enc, "len": len(items),
                    "truncated": len(items) > MAX_ITEMS}
        if tp is dict:
            entries = []
            for i, (k, v) in enumerate(value.items()):
                if i >= MAX_ITEMS:
                    break
                entries.append([self.encode(k, heap), self.encode(v, heap)])
            return {"type": "dict", "entries": entries, "len": len(value), "truncated": len(value) > MAX_ITEMS}
        if tp.__name__ == "function":
            code = value.__code__
            params = list(code.co_varnames[:code.co_argcount + code.co_kwonlyargcount])
            return {"type": "function", "name": value.__name__, "params": params,
                    "line": code.co_firstlineno if code.co_filename == USER_FILENAME else None}
        if tp.__name__ in ("builtin_function_or_method", "method-wrapper"):
            return {"type": "builtin", "name": getattr(value, "__name__", "?")}
        if tp.__name__ == "method":
            return {"type": "method", "name": value.__func__.__name__}
        if tp.__name__ == "module":
            return {"type": "module", "name": value.__name__}
        if isinstance(value, type):
            return {"type": "class", "name": value.__name__}
        if tp is range:
            return {"type": "range", "repr": repr(value)}
        if tp.__module__ == "builtins" and tp.__name__ in ("generator", "list_iterator", "range_iterator",
                                                             "dict_keyitems", "zip", "map", "filter", "enumerate"):
            return {"type": "other", "class": tp.__name__, "repr": f"<{tp.__name__}>"}
        # ユーザー定義クラスのインスタンス
        attrs = None
        try:
            d = object.__getattribute__(value, "__dict__")
            if isinstance(d, dict):
                attrs = [[k, self.encode(v, heap)] for k, v in list(d.items())[:MAX_ITEMS]]
        except Exception:
            attrs = None
        if attrs is not None and getattr(tp, "__module__", "") == "__main__":
            return {"type": "object", "class": tp.__name__, "attrs": attrs}
        try:
            text = repr(value) if getattr(tp, "__module__", "") != "__main__" else f"<{tp.__name__}>"
        except Exception:
            text = f"<{tp.__name__}>"
        if len(text) > MAX_STR:
            text = text[:MAX_STR] + "…"
        return {"type": "other", "class": tp.__name__, "repr": text}

    # ---- フレーム ------------------------------------------------------
    def frame_id(self, frame):
        key = id(frame)
        if key not in self.frame_ids:
            self.frame_ids[key] = len(self.frame_ids) + 1
            self.frame_keep.append(frame)
        return self.frame_ids[key]

    def snapshot_frames(self, frame, heap):
        frames = []
        f = frame
        while f is not None:
            if f.f_code.co_filename == USER_FILENAME and f.f_code.co_name not in (
                    "<genexpr>", "<listcomp>", "<dictcomp>", "<setcomp>"):
                frames.append(f)
            f = f.f_back
        frames.reverse()  # 外側(グローバル)から内側へ
        out = []
        for f in frames:
            is_module = f.f_code.co_name == "<module>"
            if is_module:
                variables = self._filter_globals(f.f_globals)
            else:
                variables = {}
                local_names = list(f.f_code.co_varnames) + list(f.f_code.co_cellvars) + list(f.f_code.co_freevars)
                f_locals = f.f_locals
                for name in local_names:
                    if name in f_locals and not name.startswith("."):
                        variables[name] = f_locals[name]
                for name, val in f_locals.items():
                    if name not in variables and not name.startswith("__") and not name.startswith("."):
                        variables[name] = val
            encoded = [[name, self.encode(val, heap)] for name, val in variables.items()]
            entry = {
                "id": self.frame_id(f),
                "name": "<module>" if is_module else f.f_code.co_name,
                "kind": "global" if is_module else ("class" if self._is_class_body(f) else "function"),
                "line": f.f_lineno,
                "vars": encoded,
            }
            if not is_module:
                free = [n for n in f.f_code.co_freevars]
                if free:
                    entry["free_vars"] = free
                used_globals = [n for n in f.f_code.co_names if n in f.f_globals and not n.startswith("__")
                                and n not in variables]
                if used_globals:
                    entry["globals_used"] = used_globals[:20]
            out.append(entry)
        return out

    @staticmethod
    def _is_class_body(frame):
        return "__qualname__" in frame.f_locals and "__module__" in frame.f_locals and \
            frame.f_code.co_name != "<module>"

    @staticmethod
    def _filter_globals(g):
        result = {}
        for name, val in g.items():
            if name.startswith("__"):
                continue
            result[name] = val
        return result

    # ---- 条件式の安全な評価(表示用) --------------------------------------
    def eval_condition(self, frame, node):
        test = node.test
        if not _is_pure_expr(test):
            return None
        names = {}
        for n in ast.walk(test):
            if isinstance(n, ast.Name) and n.id != "len":
                if n.id in frame.f_locals:
                    v = frame.f_locals[n.id]
                elif n.id in frame.f_globals:
                    v = frame.f_globals[n.id]
                else:
                    return None
                if not _is_plain_data(v):
                    return None
                names[n.id] = v
        try:
            expr = ast.Expression(body=test)
            ast.fix_missing_locations(expr)
            value = eval(compile(expr, "<cond>", "eval"), {"__builtins__": {"len": len}}, dict(names))
        except Exception:
            return None
        heap = {}
        return {
            "src": ast.get_source_segment(self.code, test) or "",
            "value": bool(value),
            "raw": self.encode(value, heap) if isinstance(value, PRIMITIVE_TYPES) else None,
            "names": [[k, _short_repr(v)] for k, v in names.items()],
        }

    # ---- トレース本体 ----------------------------------------------------
    def record(self, frame, event, arg):
        if len(self.steps) >= self.max_steps:
            self._stop("step_limit", f"ステップ数が上限({self.max_steps})に達したため実行を打ち切りました。"
                                     "無限ループになっていないか確認してください。")
        heap = {}
        frames = self.snapshot_frames(frame, heap)
        step = {
            "event": event,
            "line": frame.f_lineno,
            "frame_id": self.frame_id(frame),
            "func": frame.f_code.co_name,
            "frames": frames,
            "heap": {str(k): v for k, v in heap.items() if v is not None},
            "stdout_len": len(self.stdout.getvalue()),
        }
        if event == "return":
            step["return_value"] = self.encode(arg, heap)
            step["heap"] = {str(k): v for k, v in heap.items() if v is not None}
            if self.pending_exception.pop(step["frame_id"], False):
                step["by_exception"] = True
                step.pop("return_value", None)
        elif event == "exception":
            exc_type, exc_value, _tb = arg
            step["exception"] = {"type": exc_type.__name__, "message": _safe_str(exc_value)}
            self.pending_exception[step["frame_id"]] = True
            self.last_exception = step
        elif event == "line":
            self.pending_exception.pop(step["frame_id"], None)
            node = self.stmt_at_line.get(frame.f_lineno)
            if node is not None:
                cond = self.eval_condition(frame, node)
                if cond is not None:
                    step["condition"] = cond
                    step["heap"] = {str(k): v for k, v in heap.items() if v is not None}
        self.steps.append(step)

    def trace(self, frame, event, arg):
        was = STATE.in_user
        STATE.in_user = False  # フレーム属性へのアクセス自体が監査対象のため、まず判定を止める
        try:
            code = frame.f_code
            if code.co_filename != USER_FILENAME or code.co_name in (
                    "<genexpr>", "<listcomp>", "<dictcomp>", "<setcomp>"):
                return None
            if event == "call":
                self.depth += 1
                if self.depth > self.max_depth:
                    self._stop_recursion()
            elif event == "return":
                self.depth -= 1
            if event == "call" and code.co_name == "<module>":
                pass
            elif event in ("line", "call", "return", "exception"):
                self.record(frame, event, arg)
            return self.trace
        except RecursionError:
            # トレーサー自身がスタック上限に達した場合も、それまでの結果を返して終了する
            self._stop_recursion()
        finally:
            STATE.in_user = True if STATE.started else was

    def _stop_recursion(self):
        error = {"type": "RecursionError", "line": self.steps[-1]["line"] if self.steps else None,
                 "message": f"関数の呼び出しが深くなりすぎました(上限 {self.max_depth} 段)。"}
        _emit_and_exit(self.result("exception", error))

    # ---- 入出力 ----------------------------------------------------------
    def fake_input(self, prompt=""):
        prompt = str(prompt)
        self.stdout.write(prompt)
        if self.stdin_pos >= len(self.stdin_lines):
            raise EOFError("入力データがありません(「標準入力」欄に入力値を書いてください)")
        line = self.stdin_lines[self.stdin_pos]
        self.stdin_pos += 1
        # 入力値は標準出力には書かない(リダイレクト時の Python と同じ動作。判定結果と一致させるため)
        return line


def _short_repr(v):
    try:
        text = repr(v)
    except Exception:
        text = "?"
    return text if len(text) <= 60 else text[:60] + "…"


def _safe_str(v):
    try:
        return str(v)
    except Exception:
        return "?"


_PURE_NODES = (ast.Expression, ast.Name, ast.Load, ast.Constant, ast.Compare, ast.BoolOp, ast.UnaryOp,
               ast.BinOp, ast.Subscript, ast.Slice, ast.Tuple, ast.List, ast.cmpop, ast.boolop, ast.unaryop,
               ast.operator, ast.expr_context)


def _is_pure_expr(node):
    for n in ast.walk(node):
        if isinstance(n, ast.Call):
            if not (isinstance(n.func, ast.Name) and n.func.id == "len" and len(n.args) == 1 and not n.keywords):
                return False
            continue
        if isinstance(n, ast.BinOp) and isinstance(n.op, ast.Pow):
            return False
        if not isinstance(n, _PURE_NODES):
            return False
    return True


def _is_plain_data(v, depth=0):
    if isinstance(v, PRIMITIVE_TYPES) and type(v) in PRIMITIVE_TYPES:
        return True
    if depth > 2:
        return False
    if type(v) in (list, tuple):
        return len(v) <= 1000 and all(_is_plain_data(x, depth + 1) for x in v[:50])
    if type(v) is dict:
        return len(v) <= 1000
    if type(v) in (set, frozenset):
        return len(v) <= 1000
    return False


SAFE_BUILTIN_NAMES = (
    "abs", "all", "any", "ascii", "bin", "bool", "bytearray", "bytes", "callable", "chr", "classmethod",
    "complex", "dict", "divmod", "enumerate", "filter", "float", "format", "frozenset", "hasattr", "hash",
    "hex", "id", "int", "isinstance", "issubclass", "iter", "len", "list", "map", "max", "min", "next",
    "object", "oct", "ord", "pow", "print", "property", "range", "repr", "reversed", "round", "set",
    "slice", "sorted", "staticmethod", "str", "sum", "super", "tuple", "type", "zip", "NotImplemented",
    "Ellipsis", "True", "False", "None", "__build_class__", "__name__",
)


def _safe_getattr(obj, name, *default):
    if not isinstance(name, str) or name.startswith("_"):
        raise PermissionError("'_' で始まる属性へのアクセスは許可されていません")
    return getattr(obj, name, *default)


def _safe_setattr(obj, name, value):
    if not isinstance(name, str) or name.startswith("_"):
        raise PermissionError("'_' で始まる属性へのアクセスは許可されていません")
    return setattr(obj, name, value)


def _safe_delattr(obj, name):
    if not isinstance(name, str) or name.startswith("_"):
        raise PermissionError("'_' で始まる属性へのアクセスは許可されていません")
    return delattr(obj, name)


def make_builtins(tracer):
    safe = {}
    for name in SAFE_BUILTIN_NAMES:
        if hasattr(builtins, name):
            safe[name] = getattr(builtins, name)
    # 例外クラスはすべて利用可
    for name in dir(builtins):
        obj = getattr(builtins, name)
        if isinstance(obj, type) and issubclass(obj, BaseException):
            safe[name] = obj
    safe["getattr"] = _safe_getattr
    safe["setattr"] = _safe_setattr
    safe["delattr"] = _safe_delattr
    safe["input"] = tracer.fake_input

    real_import = builtins.__import__

    def safe_import(name, globals=None, locals=None, fromlist=(), level=0):
        root = name.split(".")[0]
        if level != 0 or root not in ALLOWED_MODULES:
            raise ImportError(f"モジュール '{name}' はこの学習環境では利用できません")
        was = STATE.in_user
        STATE.in_user = False
        try:
            return real_import(name, globals, locals, fromlist, level)
        finally:
            STATE.in_user = was

    safe["__import__"] = safe_import

    def safe_print(*args, sep=" ", end="\n", file=None, flush=False):
        if file is not None:
            raise PermissionError("print の file 引数はこの学習環境では使えません")
        builtins.print(*args, sep=sep, end=end, file=tracer.stdout)

    safe["print"] = safe_print
    return safe


def apply_resource_limits(limits):
    try:
        import resource
    except ImportError:
        return False
    cpu = int(limits.get("cpu_seconds", 5))
    mem = int(limits.get("memory_mb", 512)) * 1024 * 1024

    def setlim(kind, soft, hard=None):
        try:
            cur_soft, cur_hard = resource.getrlimit(kind)
            hard = soft if hard is None else hard
            if cur_hard != resource.RLIM_INFINITY:
                hard = min(hard, cur_hard)
                soft = min(soft, hard)
            resource.setrlimit(kind, (soft, hard))
        except (ValueError, OSError):
            pass

    setlim(resource.RLIMIT_CPU, cpu, cpu + 1)
    setlim(resource.RLIMIT_AS, mem)
    setlim(resource.RLIMIT_FSIZE, 0)
    if hasattr(resource, "RLIMIT_NPROC"):
        setlim(resource.RLIMIT_NPROC, 0)
    setlim(resource.RLIMIT_CORE, 0)
    return True


def main():
    raw = sys.stdin.buffer.read()
    req = json.loads(raw.decode("utf-8"))
    code = req["code"]
    limits = req.get("limits", {})
    tracer = Tracer(code, req.get("stdin", ""), limits)

    # 許可モジュールを事前に読み込む(制限後はファイルを開けないため)
    import importlib
    for mod in ALLOWED_MODULES:
        try:
            importlib.import_module(mod)
        except Exception:
            pass

    try:
        code_obj = compile(code, USER_FILENAME, "exec")
    except SyntaxError as e:
        _emit_and_exit(tracer.result("syntax_error", {
            "type": "SyntaxError", "message": e.msg, "line": e.lineno, "col": e.offset}))

    def on_timeout(signum, _frame):
        tracer._stop("time_limit", "実行時間が上限を超えたため実行を打ち切りました。"
                                   "無限ループや重い処理がないか確認してください。")

    signal.signal(signal.SIGALRM, on_timeout) if hasattr(signal, "SIGALRM") else None
    if hasattr(signal, "SIGXCPU"):
        signal.signal(signal.SIGXCPU, on_timeout)
    if hasattr(signal, "setitimer"):
        signal.setitimer(signal.ITIMER_REAL, float(limits.get("wall_seconds", 5)))

    apply_resource_limits(limits)
    sys.setrecursionlimit(int(limits.get("recursion", 200)) + 300)

    user_globals = {"__name__": "__main__", "__builtins__": make_builtins(tracer)}
    tracer.module_globals = user_globals
    sys.addaudithook(_audit_hook)

    status, error = "ok", None
    sys.settrace(tracer.trace)
    STATE.started = True
    try:
        exec(code_obj, user_globals)
    except BaseException as e:  # noqa: BLE001 - 学習者コードのあらゆる例外を報告する
        STATE.in_user = False
        STATE.started = False
        status, error = "exception", _exc_info(e, tracer)
    finally:
        STATE.started = False
        STATE.in_user = False
        sys.settrace(None)
    _emit_and_exit(tracer.result(status, error))


def _exc_info(e, tracer):
    line = None
    tb = e.__traceback__
    while tb is not None:
        if tb.tb_frame.f_code.co_filename == USER_FILENAME:
            line = tb.tb_lineno
        tb = tb.tb_next
    return {"type": type(e).__name__, "message": _safe_str(e), "line": line}


if __name__ == "__main__":
    main()
