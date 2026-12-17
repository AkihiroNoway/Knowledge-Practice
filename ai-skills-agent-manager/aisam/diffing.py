"""ファイル差分(追加・削除・変更)と内容差分(unified diff)。"""

from __future__ import annotations

import difflib


def manifest_diff(old: dict, new: dict) -> dict:
    """manifest {path: {"sha":..,"size":..}} 同士の差分。"""
    old_p, new_p = set(old), set(new)
    added = sorted(new_p - old_p)
    removed = sorted(old_p - new_p)
    modified = sorted(p for p in old_p & new_p if old[p]["sha"] != new[p]["sha"])
    unchanged = sorted(p for p in old_p & new_p if old[p]["sha"] == new[p]["sha"])
    # 名前変更の推定(内容が同一で、削除と追加が対になる場合)
    renamed = []
    sha_removed = {old[p]["sha"]: p for p in removed}
    for p in list(added):
        s = new[p]["sha"]
        if s in sha_removed:
            renamed.append({"from": sha_removed[s], "to": p})
    for r in renamed:
        added.remove(r["to"])
        removed.remove(r["from"])
    return {"added": added, "removed": removed, "modified": modified, "renamed": renamed, "unchanged": unchanged}


def text_diff(old_text: str | None, new_text: str | None, old_label="変更前", new_label="変更後", context=3):
    a = (old_text or "").splitlines()
    b = (new_text or "").splitlines()
    lines = list(difflib.unified_diff(a, b, old_label, new_label, lineterm="", n=context))
    added = sum(1 for ln in lines if ln.startswith("+") and not ln.startswith("+++"))
    removed = sum(1 for ln in lines if ln.startswith("-") and not ln.startswith("---"))
    return {"unified": "\n".join(lines), "added_lines": added, "removed_lines": removed}


def summarize(mdiff: dict, line_stats: dict | None = None) -> str:
    parts = []
    if mdiff["added"]:
        parts.append(f"追加{len(mdiff['added'])}")
    if mdiff["removed"]:
        parts.append(f"削除{len(mdiff['removed'])}")
    if mdiff["modified"]:
        parts.append(f"変更{len(mdiff['modified'])}")
    if mdiff["renamed"]:
        parts.append(f"名前変更{len(mdiff['renamed'])}")
    s = "、".join(parts) or "変更なし"
    if line_stats:
        s += f"(+{line_stats.get('added', 0)}行 / -{line_stats.get('removed', 0)}行)"
    return s
