"""学習者コードの静的検査(AST)。実行前に危険な構文・名前・属性を拒否する。

これは多層防御の1層目であり、これだけで安全を保証するものではない。
"""

import ast
from dataclasses import dataclass

from .runner import ALLOWED_MODULES

MAX_CODE_CHARS = 20000
MAX_LINES = 400

FORBIDDEN_NAMES = {
    "open", "exec", "eval", "compile", "__import__", "globals", "locals", "vars", "breakpoint",
    "help", "exit", "quit", "memoryview", "__builtins__", "__loader__", "__spec__", "copyright",
    "credits", "license",
}

FORBIDDEN_ATTRS = {
    "gi_frame", "gi_code", "gi_yieldfrom", "gi_running", "cr_frame", "cr_code", "cr_await", "ag_frame",
    "ag_code", "f_back", "f_globals", "f_locals", "f_builtins", "f_code", "f_trace", "tb_frame", "tb_next",
    "co_code", "co_consts", "mro", "format_map",
}

ALLOWED_DUNDER_METHODS = {"__init__", "__str__", "__repr__", "__eq__", "__lt__", "__le__", "__gt__", "__ge__",
                          "__len__", "__add__", "__sub__", "__mul__", "__contains__", "__iter__", "__next__",
                          "__getitem__", "__setitem__", "__hash__", "__bool__"}


@dataclass
class PolicyViolation:
    line: int
    message: str

    def to_dict(self):
        return {"line": self.line, "message": self.message}


def check(code: str):
    """違反のリストを返す。空なら検査合格。SyntaxError はそのまま送出する。"""
    if len(code) > MAX_CODE_CHARS:
        return [PolicyViolation(1, f"コードが長すぎます(最大 {MAX_CODE_CHARS} 文字)。")]
    if code.count("\n") + 1 > MAX_LINES:
        return [PolicyViolation(1, f"行数が多すぎます(最大 {MAX_LINES} 行)。")]
    tree = ast.parse(code, filename="<user_code>")
    problems = []
    # クラス内の __init__ など、学習でよく使う特殊メソッドの定義は許可する
    allowed_defs = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.ClassDef):
            for item in node.body:
                if isinstance(item, ast.FunctionDef) and item.name in ALLOWED_DUNDER_METHODS:
                    allowed_defs.add(id(item))
    for node in ast.walk(tree):
        line = getattr(node, "lineno", 1)
        if isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name.split(".")[0] not in ALLOWED_MODULES:
                    problems.append(PolicyViolation(line, f"import {alias.name} は利用できません。"
                                                          f"利用可能: {', '.join(ALLOWED_MODULES)}"))
        elif isinstance(node, ast.ImportFrom):
            if node.level or not node.module or node.module.split(".")[0] not in ALLOWED_MODULES:
                problems.append(PolicyViolation(line, f"from {node.module or '.'} import は利用できません。"))
        elif isinstance(node, ast.Name):
            if node.id in FORBIDDEN_NAMES:
                problems.append(PolicyViolation(line, f"'{node.id}' はこの学習環境では使えません。"))
            elif node.id.startswith("__") and node.id not in ("__name__",):
                problems.append(PolicyViolation(line, f"'{node.id}' のような特殊名は使えません。"))
        elif isinstance(node, ast.Attribute):
            if node.attr.startswith("_") and node.attr not in ALLOWED_DUNDER_METHODS:
                problems.append(PolicyViolation(line, f"'_' で始まる属性 '.{node.attr}' にはアクセスできません。"))
            elif node.attr in FORBIDDEN_ATTRS:
                problems.append(PolicyViolation(line, f"属性 '.{node.attr}' にはアクセスできません。"))
        elif isinstance(node, (ast.AsyncFunctionDef, ast.AsyncFor, ast.AsyncWith, ast.Await)):
            problems.append(PolicyViolation(line, "非同期処理(async/await)はこの学習環境では扱いません。"))
        elif isinstance(node, (ast.FunctionDef, ast.ClassDef)):
            if node.name.startswith("__") and id(node) not in allowed_defs:
                problems.append(PolicyViolation(line, f"'{node.name}' のような特殊名は定義できません。"))
    return problems
