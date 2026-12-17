"""理解状況に応じた推薦.

- 前提知識の問題: 解いた問題の「前提知識」に挙げた概念を扱う問題(習熟度の低い順)
- 類似問題: 同じ概念・共通タグ・同じ分野の問題
  - 自己評価が低い(0-1)場合: 同じ形式・同程度以下の難易度を優先し、もう一度確かめる
  - 自己評価が高い(2-3)場合: 同じ概念の別形式を優先し、知識の転用を確かめる
"""

from __future__ import annotations

import json
import sqlite3

from .db import now_iso
from .repo import get_question


def _candidates(conn: sqlite3.Connection) -> list[dict]:
    rows = conn.execute(
        """SELECT q.id, q.title, q.qtype, q.concept, q.tags, q.prerequisites, q.difficulty, q.domain_id, q.is_sample,
                  d.name AS domain_name, r.mastery, r.due_at, r.last_score
           FROM questions q JOIN domains d ON d.id=q.domain_id LEFT JOIN review_state r ON r.question_id=q.id
           WHERE q.archived=0 AND d.archived=0"""
    ).fetchall()

    out = []
    for r in rows:
        d = dict(r)
        d["tags"] = json.loads(d["tags"] or "[]")
        d["prerequisites"] = json.loads(d["prerequisites"] or "[]")
        out.append(d)
    return out


def _brief(c: dict, reason: str, kind: str) -> dict:
    return {
        "id": c["id"],
        "title": c["title"],
        "qtype": c["qtype"],
        "concept": c["concept"],
        "domain_name": c["domain_name"],
        "difficulty": c["difficulty"],
        "mastery": c["mastery"],
        "kind": kind,
        "reason": reason,
    }


def _norm(s: str) -> str:
    return (s or "").strip().lower()


def for_question(conn, qid: int, score: int | None = None, limit: int = 5) -> dict:
    q = get_question(conn, qid)
    if score is None:
        score = q.get("last_score")
    cands = [c for c in _candidates(conn) if c["id"] != qid]
    prereq_names = {_norm(p) for p in q["prerequisites"]}

    prereqs = []
    for c in cands:
        if c["concept"] and _norm(c["concept"]) in prereq_names:
            prereqs.append(c)
    prereqs.sort(key=lambda c: (c["mastery"] if c["mastery"] is not None else -1, c["difficulty"]))
    prereq_items = [_brief(c, f"前提知識「{c['concept']}」", "prerequisite") for c in prereqs[:limit]]

    weak = score is not None and score <= 1
    tags = set(q["tags"])
    scored = []
    for c in cands:
        if c["id"] in {p["id"] for p in prereqs[:limit]}:
            continue
        s = 0.0
        reasons = []
        same_concept = bool(q["concept"]) and _norm(c["concept"]) == _norm(q["concept"])
        if same_concept:
            s += 3
            reasons.append(f"同じ概念「{q['concept']}」")
        common = tags & set(c["tags"])
        if tags and common:
            s += 2 * len(common) / len(tags | set(c["tags"]))
            reasons.append("共通タグ: " + "、".join(sorted(common)[:3]))
        if c["domain_id"] == q["domain_id"]:
            s += 0.5
        if s < 1:
            continue
        if weak:
            if c["qtype"] == q["qtype"]:
                s += 1
                reasons.append("同じ形式で再確認")
            if c["difficulty"] <= q["difficulty"]:
                s += 0.5
        else:
            if same_concept and c["qtype"] != q["qtype"]:
                s += 1
                reasons.append("別の形式で転用を確認")
            if c["difficulty"] >= q["difficulty"]:
                s += 0.3
        if c["mastery"] is None or c["mastery"] < 0.8:
            s += 0.3
        scored.append((s, c, reasons))
    scored.sort(key=lambda t: (-t[0], t[1]["id"]))
    similar_items = [_brief(c, " / ".join(r) or "関連", "similar") for s, c, r in scored[:limit]]

    if weak and prereq_items:
        message = "想起が不十分でした。まず前提知識の問題で土台を確認することを推奨します。"
    elif weak:
        message = "想起が不十分でした。模範解答の要素を確認したうえで、類似問題で再確認しましょう。"
    elif score is not None:
        message = "よく想起できています。別の形式の問題で、知識を転用できるか確かめましょう。"
    else:
        message = ""
    return {"question_id": qid, "score": score, "message": message, "prerequisites": prereq_items, "similar": similar_items}


def overview(conn, limit: int = 8) -> dict:
    """ダッシュボード用: 苦手概念の前提・期限到来の復習・未学習."""
    cands = _candidates(conn)
    now = now_iso()
    due = sorted([c for c in cands if c["due_at"] and c["due_at"] <= now], key=lambda c: c["due_at"])
    by_concept: dict[str, list[dict]] = {}
    for c in cands:
        if c["concept"]:
            by_concept.setdefault(_norm(c["concept"]), []).append(c)
    weak = [c for c in cands if c["mastery"] is not None and c["mastery"] < 0.5]
    items: list[dict] = []
    seen: set[int] = set()

    def add(c: dict, reason: str, kind: str) -> None:
        if c["id"] in seen or len(items) >= limit:
            return
        seen.add(c["id"])
        items.append(_brief(c, reason, kind))

    for w in sorted(weak, key=lambda c: c["mastery"]):
        for p in w["prerequisites"]:
            for c in sorted(by_concept.get(_norm(p), []), key=lambda c: c["mastery"] if c["mastery"] is not None else -1):
                if c["mastery"] is None or c["mastery"] < 0.8:
                    add(c, f"苦手な「{w['title']}」の前提知識", "prerequisite")
    for c in due:
        add(c, "復習期限が到来", "due")
    for c in sorted(weak, key=lambda c: c["mastery"]):
        add(c, "習熟度が低い", "weak")
    for c in sorted([c for c in cands if c["mastery"] is None], key=lambda c: (c["difficulty"], c["id"])):
        add(c, "未学習", "new")
    return {"items": items}
