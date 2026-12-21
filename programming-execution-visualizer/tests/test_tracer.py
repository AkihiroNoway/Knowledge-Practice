"""トレーサー(実行・可視化データ生成)の正常系・異常系・境界値のテスト。"""
import unittest

from tests.helpers import decisions, lines, trace


class TestBasicTrace(unittest.TestCase):
    def test_line_order_and_variables(self):
        t = trace("a = 1\nb = a + 2\nprint(b)\n")
        self.assertEqual(t["status"], "ok")
        self.assertEqual(lines(t), [1, 2, 3])
        self.assertEqual(t["stdout"], "3\n")
        last = t["steps"][-1]
        self.assertEqual(dict(last["frames"][0]["vars"]), {"a": {"t": "int", "v": 1}, "b": {"t": "int", "v": 3}})

    def test_schema_fields(self):
        t = trace("x = 1\n")
        self.assertEqual(t["schema"], "pev-trace")
        self.assertEqual(t["language"], "python")
        for s in t["steps"]:
            for key in ("index", "event", "line", "frames", "heap", "stdout_len", "changes", "explanation", "loops"):
                self.assertIn(key, s)

    def test_change_detection(self):
        t = trace("x = 1\nx = 2\ny = 3\n")
        ch = t["steps"][2]["changes"]["vars"]
        self.assertEqual(ch, [{"frame": 1, "frame_name": "<module>", "name": "x", "kind": "changed",
                               "before": {"t": "int", "v": 1}, "after": {"t": "int", "v": 2}}])

    def test_empty_program_with_only_comment(self):
        t = trace("# comment only\n")
        self.assertEqual(t["status"], "ok")

    def test_unicode_strings(self):
        t = trace("s = 'こんにちは'\nprint(s)\n")
        self.assertEqual(t["stdout"], "こんにちは\n")


class TestControlFlow(unittest.TestCase):
    def test_if_elif_else_decisions(self):
        t = trace("x = 15\nif x > 20:\n    y = 1\nelif x > 10:\n    y = 2\nelse:\n    y = 3\n")
        ds = [(d["kind"], d["line"], d["result"]) for d in decisions(t)]
        self.assertEqual(ds, [("if", 2, False), ("elif", 4, True)])
        self.assertEqual(lines(t), [1, 2, 4, 5])

    def test_condition_values_shown(self):
        t = trace("n = 4\nif n % 2 == 0:\n    pass\n")
        d = decisions(t)[0]
        self.assertEqual(d["values"], [["n", "4"]])
        self.assertTrue(d["result"])

    def test_condition_with_call_not_evaluated(self):
        # 関数呼び出しを含む条件は副作用の恐れがあるため事前評価しない(結果は実際の分岐から判定)
        t = trace("def f():\n    print('called')\n    return True\nif f():\n    pass\n")
        self.assertEqual(t["stdout"], "called\n")
        self.assertTrue(decisions(t)[0]["result"])

    def test_for_loop_iterations(self):
        t = trace("s = 0\nfor i in [5, 6, 7]:\n    s += i\n")
        loop = [d for d in decisions(t) if d["kind"] == "for"]
        self.assertEqual([d.get("iteration") for d in loop if d["result"]], [1, 2, 3])
        self.assertEqual(loop[-1], {"kind": "for", "line": 2, "result": False, "iterations": 3,
                                    "target": "i", "iter": "[5, 6, 7]"})

    def test_empty_for_loop(self):
        t = trace("for i in []:\n    print(i)\nprint('end')\n")
        loop = [d for d in decisions(t) if d["kind"] == "for"]
        self.assertEqual(loop[0]["iterations"], 0)
        self.assertFalse(loop[0]["result"])

    def test_while_loop_and_active_loops(self):
        t = trace("i = 0\nwhile i < 2:\n    i += 1\nprint(i)\n")
        whiles = [d for d in decisions(t) if d["kind"] == "while"]
        self.assertEqual([d["result"] for d in whiles], [True, True, False])
        inside = [s for s in t["steps"] if s["line"] == 3]
        self.assertEqual([s["loops"][0]["iteration"] for s in inside], [1, 2])
        self.assertEqual(t["steps"][-1]["loops"], [])

    def test_break_clears_active_loop(self):
        t = trace("for i in range(5):\n    if i == 1:\n        break\nx = 1\n")
        after = [s for s in t["steps"] if s["line"] == 4][0]
        self.assertEqual(after["loops"], [])

    def test_nested_loop_counters_reset(self):
        t = trace("for i in range(2):\n    for j in range(2):\n        pass\n")
        inner = [d["iteration"] for d in decisions(t) if d["kind"] == "for" and d["line"] == 2 and d["result"]]
        self.assertEqual(inner, [1, 2, 1, 2])


