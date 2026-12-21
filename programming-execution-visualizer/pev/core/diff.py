"""ステップ間の差分(変数・オブジェクトの変化)を求める。言語非依存。

入力はトレース形式(docs/TRACE_FORMAT.md)の steps。各 step に "changes" を付与する。
"""

import json


def _key(enc):
    return json.dumps(enc, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


def _frame_vars(step):
    result = {}
    for frame in step.get("frames", []):
        result[frame["id"]] = (frame, {name: val for name, val in frame.get("vars", [])})
    return result


def heap_object_changes(before, after):
    """同じ id のヒープオブジェクトの変化を {kind, detail, paths} で返す。変化なしは None。"""
    if before is None or after is None:
        return None
    if _key(before) == _key(after):
        return None
    t = after.get("type")
    paths = []
    detail = {"type": t}
    if t in ("list", "tuple", "set", "frozenset") and before.get("type") == t:
        b, a = before.get("items", []), after.get("items", [])
        added = removed = 0
        if len(a) > len(b) and all(_key(x) == _key(y) for x, y in zip(b, a)):
            paths = list(range(len(b), len(a)))
            detail.update(op="append", count=len(a) - len(b))
            added = len(a) - len(b)
        elif len(a) < len(b) and all(_key(x) == _key(y) for x, y in zip(a, b)):
            detail.update(op="truncate", count=len(b) - len(a))
            removed = len(b) - len(a)
        elif len(a) == len(b):
            paths = [i for i, (x, y) in enumerate(zip(b, a)) if _key(x) != _key(y)]
            detail.update(op="set_items", indices=paths)
        else:
            # 挿入・削除・並べ替えなどの複合変化
            paths = [i for i in range(len(a)) if i >= len(b) or _key(a[i]) != _key(b[i])]
            detail.update(op="mixed", before_len=len(b), after_len=len(a))
        detail["added"], detail["removed"] = added, removed
    elif t == "dict" and before.get("type") == "dict":
        b = {_key(k): v for k, v in before.get("entries", [])}
        a = {_key(k): v for k, v in after.get("entries", [])}
        added = [k for k in a if k not in b]
        removed = [k for k in b if k not in a]
        changed = [k for k in a if k in b and _key(a[k]) != _key(b[k])]
        paths = added + changed
        detail.update(op="dict", added=added, removed=removed, changed=changed)
    elif t == "object" and before.get("type") == "object":
        b = {k: v for k, v in before.get("attrs", [])}
        a = {k: v for k, v in after.get("attrs", [])}
        added = [k for k in a if k not in b]
        changed = [k for k in a if k in b and _key(a[k]) != _key(b[k])]
        removed = [k for k in b if k not in a]
        paths = added + changed
        detail.update(op="attrs", added=added, changed=changed, removed=removed)
    else:
        detail.update(op="replace")
    return {"paths": paths, "detail": detail}


def compute_changes(steps):
    prev = None
    for step in steps:
        changes = {"vars": [], "heap": [], "aliases": []}
        if prev is not None:
            before_frames = _frame_vars(prev)
            after_frames = _frame_vars(step)
            for fid, (frame, variables) in after_frames.items():
                old = before_frames.get(fid, (None, {}))[1]
                for name, val in variables.items():
                    if name not in old:
                        changes["vars"].append({"frame": fid, "frame_name": frame["name"], "name": name,
                                                "kind": "new", "after": val})
                    elif _key(old[name]) != _key(val):
                        changes["vars"].append({"frame": fid, "frame_name": frame["name"], "name": name,
                                                "kind": "changed", "before": old[name], "after": val})
                for name, val in old.items():
                    if name not in variables:
                        changes["vars"].append({"frame": fid, "frame_name": frame["name"], "name": name,
                                                "kind": "deleted", "before": val})
            prev_heap = prev.get("heap", {})
            for hid, obj in step.get("heap", {}).items():
                if hid in prev_heap:
                    ch = heap_object_changes(prev_heap[hid], obj)
                    if ch:
                        ch["id"] = int(hid)
                        changes["heap"].append(ch)
            # 参照の共有(エイリアス)の検出: 新たに代入された参照が他の変数と同じオブジェクトを指すか
            all_refs = {}
            for fid, (frame, variables) in after_frames.items():
                for name, val in variables.items():
                    if isinstance(val, dict) and "ref" in val:
                        all_refs.setdefault(val["ref"], []).append({"frame": fid, "frame_name": frame["name"],
                                                                     "name": name})
            for ch in changes["vars"]:
                val = ch.get("after")
                if isinstance(val, dict) and "ref" in val:
                    others = [o for o in all_refs.get(val["ref"], [])
                              if not (o["frame"] == ch["frame"] and o["name"] == ch["name"])]
                    if others:
                        changes["aliases"].append({"name": ch["name"], "frame": ch["frame"], "ref": val["ref"],
                                                   "shared_with": others})
        step["changes"] = changes
        prev = step
    return steps
