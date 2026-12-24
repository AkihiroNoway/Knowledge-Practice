"""バージョン間の差分計算 (標準ライブラリ difflib を使用)。

行単位で差分をとり、置換された行の組には文字単位の差分も付与する。
"""

import difflib

MAX_INTRALINE = 2000  # これを超える長さの行は文字単位差分を省略する


def normalize(text):
    return (text or "").replace("\r\n", "\n").replace("\r", "\n")


def _intraline(a, b):
    """文字単位の差分を [ [type, text], ... ] のセグメント列で返す。"""
    if len(a) > MAX_INTRALINE or len(b) > MAX_INTRALINE:
        return [["delete", a]], [["insert", b]]
    sm = difflib.SequenceMatcher(None, a, b, autojunk=False)
    sa, sb = [], []
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == "equal":
            sa.append(["equal", a[i1:i2]])
            sb.append(["equal", b[j1:j2]])
        else:
            if i2 > i1:
                sa.append(["delete", a[i1:i2]])
            if j2 > j1:
                sb.append(["insert", b[j1:j2]])
    return sa, sb


def compute_diff(old_text, new_text, ignore_whitespace=False):
    """行単位の差分を返す。

    戻り値:
      {"rows": [{"type": equal|insert|delete|replace, "a_no", "b_no", "a", "b", "a_seg", "b_seg"}],
       "stats": {"added", "removed", "changed", "unchanged", "similarity"}}
    """
    a_lines = normalize(old_text).split("\n")
    b_lines = normalize(new_text).split("\n")
    if ignore_whitespace:
        a_cmp = [" ".join(x.split()) for x in a_lines]
        b_cmp = [" ".join(x.split()) for x in b_lines]
    else:
        a_cmp, b_cmp = a_lines, b_lines
    sm = difflib.SequenceMatcher(None, a_cmp, b_cmp, autojunk=False)
    rows = []
    stats = {"added": 0, "removed": 0, "changed": 0, "unchanged": 0}
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == "equal":
            for k in range(i2 - i1):
                rows.append({"type": "equal", "a_no": i1 + k + 1, "b_no": j1 + k + 1,
                             "a": a_lines[i1 + k], "b": b_lines[j1 + k]})
            stats["unchanged"] += i2 - i1
        elif tag == "delete":
            for k in range(i1, i2):
                rows.append({"type": "delete", "a_no": k + 1, "b_no": None, "a": a_lines[k], "b": None})
            stats["removed"] += i2 - i1
        elif tag == "insert":
            for k in range(j1, j2):
                rows.append({"type": "insert", "a_no": None, "b_no": k + 1, "a": None, "b": b_lines[k]})
            stats["added"] += j2 - j1
        else:  # replace: 対応する行同士を組にし、余りは削除・追加として扱う
            n = min(i2 - i1, j2 - j1)
            for k in range(n):
                a, b = a_lines[i1 + k], b_lines[j1 + k]
                sa, sb = _intraline(a, b)
                rows.append({"type": "replace", "a_no": i1 + k + 1, "b_no": j1 + k + 1, "a": a, "b": b,
                             "a_seg": sa, "b_seg": sb})
            stats["changed"] += n
            for k in range(i1 + n, i2):
                rows.append({"type": "delete", "a_no": k + 1, "b_no": None, "a": a_lines[k], "b": None})
                stats["removed"] += 1
            for k in range(j1 + n, j2):
                rows.append({"type": "insert", "a_no": None, "b_no": k + 1, "a": None, "b": b_lines[k]})
                stats["added"] += 1
    stats["similarity"] = round(sm.ratio() * 100, 1)
    return {"rows": rows, "stats": stats}


def unified_text(old_text, new_text, old_label="old", new_label="new"):
    """エクスポート用の unified diff テキスト。"""
    return "".join(difflib.unified_diff(
        normalize(old_text).splitlines(keepends=True),
        normalize(new_text).splitlines(keepends=True),
        fromfile=old_label, tofile=new_label,
    ))
