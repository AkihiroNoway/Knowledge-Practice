"""Python のトレースに、条件分岐・繰り返しの判定結果と初学者向け解説を付与する。"""

import ast

# ---------------------------------------------------------------------------
# 値の表示
# ---------------------------------------------------------------------------

TYPE_JA = {
    "list": "リスト", "tuple": "タプル", "dict": "辞書", "set": "集合", "frozenset": "集合(変更不可)",
    "object": "オブジェクト", "function": "関数", "class": "クラス", "module": "モジュール",
    "builtin": "組み込み関数", "method": "メソッド", "range": "range", "other": "オブジェクト",
    "int": "整数", "float": "小数", "str": "文字列", "bool": "真偽値", "None": "None", "complex": "複素数",
}


def fmt(enc, heap, depth=0):
    """エンコード済みの値を短い文字列にする。"""
    if enc is None:
        return "?"
    if "ref" in enc:
        obj = heap.get(str(enc["ref"]))
        if obj is None:
            return f"#{enc['ref']}"
        return fmt_heap(obj, heap, depth) + f" (#{enc['ref']})" if depth == 0 else fmt_heap(obj, heap, depth)
    t, v = enc.get("t"), enc.get("v")
    if t == "str":
        return repr(v) + ("…" if enc.get("truncated") else "")
    if t == "None":
        return "None"
    if t == "bool":
        return "True" if v else "False"
    return str(v)


def fmt_heap(obj, heap, depth=0):
    t = obj.get("type")
    if depth >= 2:
        return {"list": "[…]", "tuple": "(…)", "dict": "{…}", "set": "{…}"}.get(t, "…")
    if t in ("list", "tuple", "set", "frozenset"):
        items = [fmt(x, heap, depth + 1) for x in obj.get("items", [])[:8]]
        if obj.get("len", 0) > 8:
            items.append("…")
        if t == "list":
            return "[" + ", ".join(items) + "]"
        if t == "tuple":
            return "(" + ", ".join(items) + ("," if len(items) == 1 else "") + ")"
        return "{" + ", ".join(items) + "}" if items else "set()"
    if t == "dict":
        items = [f"{fmt(k, heap, depth + 1)}: {fmt(v, heap, depth + 1)}" for k, v in obj.get("entries", [])[:6]]
        if obj.get("len", 0) > 6:
            items.append("…")
        return "{" + ", ".join(items) + "}"
    if t == "object":
        return f"{obj.get('class')} オブジェクト"
    if t == "function":
        return f"関数 {obj.get('name')}"
    if t == "class":
        return f"クラス {obj.get('name')}"
    if t == "module":
        return f"モジュール {obj.get('name')}"
    if t == "method":
        return f"メソッド {obj.get('name')}"
    return obj.get("repr", t)


def type_name(enc, heap):
    if "ref" in enc:
        obj = heap.get(str(enc["ref"]), {})
        if obj.get("type") == "object":
            return f"{obj.get('class')} 型のオブジェクト"
        return TYPE_JA.get(obj.get("type"), "オブジェクト")
    return TYPE_JA.get(enc.get("t"), enc.get("t", ""))


# ---------------------------------------------------------------------------
# AST の解析
# ---------------------------------------------------------------------------

class SourceInfo:
    def __init__(self, code):
        self.code = code
        self.tree = ast.parse(code)
        self.stmt_at_line = {}
        self.handlers = {}
        self.elif_nodes = set()
        self.func_defs = {}
        for node in ast.walk(self.tree):
            if isinstance(node, ast.stmt):
                # 同じ行に複数の文がある場合は最初の文を採用
                cur = self.stmt_at_line.get(node.lineno)
                if cur is None or (node.col_offset < cur.col_offset):
                    self.stmt_at_line[node.lineno] = node
            if isinstance(node, ast.If) and len(node.orelse) == 1 and isinstance(node.orelse[0], ast.If):
                inner = node.orelse[0]
                if self._is_elif(inner):
                    self.elif_nodes.add(id(inner))
            if isinstance(node, ast.ExceptHandler):
                self.handlers[node.lineno] = node
            if isinstance(node, ast.FunctionDef):
                self.func_defs[node.name] = node

    def _is_elif(self, node):
        line = self.code.splitlines()[node.lineno - 1] if node.lineno - 1 < len(self.code.splitlines()) else ""
        return line.lstrip().startswith("elif")

    def src(self, node):
        try:
            text = ast.get_source_segment(self.code, node) or ""
        except Exception:
            text = ""
        text = " ".join(text.split())
        return text if len(text) <= 60 else text[:57] + "…"