class TestFunctions(unittest.TestCase):
    def test_call_and_return(self):
        t = trace("def add(a, b):\n    return a + b\nr = add(2, 3)\n")
        events = [(s["event"], s["func"]) for s in t["steps"]]
        self.assertIn(("call", "add"), events)
        ret = [s for s in t["steps"] if s["event"] == "return" and s["func"] == "add"][0]
        self.assertEqual(ret["return_value"], {"t": "int", "v": 5})
        call = [s for s in t["steps"] if s["event"] == "call"][0]
        self.assertEqual([f["name"] for f in call["frames"]], ["<module>", "add"])
        self.assertEqual(call["frames"][1]["kind"], "function")

    def test_recursion_stack_depth(self):
        t = trace("def f(n):\n    if n == 0:\n        return 0\n    return f(n - 1)\nf(3)\n")
        self.assertEqual(max(len(s["frames"]) for s in t["steps"]), 5)

    def test_global_and_closure_info(self):
        t = trace("c = 0\ndef inc():\n    global c\n    c += 1\ninc()\n"
                  "def outer():\n    v = 1\n    def inner():\n        return v\n    return inner()\nouter()\n")
        self.assertEqual(t["status"], "ok")
        inc_call = [s for s in t["steps"] if s["event"] == "call" and s["func"] == "inc"][0]
        self.assertIn("global 宣言", inc_call["explanation"]["next"])
        inner = [s for s in t["steps"] if s["func"] == "inner" and s["event"] == "line"][0]
        self.assertEqual(inner["frames"][-1].get("free_vars"), ["v"])

    def test_class_instance_and_attrs(self):
        t = trace("class P:\n    def __init__(self, n):\n        self.n = n\np = P(3)\np.n = 4\n")
        last = t["steps"][-1]
        objs = [o for o in last["heap"].values() if o["type"] == "object"]
        self.assertEqual(objs[0]["class"], "P")
        self.assertEqual(objs[0]["attrs"], [["n", {"t": "int", "v": 4}]])
        changes = [h for h in last["changes"]["heap"] if h["detail"]["op"] == "attrs"]
        self.assertEqual(changes[0]["detail"]["changed"], ["n"])


class TestReferences(unittest.TestCase):
    def test_alias_shares_heap_id(self):
        t = trace("a = [1]\nb = a\nb.append(2)\n")
        last = dict(t["steps"][-1]["frames"][0]["vars"])
        self.assertEqual(last["a"], last["b"])
        aliases = t["steps"][2]["changes"]["aliases"]
        self.assertEqual(aliases[0]["name"], "b")
        appended = t["steps"][-1]["changes"]["heap"][0]
        self.assertEqual(appended["detail"]["op"], "append")
        self.assertEqual(appended["paths"], [1])

    def test_copy_is_distinct(self):
        t = trace("a = [1]\nc = a.copy()\nx = 0\n")
        v = dict(t["steps"][-1]["frames"][0]["vars"])
        self.assertNotEqual(v["a"]["ref"], v["c"]["ref"])

    def test_dict_changes(self):
        t = trace("d = {'a': 1}\nd['b'] = 2\nd['a'] = 5\ndel d['b']\nx = 0\n")
        ops = [h["detail"] for s in t["steps"] for h in s["changes"]["heap"]]
        self.assertEqual([(len(o["added"]), len(o["changed"]), len(o["removed"])) for o in ops],
                         [(1, 0, 0), (0, 1, 0), (0, 0, 1)])

    def test_nested_list_and_cycle(self):
        t = trace("a = [1]\na.append(a)\nb = [[1, 2], [3]]\n")
        self.assertEqual(t["status"], "ok")
        last = t["steps"][-1]
        a_ref = dict(last["frames"][0]["vars"])["a"]["ref"]
        self.assertEqual(last["heap"][str(a_ref)]["items"][1], {"ref": a_ref})

    def test_long_list_truncated(self):
        t = trace("a = list(range(500))\nx = 0\n")
        obj = [o for o in t["steps"][-1]["heap"].values() if o["type"] == "list"][0]
        self.assertEqual(obj["len"], 500)
        self.assertEqual(len(obj["items"]), 100)
        self.assertTrue(obj["truncated"])

    def test_tuple_set_and_big_values(self):
        t = trace("t = (1, 'a')\ns = {3, 1}\nbig = 2 ** 100\nf = 1.5\nn = None\nz = 0\n")
        v = dict(t["steps"][-1]["frames"][0]["vars"])
        self.assertTrue(v["big"]["big"])
        self.assertEqual(v["f"], {"t": "float", "v": 1.5})
        self.assertEqual(v["n"], {"t": "None", "v": None})


