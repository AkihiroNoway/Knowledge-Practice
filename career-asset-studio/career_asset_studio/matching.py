"""求人要件と登録データの照合。

照合は語の一致による一次判定であり、意味理解は行わない。判定は
「根拠あり / 部分的 / 該当なし」の3区分で示し、適合率や市場価値のような
数値スコアは算出しない(根拠の薄い数値化を避けるため)。
"""

from __future__ import annotations

import re

from .schema import PRIORITY, SKILL_COLLECTIONS
from .store import collection_of

STATUS_OK, STATUS_PARTIAL, STATUS_NONE = "根拠あり", "部分的", "該当なし"

_PRIORITY_RE = re.compile(r"^\s*(必須|歓迎|must|want)\s*[:：]\s*", re.IGNORECASE)
_KW_RE = re.compile(r"[\[［]([^\]］]+)[\]］]\s*$")


def parse_requirement(line: str) -> dict:
    priority = "must"
    m = _PRIORITY_RE.match(line)
    if m:
        priority = "want" if m.group(1).lower() in ("歓迎", "want") else "must"
        line = line[m.end():]
    keywords = []
    k = _KW_RE.search(line)
    if k:
        keywords = [x.strip() for x in re.split(r"[,、，/]", k.group(1)) if x.strip()]
        line = line[:k.start()].rstrip()
    return {"priority": priority, "priority_label": PRIORITY[priority],
            "text": line.strip(), "keywords": keywords}


def _terms(item: dict, collection: str) -> list[str]:
    """照合に使う語。名称・別名・タグ・使用技術。"""
    terms = []
    for key in ("name", "title"):
        if item.get(key):
            terms.append(item[key])
    terms += item.get("aliases") or []
    terms += item.get("tags") or []
    if collection == "projects":
        terms += item.get("technologies") or []
    return [t for t in terms if t and len(t.strip()) >= 2]


def _hit(req: dict, terms: list[str]) -> bool:
    text = req["text"].lower()
    for t in terms:
        tl = t.lower().strip()
        if tl in text:
            return True
        for kw in req["keywords"]:
            kwl = kw.lower()
            if kwl == tl or (len(kwl) >= 2 and kwl in tl) or (len(tl) >= 2 and tl in kwl):
                return True
    return False


def is_strong_evidence(item: dict) -> bool:
    col = collection_of(item["id"])
    if col in ("certifications",):
        return item.get("status") == "acquired"
    if col == "deliverables":
        return True
    if col in ("achievements", "improvements"):
        return item.get("provability") in ("A", "B", "C")
    if col == "evaluations":
        return True
    # プロジェクトは経験の記述であり、それ自体は第三者に示せる根拠ではない
    return False


def match_requirement(view, req: dict) -> dict:
    """1要件について、該当するスキルと根拠を集めて判定する。"""
    skills = []
    for col in SKILL_COLLECTIONS:
        for it in view.items(col):
            if _hit(req, _terms(it, col)):
                skills.append(it)
    direct = []  # スキルを経由せず直接一致した根拠(資格名・成果物タグなど)
    for col in ("certifications", "deliverables", "projects", "achievements", "improvements"):
        for it in view.items(col):
            if _hit(req, _terms(it, col)):
                direct.append(it)

    evidence = {}
    for s in skills:
        for col in ("achievements", "improvements", "deliverables", "certifications",
                    "evaluations", "projects"):
            for e in view.related(s["id"], col):
                evidence[e["id"]] = e
    for e in direct:
        evidence[e["id"]] = e

    strong = [e for e in evidence.values() if is_strong_evidence(e)]
    direct_strong = [e for e in direct if is_strong_evidence(e)]
    max_level = max((int(s.get("level") or 0) for s in skills), default=0)

    # 「根拠あり」: (a) 水準3以上のスキルに第三者に示せる根拠がある、または
    #              (b) 要件に直接一致した項目自体が根拠(取得済み資格・成果物・A～Cの実績等)
    if (skills and max_level >= 3 and strong) or direct_strong:
        status = STATUS_OK
    elif skills or evidence:
        status = STATUS_PARTIAL
    else:
        status = STATUS_NONE

    reasons = []
    if status == STATUS_PARTIAL:
        if skills and max_level < 3:
            reasons.append(f"登録水準が{max_level}(独力での実務適用に未達)")
        pending = [e for e in direct if collection_of(e["id"]) == "certifications"
                   and e.get("status") != "acquired"]
        for c in pending:
            reasons.append(f"資格「{c['name']}」は未取得")
        if not strong and not pending:
            reasons.append("第三者に示せる根拠が未登録")
    elif status == STATUS_NONE:
        reasons.append("対応するスキル・経験が未登録(登録漏れの可能性も確認)")
    # 表示順: 直接一致 → 根拠の強いもの → その他
    order = {e["id"]: i for i, e in enumerate(direct)}
    ev_sorted = sorted(evidence.values(),
                       key=lambda e: (e["id"] not in order, not is_strong_evidence(e),
                                      e.get("provability") or "Z"))
    return {"requirement": req, "status": status, "skills": skills,
            "evidence": ev_sorted, "strong": strong,
            "max_level": max_level, "reasons": reasons}


def match_job(view, job: dict) -> list[dict]:
    reqs = [parse_requirement(x) for x in (job.get("requirements") or []) if x.strip()]
    return [match_requirement(view, r) for r in reqs]