def body_range(body):
    if not body:
        return None
    return (body[0].lineno, max(getattr(s, "end_lineno", s.lineno) for s in body))


def in_range(line, rng):
    return rng is not None and rng[0] <= line <= rng[1]


# ---------------------------------------------------------------------------
# 制御構造(条件分岐・繰り返し)の判定
# ---------------------------------------------------------------------------

def annotate_control_flow(steps, info):
    """条件分岐の結果と繰り返し回数を、判定の「次の」ステップに付与する。"""
    n = len(steps)
    loop_counts = {}       # (frame_id, header_line) -> 回数
    active_loops = {}      # frame_id -> {header_line: {...}}
    for i, step in enumerate(steps):
        if step["event"] != "line":
            continue
        node = info.stmt_at_line.get(step["line"])
        if not isinstance(node, (ast.If, ast.For, ast.While)):
            continue
        # 同じフレームで次に起きるイベントを探す
        j = i + 1
        while j < n and steps[j]["frame_id"] != step["frame_id"]:
            j += 1
        if j >= n:
            continue
        nxt = steps[j]
        if nxt["event"] == "exception":
            continue
        entered = nxt["event"] == "line" and in_range(nxt["line"], body_range(node.body))
        key = (step["frame_id"], node.lineno)
        if isinstance(node, ast.If):
            cond = step.get("condition")
            nxt.setdefault("decisions", []).append({
                "kind": "elif" if id(node) in info.elif_nodes else "if",
                "line": node.lineno, "test": info.src(node.test), "result": entered,
                "values": cond.get("names") if cond else [],
                "has_else": bool(node.orelse) and id(node.orelse[0]) not in info.elif_nodes
                if node.orelse else False,
            })
        else:
            kind = "for" if isinstance(node, ast.For) else "while"
            if entered:
                loop_counts[key] = loop_counts.get(key, 0) + 1
                record = {"kind": kind, "line": node.lineno, "iteration": loop_counts[key],
                          "end_line": getattr(node, "end_lineno", node.lineno)}
                if kind == "for":
                    record["target"] = info.src(node.target)
                    record["iter"] = info.src(node.iter)
                else:
                    record["test"] = info.src(node.test)
                    cond = step.get("condition")
                    record["values"] = cond.get("names") if cond else []
                nxt.setdefault("decisions", []).append({**record, "result": True})
                active_loops.setdefault(step["frame_id"], {})[node.lineno] = record
            else:
                count = loop_counts.pop(key, 0)
                decision = {"kind": kind, "line": node.lineno, "result": False, "iterations": count}
                if kind == "while":
                    decision["test"] = info.src(node.test)
                    cond = step.get("condition")
                    decision["values"] = cond.get("names") if cond else []
                else:
                    decision["target"] = info.src(node.target)
                    decision["iter"] = info.src(node.iter)
                nxt.setdefault("decisions", []).append(decision)
                active_loops.get(step["frame_id"], {}).pop(node.lineno, None)
    # 各ステップ時点で実行中のループ(break 等でループ範囲外に出たものは除外)
    active = {}
    counts = {}
    for step in steps:
        fid = step["frame_id"]
        loops = active.setdefault(fid, {})
        for d in step.get("decisions", []):
            if d["kind"] in ("for", "while"):
                if d["result"]:
                    loops[d["line"]] = d
                else:
                    loops.pop(d["line"], None)
        if step["event"] == "line":
            for line in list(loops):
                if not (line <= step["line"] <= loops[line]["end_line"]):
                    loops.pop(line)
                    counts.pop((fid, line), None)
        if step["event"] == "return":
            active.pop(fid, None)
        step["loops"] = [{"kind": d["kind"], "line": d["line"], "iteration": d["iteration"]}
                         for d in sorted(loops.values(), key=lambda x: x["line"])]
    return steps