class TestExceptionsAndLimits(unittest.TestCase):
    def test_uncaught_exception_location(self):
        t = trace("def f(x):\n    return x[3]\nf([1])\n")
        self.assertEqual(t["status"], "exception")
        self.assertEqual(t["error"]["type"], "IndexError")
        self.assertEqual(t["error"]["line"], 2)
        self.assertIn("hint", t["error"])
        first = t["steps"][t["error"]["step"]]
        self.assertEqual((first["event"], first["line"], first["func"]), ("exception", 2, "f"))
        propagated = [s for s in t["steps"] if s["event"] == "exception" and s["func"] == "<module>"][0]
        self.assertIn("伝わってきました", propagated["explanation"]["next"])

    def test_caught_exception_continues(self):
        t = trace("try:\n    1 / 0\nexcept ZeroDivisionError:\n    print('caught')\nprint('after')\n")
        self.assertEqual(t["status"], "ok")
        self.assertEqual(t["stdout"], "caught\nafter\n")
        handler = [s for s in t["steps"] if s["event"] == "line" and s["line"] == 3][0]
        self.assertIn("except", handler["explanation"]["title"])

    def test_syntax_error(self):
        t = trace("if True\n    x = 1\n")
        self.assertEqual(t["status"], "syntax_error")
        self.assertEqual(t["error"]["line"], 1)
        self.assertEqual(t["steps"], [])

    def test_step_limit_on_infinite_loop(self):
        t = trace("while True:\n    pass\n", max_steps=50)
        self.assertEqual(t["status"], "step_limit")
        self.assertEqual(len(t["steps"]), 50)
        self.assertIn("ステップ数が上限", t["steps"][-1]["explanation"]["result"][-1])

    def test_step_limit_cannot_be_swallowed_by_bare_except(self):
        t = trace("while True:\n    try:\n        pass\n    except:\n        pass\n", max_steps=40)
        self.assertEqual(t["status"], "step_limit")

    def test_time_limit_on_single_heavy_line(self):
        t = trace("x = sum(range(10 ** 10))\n", wall_seconds=1, cpu_seconds=1)
        self.assertIn(t["status"], ("time_limit", "internal_error"))
        self.assertLess(t["meta"].get("duration_ms", 0), 8000)

    def test_output_limit(self):
        t = trace("for i in range(100000):\n    print('xxxxxxxxxx')\n", max_steps=100000, max_output=500)
        self.assertEqual(t["status"], "output_limit")
        self.assertLessEqual(len(t["stdout"]), 520)

    def test_memory_limit(self):
        t = trace("a = [0] * (10 ** 9)\n", memory_mb=256)
        self.assertEqual(t["status"], "exception")
        self.assertEqual(t["error"]["type"], "MemoryError")

    def test_recursion_error(self):
        t = trace("def f(n):\n    return f(n + 1)\nf(0)\n", max_steps=100000, recursion=60)
        self.assertIn(t["status"], ("exception", "step_limit"))
        if t["status"] == "exception":
            self.assertEqual(t["error"]["type"], "RecursionError")

    def test_input_and_eof(self):
        t = trace("a = input('n? ')\nb = input()\nprint(a + b)\n", stdin="x\ny\n")
        self.assertEqual(t["stdout"], "n? xy\n")
        t2 = trace("a = input()\n", stdin="")
        self.assertEqual(t2["error"]["type"], "EOFError")

    def test_allowed_import(self):
        t = trace("import math\nfrom collections import Counter\nprint(math.floor(2.5), Counter('aab')['a'])\n")
        self.assertEqual(t["status"], "ok", t["error"])
        self.assertEqual(t["stdout"], "2 2\n")


if __name__ == "__main__":
    unittest.main()