# ---------------------------------------------------------------------------
# 解説文
# ---------------------------------------------------------------------------

METHOD_EXPLAIN = {
    "append": "{obj} の末尾に要素を1つ追加します。リスト自体が変更されます(新しいリストは作られません)。",
    "extend": "{obj} の末尾に、別のリストの要素をまとめて追加します。",
    "insert": "{obj} の指定した位置に要素を挿入します。後ろの要素は1つずつずれます。",
    "pop": "{obj} から要素を取り出して削除します(位置を省略すると末尾)。",
    "remove": "{obj} から、指定した値と等しい最初の要素を削除します。",
    "sort": "{obj} 自体を並べ替えます(新しいリストは作られません)。",
    "reverse": "{obj} の要素の順序を逆にします。",
    "clear": "{obj} の要素をすべて削除します。",
    "update": "{obj} にキーと値をまとめて追加・上書きします。",
    "add": "{obj} に要素を追加します(同じ値がすでにあれば変化しません)。",
    "discard": "{obj} から要素を取り除きます(なければ何もしません)。",
    "setdefault": "{obj} にキーがなければ既定値を登録し、そのキーの値を返します。",
    "get": "{obj} からキーに対応する値を取り出します(キーがなければ既定値)。",
    "keys": "{obj} のキーの一覧を取り出します。",
    "values": "{obj} の値の一覧を取り出します。",
    "items": "{obj} のキーと値の組の一覧を取り出します。",
    "join": "文字列を区切り文字でつなげます。",
    "split": "文字列を区切り文字で分割してリストにします。",
    "upper": "文字列を大文字に変換した新しい文字列を作ります(元の文字列は変わりません)。",
    "lower": "文字列を小文字に変換した新しい文字列を作ります(元の文字列は変わりません)。",
    "format": "文字列の {} の位置に値を埋め込みます。",
}

AUG_OP = {
    ast.Add: "を足して", ast.Sub: "を引いて", ast.Mult: "を掛けて", ast.Div: "で割って",
    ast.FloorDiv: "で割った商(切り捨て)を求めて", ast.Mod: "で割った余りを求めて", ast.Pow: "乗して",
}

EXCEPTION_HINT = {
    "ZeroDivisionError": "0 で割り算をしようとしました。割る数が 0 にならないよう確認しましょう。",
    "IndexError": "リストなどの範囲外の位置(インデックス)を指定しました。インデックスは 0 から「長さ−1」までです。",
    "KeyError": "辞書に存在しないキーを指定しました。in で存在を確認するか get を使いましょう。",
    "NameError": "定義されていない名前(変数・関数)を使いました。綴りや、代入より前に使っていないかを確認しましょう。",
    "TypeError": "型が合わない操作をしました(例: 文字列と数値の足し算、引数の数の違い)。",
    "ValueError": "型は正しいが値が不適切です(例: int('abc'))。",
    "AttributeError": "そのオブジェクトが持っていない属性やメソッドを使おうとしました。",
    "RecursionError": "関数の呼び出しが深くなりすぎました。再帰の終了条件を確認しましょう。",
    "UnboundLocalError": "関数内で代入する変数を、代入より前に読もうとしました。global 宣言や引数の使い方を確認しましょう。",
    "EOFError": "input で読み取る入力データがありません。「標準入力」欄に値を書いてください。",
    "PermissionError": "学習用実行環境で許可されていない操作(ファイル・ネットワーク等)を行おうとしました。",
    "ImportError": "この学習環境では利用できないモジュールを読み込もうとしました。",
    "ModuleNotFoundError": "この学習環境では利用できないモジュールを読み込もうとしました。",
    "AssertionError": "assert の条件が False になりました。前提としていた条件が成り立っていません。",
    "MemoryError": "メモリを使いすぎました。巨大なリストや文字列を作っていないか確認しましょう。",
    "StopIteration": "取り出す要素がもうありません。",
}


def describe_next(node, info, step, heap):
    """これから実行する文の説明。"""
    if node is None:
        return None
    if isinstance(node, ast.If):
        if id(node) in info.elif_nodes:
            return f"elif: 前の条件が False だったので、次の条件 {info.src(node.test)} を判定します。"
        return f"if 文: 条件 {info.src(node.test)} が True か False かを判定します。True のときだけ字下げされたブロックを実行します。"
    if isinstance(node, ast.For):
        return (f"for 文: {info.src(node.iter)} から要素を1つ取り出して {info.src(node.target)} に入れます。"
                "取り出す要素がなくなったら繰り返しを終えます。")
    if isinstance(node, ast.While):
        return f"while 文: 条件 {info.src(node.test)} を判定し、True なら本体を繰り返し、False なら繰り返しを終えます。"
    if isinstance(node, ast.FunctionDef):
        params = ", ".join(a.arg for a in node.args.args)
        return (f"関数 {node.name}({params}) を定義します。ここでは関数を登録するだけで、本体はまだ実行されません。"
                "呼び出されたときに初めて実行されます。")
    if isinstance(node, ast.ClassDef):
        return f"クラス {node.name} を定義します。クラスはオブジェクトの設計図です。"
    if isinstance(node, ast.Return):
        if node.value is None:
            return "return: 関数を終了し、呼び出し元に戻ります(戻り値は None)。"
        return f"return: {info.src(node.value)} を計算し、その値を呼び出し元へ返して関数を終了します。"
    if isinstance(node, (ast.Import, ast.ImportFrom)):
        names = ", ".join(a.name for a in node.names)
        return f"import: モジュール(部品集) {names} を読み込み、使えるようにします。"
    if isinstance(node, ast.Break):
        return "break: いちばん内側の繰り返しを途中で抜けます。"
    if isinstance(node, ast.Continue):
        return "continue: 本体の残りを飛ばして、次の繰り返しへ進みます。"
    if isinstance(node, ast.Pass):
        return "pass: 何もしません(構文上、文が必要な場所に置きます)。"
    if isinstance(node, ast.Try):
        return "try: 例外(エラー)が起きるかもしれない処理を始めます。例外が起きたら except に移ります。"
    if isinstance(node, ast.Raise):
        return "raise: 例外を自分で発生させます。"
    if isinstance(node, ast.Assert):
        return f"assert: 条件 {info.src(node.test)} が True であることを確かめます。False なら AssertionError になります。"
    if isinstance(node, ast.Delete):
        return f"del: {', '.join(info.src(t) for t in node.targets)} を削除します。"
    if isinstance(node, ast.Global):
        return f"global: {', '.join(node.names)} をグローバル変数として扱うことを宣言します。"
    if isinstance(node, ast.Nonlocal):
        return f"nonlocal: {', '.join(node.names)} を外側の関数の変数として扱うことを宣言します。"
    if isinstance(node, ast.AugAssign):
        target = info.src(node.target)
        op = AUG_OP.get(type(node.op), "で計算して")
        return f"複合代入: {target} に {info.src(node.value)} {op}、結果を {target} に入れ直します。"
    if isinstance(node, (ast.Assign, ast.AnnAssign)):
        targets = node.targets if isinstance(node, ast.Assign) else [node.target]
        value = node.value
        if value is None:
            return "型注釈だけを書いています(値は代入されません)。"
        tsrc = " = ".join(info.src(t) for t in targets)
        target = targets[0]
        prefix = ""
        if isinstance(value, ast.Call):
            prefix = _call_prefix(value, info)
        if isinstance(target, ast.Subscript):
            return f"{prefix}要素の書き換え: {info.src(target.value)} の [{info.src(target.slice)}] の位置に {info.src(value)} の値を入れます。"
        if isinstance(target, ast.Attribute):
            return f"{prefix}属性の設定: オブジェクト {info.src(target.value)} の属性 {target.attr} に {info.src(value)} の値を入れます。"
        if isinstance(target, (ast.Tuple, ast.List)):
            return f"{prefix}アンパック代入: 右辺 {info.src(value)} の各要素を {tsrc} に順に代入します。"
        if isinstance(value, ast.Name):
            return (f"代入: 変数 {tsrc} が、{value.id} と同じ値(オブジェクト)を指すようにします。"
                    "リストなどの場合はコピーではなく、同じオブジェクトを共有します。")
        if isinstance(value, (ast.List, ast.ListComp)):
            return f"代入: 新しいリストを作り、変数 {tsrc} がそれを指すようにします。"
        if isinstance(value, (ast.Dict, ast.DictComp)):
            return f"代入: 新しい辞書を作り、変数 {tsrc} がそれを指すようにします。"
        return f"{prefix}代入: 右辺 {info.src(value)} を計算し、その結果を変数 {tsrc} に入れます。"
    if isinstance(node, ast.Expr) and isinstance(node.value, ast.Call):
        return _call_prefix(node.value, info, standalone=True)
    if isinstance(node, ast.Expr):
        return f"式 {info.src(node.value)} を評価します(結果は使われません)。"
    if isinstance(node, ast.With):
        return "with 文: 前後処理つきで本体を実行します。"
    return f"{info.src(node)} を実行します。"


def _call_prefix(call, info, standalone=False):
    func = call.func
    if isinstance(func, ast.Name):
        name = func.id
        if name == "print":
            return "print: かっこ内の値を画面(標準出力)に表示します。" if standalone else ""
        if name == "input":
            return "input: 入力を1行(文字列として)受け取ります。" + ("" if standalone else " ")
        if name in ("int", "float", "str"):
            label = {"int": "整数", "float": "小数", "str": "文字列"}[name]
            return f"{name}(): 値を{label}に変換します。" + ("" if standalone else " ")
        if name == "len":
            return "len(): 要素数(長さ)を求めます。" + ("" if standalone else " ")
        if name in info.func_defs:
            args = ", ".join(info.src(a) for a in call.args)
            return f"関数呼び出し: 自作の関数 {name}({args}) を呼び出します。関数の中へ移動します。" + \
                ("" if standalone else " ")
        if name[:1].isupper():
            return f"オブジェクト生成: クラス {name} から新しいオブジェクトを作ります(__init__ が呼ばれます)。" + \
                ("" if standalone else " ")
        return f"関数 {name} を呼び出します。" if standalone else ""
    if isinstance(func, ast.Attribute):
        tmpl = METHOD_EXPLAIN.get(func.attr)
        obj = info.src(func.value)
        if tmpl:
            return "メソッド呼び出し: " + tmpl.format(obj=obj) + ("" if standalone else " ")
        return f"メソッド呼び出し: {obj} の {func.attr}() を呼び出します。"
    return "関数を呼び出します。" if standalone else ""


def describe_changes(step, heap, prev_heap):
    """直前の行を実行した結果として起きた変化の説明。"""
    out = []
    ch = step.get("changes", {})
    alias_names = {(a["frame"], a["name"]): a for a in ch.get("aliases", [])}
    for v in ch.get("vars", []):
        if step["event"] == "call" and v["frame"] == step["frame_id"]:
            continue  # 引数は呼び出しの説明でまとめて示す
        where = "" if v["frame_name"] == "<module>" else f"({v['frame_name']} 内)"
        if v["kind"] == "new":
            if "ref" in v["after"]:
                text = f"変数 {v['name']}{where} が作られ、{fmt(v['after'], heap)} を指しています。"
            else:
                text = f"変数 {v['name']}{where} が作られ、値 {fmt(v['after'], heap)} が入りました。"
        elif v["kind"] == "changed":
            text = f"変数 {v['name']}{where} の値が {fmt(v['before'], prev_heap)} → {fmt(v['after'], heap)} に変わりました。"
        else:
            text = f"変数 {v['name']}{where} が削除されました。"
        alias = alias_names.get((v["frame"], v["name"]))
        if alias:
            others = "、".join(o["name"] for o in alias["shared_with"])
            text += f" {others} と同じオブジェクト #{alias['ref']} を共有しています(片方の変更はもう片方からも見えます)。"
        out.append(text)
    for h in ch.get("heap", []):
        d = h["detail"]
        name = TYPE_JA.get(d.get("type"), "オブジェクト")
        obj = heap.get(str(h["id"]), {})
        if d.get("op") == "append":
            items = obj.get("items", [])
            added = ", ".join(fmt(x, heap, 1) for x in items[-d["count"]:])
            out.append(f"{name} #{h['id']} の末尾に {added} が追加されました。")
        elif d.get("op") == "truncate":
            out.append(f"{name} #{h['id']} から要素が {d['count']} 個取り除かれました。")
        elif d.get("op") == "set_items":
            idx = "、".join(str(i) for i in d.get("indices", []))
            out.append(f"{name} #{h['id']} のインデックス {idx} の値が変わりました。")
        elif d.get("op") == "dict":
            parts = []
            if d["added"]:
                parts.append(f"キー {len(d['added'])} 個を追加")
            if d["changed"]:
                parts.append(f"値 {len(d['changed'])} 個を更新")
            if d["removed"]:
                parts.append(f"キー {len(d['removed'])} 個を削除")
            out.append(f"辞書 #{h['id']} が変更されました({'、'.join(parts)})。")
        elif d.get("op") == "attrs":
            names = d["added"] + d["changed"]
            out.append(f"{obj.get('class', '')} オブジェクト #{h['id']} の属性 {', '.join(names) or ''} が変更されました。")
        else:
            out.append(f"{name} #{h['id']} の内容が変わりました。")
    return out


def describe_decision(d):
    values = ""
    if d.get("values"):
        values = "(" + "、".join(f"{k} = {v}" for k, v in d["values"]) + ")"
    if d["kind"] in ("if", "elif"):
        label = "elif" if d["kind"] == "elif" else "if"
        if d["result"]:
            return f"{label} の条件 {d['test']} {values} は True でした。字下げされたブロックを実行します。"
        tail = "次の elif / else へ進みます。" if d.get("has_else") or d["kind"] == "elif" else "ブロックを飛ばして次へ進みます。"
        return f"{label} の条件 {d['test']} {values} は False でした。{tail}"
    if d["kind"] == "for":
        if d["result"]:
            return f"for 文: {d['iteration']} 回目の繰り返しです。{d['target']} に次の要素が入りました。"
        return f"for 文: {d['iter']} の要素をすべて取り出したので、繰り返しを終了しました(合計 {d['iterations']} 回)。"
    if d["kind"] == "while":
        if d["result"]:
            return f"while 文: 条件 {d['test']} {values} は True なので、{d['iteration']} 回目の繰り返しを実行します。"
        return f"while 文: 条件 {d['test']} {values} が False になったので、繰り返しを終了しました(合計 {d['iterations']} 回)。"
    return ""


def explain_steps(steps, info, final_status, final_error):
    prev = None
    n = len(steps)
    for i, step in enumerate(steps):
        heap = step.get("heap", {})
        prev_heap = prev.get("heap", {}) if prev else {}
        result_parts = []
        for d in step.get("decisions", []):
            result_parts.append(describe_decision(d))
        result_parts.extend(describe_changes(step, heap, prev_heap))
        if prev is not None and step["stdout_len"] > prev["stdout_len"]:
            result_parts.append("画面(標準出力)に文字が出力されました。")
        event = step["event"]
        kind = event
        next_text = None
        top_kind = step["frames"][-1]["kind"] if step.get("frames") else "global"
        if event == "call" and top_kind == "class":
            title = f"クラス {step['func']} の本体"
            next_text = (f"クラス {step['func']} の中身(メソッドの定義など)を順に登録します。"
                         "ここでもメソッドの本体はまだ実行されません。")
        elif event == "return" and top_kind == "class":
            title = f"クラス {step['func']} の定義完了"
            next_text = f"クラス {step['func']} の定義が完了しました。この後、変数 {step['func']} にクラスが登録されます。"
        elif event == "call":
            frame = step["frames"][-1] if step["frames"] else {"vars": [], "name": step["func"]}
            args = "、".join(f"{name} = {fmt(val, heap)}" for name, val in frame.get("vars", []))
            title = f"関数 {step['func']} の呼び出し"
            next_text = (f"関数 {step['func']} が呼び出されました。新しいフレーム(ローカルスコープ)が作られ、"
                         f"引数 {args or 'なし'} を受け取ります。関数の中の変数は、この関数の中だけで有効です。")
            fdef = info.func_defs.get(step["func"])
            if fdef is not None:
                globals_decl = [n for s in ast.walk(fdef) if isinstance(s, ast.Global) for n in s.names]
                if globals_decl:
                    next_text += f" global 宣言により {', '.join(globals_decl)} はグローバル変数として扱われます。"
            if frame.get("free_vars"):
                next_text += f" 外側の関数の変数 {', '.join(frame['free_vars'])} も参照できます(クロージャ)。"
        elif event == "return":
            if step["func"] == "<module>":
                title = "プログラムの終了"
                if final_status == "exception" and i == n - 1:
                    next_text = "例外が処理されなかったため、プログラムはここで停止しました。"
                else:
                    next_text = "プログラムの最後まで実行しました。"
            elif step.get("by_exception"):
                title = f"関数 {step['func']} を例外で抜ける"
                next_text = (f"関数 {step['func']} の中で処理されなかった例外が、呼び出し元へ伝わります。"
                             "このフレームは破棄されます。")
            else:
                rv = fmt(step.get("return_value"), heap) if step.get("return_value") else "None"
                title = f"関数 {step['func']} から戻る"
                next_text = (f"関数 {step['func']} の処理が終わり、戻り値 {rv} を呼び出し元へ返します。"
                             "このフレームとローカル変数は破棄されます。")
        elif event == "exception":
            exc = step["exception"]
            title = f"例外 {exc['type']} が発生"
            propagated = prev is not None and prev["event"] == "return" and prev.get("by_exception")
            if propagated:
                next_text = f"呼び出し先で処理されなかった例外 {exc['type']} が、{step['line']} 行目の呼び出し元に伝わってきました。"
            else:
                next_text = f"{step['line']} 行目で例外 {exc['type']}({exc['message']})が発生しました。"
            hint = EXCEPTION_HINT.get(exc["type"])
            if hint:
                next_text += " " + hint
            next_text += " try/except で捕まえない限り、処理はここで中断されます。"
            kind = "exception"
        else:
            handler = info.handlers.get(step["line"])
            if handler is not None:
                title = f"{step['line']} 行目: except"
                typ = info.src(handler.type) if handler.type is not None else "すべての例外"
                next_text = f"except: 発生した例外を {typ} として捕まえました。プログラムは停止せず、ここから処理を続けます。"
            else:
                node = info.stmt_at_line.get(step["line"])
                next_text = describe_next(node, info, step, heap)
                title = f"{step['line']} 行目を実行する前"
        step["explanation"] = {
            "kind": kind,
            "title": title,
            "result": [p for p in result_parts if p],
            "next": next_text,
        }
        prev = step
    # 実行が打ち切られた/異常終了した場合は最後のステップに補足
    no_exception_step = not any(s["event"] == "exception" for s in steps)
    if steps and final_error and (final_status in ("step_limit", "time_limit", "output_limit") or
                                  (final_status == "exception" and no_exception_step)):
        steps[-1]["explanation"]["result"].append(final_error.get("message", ""))
    return steps
