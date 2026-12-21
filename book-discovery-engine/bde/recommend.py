"""次に読む書籍の推薦。

各評価軸は登録データから計算し、推薦理由は計算に使った具体的な記録から生成する。
データが無い軸は「評価対象外」として重みを再配分し、推測で理由を作らない。
"""

from dataclasses import dataclass, field

from .constants import CATEGORY_STAGE, FORWARD_RELATIONS, RELATION_TYPES
from .knowledge import field_experience, knowledge_gaps, knowledge_state, unmet_prerequisites

AXES = {
    "readiness": "前提知識の充足",
    "gap_fill": "知識不足の補完",
    "interest": "関心領域との一致",
    "connection": "既読・目標書籍との関係",
    "novelty": "新規性(内容重複の少なさ)",
    "difficulty": "難易度・段階の適合",
    "cross_field": "分野横断性",
}

STRATEGIES = {
    # 均衡型: 読める・役立つ・関心に合う本
    "balanced": {"readiness": .25, "gap_fill": .15, "interest": .20, "connection": .15,
                 "novelty": .10, "difficulty": .10, "cross_field": .05},
    # 不足補完型: 読みたい本の前提を埋める
    "gap": {"readiness": .20, "gap_fill": .40, "interest": .10, "connection": .10,
            "novelty": .10, "difficulty": .10, "cross_field": .00},
    # 深化型: 既読分野を段階的に深める
    "deepen": {"readiness": .20, "gap_fill": .05, "interest": .20, "connection": .30,
               "novelty": .05, "difficulty": .20, "cross_field": .00},
    # 越境型: 共通原理を手がかりに別分野へ
    "explore": {"readiness": .15, "gap_fill": .05, "interest": .15, "connection": .05,
                "novelty": .20, "difficulty": .05, "cross_field": .35},
}

STRATEGY_LABELS = {
    "balanced": "均衡型", "gap": "不足補完型", "deepen": "深化型", "explore": "越境型(分野横断)",
}


@dataclass
class Recommendation:
    book: object
    score: float
    axes: dict                       # axis -> score(0..1) or None
    reasons: list = field(default_factory=list)
    cautions: list = field(default_factory=list)
    unmet: dict = field(default_factory=dict)
    coverage: float = 0.0            # 評価に使えた重みの割合(データ充足度)


def recommend(lib, strategy="balanced", limit=10, scope="all", ks=None):
    """scope: all=未読全件 / owned=所有のみ / buy=未所有のみ / want=読みたいのみ"""
    if strategy not in STRATEGIES:
        raise ValueError(f"strategy は {', '.join(STRATEGIES)} のいずれか")
    weights = STRATEGIES[strategy]
    ks = ks or knowledge_state(lib)
    exp = field_experience(lib)
    gaps = {g["topic"]: g for g in knowledge_gaps(lib, ks)}
    read_books = [b for b in lib.books.values() if b.is_read]
    principles = lib.principles()

    recs = []
    for b in lib.books.values():
        if b.is_read:
            continue
        if scope == "owned" and not b.owned:
            continue
        if scope == "buy" and b.owned:
            continue
        if scope == "want" and not b.want:
            continue
        r = Recommendation(book=b, score=0.0, axes={})
        _readiness(b, ks, r)
        _gap_fill(b, gaps, r)
        _interest(b, lib, r)
        _connection(b, lib, r)
        _novelty(b, ks, read_books, r)
        _difficulty(b, exp, r)
        _cross_field(b, read_books, principles, r)

        total_w = sum(w for a, w in weights.items() if r.axes.get(a) is not None and w > 0)
        all_w = sum(w for w in weights.values() if w > 0)
        score = sum(weights[a] * r.axes[a] for a in weights if r.axes.get(a) is not None and weights[a] > 0)
        score = score / total_w if total_w else 0.0
        r.coverage = total_w / all_w if all_w else 0.0
        bonus = 0.0
        if b.want:
            bonus += 0.05
            r.reasons.append("「読みたい書籍」に登録済み")
        if b.status == "reading":
            bonus += 0.05
            r.reasons.append("読書中")
        if b.purpose:
            r.reasons.append(f"登録された読書目的: {b.purpose}")
        missing = [AXES[a] for a in weights if weights[a] > 0 and r.axes.get(a) is None]
        if missing:
            r.cautions.append("データ不足で評価対象外: " + "、".join(missing))
        r.score = round(min(1.0, score + bonus), 3)
        recs.append(r)
    recs.sort(key=lambda r: (-r.score, -r.coverage, r.book.id))
    return recs[:limit] if limit else recs


# ---------------------------------------------------------------- 各評価軸

def _readiness(b, ks, r):
    if not b.prerequisites:
        r.axes["readiness"] = None
        return
    unmet = unmet_prerequisites(b, ks)
    r.unmet = unmet
    met = len(b.prerequisites) - len(unmet)
    r.axes["readiness"] = met / len(b.prerequisites)
    if not unmet:
        r.reasons.append(f"前提知識 {len(b.prerequisites)}件をすべて満たす(" + "、".join(b.prerequisites) + ")")
    else:
        r.cautions.append(
            "不足する前提知識: " + "、".join(f"{t}(必要{lv}/現在{ks.known(t)})" for t, lv in unmet.items())
        )


def _gap_fill(b, gaps, r):
    if not b.covers:
        r.axes["gap_fill"] = None
        return
    # 自分自身の前提知識だけが理由のギャップは「補完」とみなさない
    hits = [t for t in b.covers if t in gaps and gaps[t]["required_by_books"] - {b.id}]
    r.axes["gap_fill"] = min(1.0, len(hits) / 2)
    for t in hits:
        g = gaps[t]
        why = [w for w in g["required_by"] if f"「{b.title}」" not in w]
        r.reasons.append(f"知識不足「{t}」を扱う(必要とする理由: {'、'.join(why)})")


def _interest(b, lib, r):
    if not lib.interests:
        r.axes["interest"] = None
        return
    best, hits = 0, []
    for f in b.fields:
        w = lib.interests.get(("field", f))
        if w:
            best = max(best, w)
            hits.append(f"分野「{f}」(重み{w})")
    for t in b.covers:
        w = lib.interests.get(("topic", t))
        if w:
            best = max(best, w)
            hits.append(f"トピック「{t}」(重み{w})")
    r.axes["interest"] = best / 5
    if hits:
        r.reasons.append("関心領域に一致: " + "、".join(hits))


def _connection(b, lib, r):
    read_ids = {x.id for x in lib.books.values() if x.is_read}
    score = 0.0
    any_rel = False  # 評価に使える関係(既読書籍・読みたい/所有書籍との関係)があるか
    for f, t, typ, note in lib.relations:
        if b.id not in (f, t):
            continue
        other = t if f == b.id else f
        ob = lib.books[other]
        n = f"({note})" if note else ""
        if t == b.id and f in read_ids and typ in FORWARD_RELATIONS:
            score = max(score, 1.0)
            any_rel = True
            r.reasons.append(f"既読「{ob.title}」から続く関係: {RELATION_TYPES[typ]}{n}")
        elif f == b.id and typ == "prerequisite_of" and not ob.is_read and (ob.want or ob.owned):
            score = max(score, 0.8)
            any_rel = True
            r.reasons.append(f"読みたい/所有書籍「{ob.title}」の前提書として登録{n}")
        elif other in read_ids and typ in ("compare", "shared_principle", "reference"):
            score = max(score, 0.6)
            any_rel = True
            r.reasons.append(f"既読「{ob.title}」と関係: {RELATION_TYPES[typ]}{n}")
        elif other in read_ids and typ == "overlap":
            score = max(score, 0.0)
            any_rel = True
            r.cautions.append(f"既読「{ob.title}」と内容重複として登録{n}")
        elif t == b.id and f not in read_ids and typ in ("prerequisite_of",):
            r.cautions.append(f"前提書「{ob.title}」が未読")
    r.axes["connection"] = score if any_rel else None


def _novelty(b, ks, read_books, r):
    if not b.covers:
        r.axes["novelty"] = None
        return
    known = [t for t, lv in b.covers.items() if ks.known(t) >= lv]
    ratio = len(known) / len(b.covers)
    r.axes["novelty"] = 1 - ratio
    if ratio >= 0.7:
        r.cautions.append(f"扱う内容の{round(ratio*100)}%が既知(" + "、".join(known) + ")")
    elif ratio == 0:
        r.reasons.append(f"扱う内容 {len(b.covers)}件がすべて未習得")
    new = [t for t in b.covers if t not in known]
    if 0 < ratio < 0.7:
        r.reasons.append("新しく学べる内容: " + "、".join(new))


def _difficulty(b, exp, r):
    if not b.difficulty and not CATEGORY_STAGE.get(b.category):
        r.axes["difficulty"] = None
        return
    parts = []
    if b.difficulty:
        levels = [exp[f]["max_difficulty"] for f in b.fields if f in exp and exp[f]["max_difficulty"]]
        if levels:
            base = max(levels)
            ideal = min(5, base + 1)
            basis = f"同分野既読の最高難易度{base}"
        else:
            ideal, basis = 2, "同分野の既読なし(難易度2を目安)"
        fit = 1 - abs(b.difficulty - ideal) / 4
        parts.append(fit)
        if b.difficulty <= ideal:
            r.reasons.append(f"難易度{b.difficulty}は現在の段階に適合({basis})")
        else:
            r.cautions.append(f"難易度{b.difficulty}は目安{ideal}より高い({basis})")
    stage = CATEGORY_STAGE.get(b.category)
    if stage:
        stages = [exp[f]["max_stage"] for f in b.fields if f in exp and exp[f]["max_stage"]]
        cur = max(stages) if stages else 0
        fit = 1.0 if stage == cur + 1 else (0.7 if stage <= cur else max(0.0, 1 - 0.35 * (stage - cur - 1)))
        parts.append(fit)
        if stage == cur + 1:
            r.reasons.append(f"分類「{b.category}」は同分野の次の学習段階")
        elif stage > cur + 1:
            r.cautions.append(f"分類「{b.category}」は同分野の既読段階を{stage - cur - 1}段階飛び越える")
    r.axes["difficulty"] = sum(parts) / len(parts)


def _cross_field(b, read_books, principles, r):
    if not b.fields or not b.covers:
        r.axes["cross_field"] = None
        return
    my_fields = set(b.fields)
    bridges = []
    for rb in read_books:
        if not rb.fields or set(rb.fields) & my_fields:
            continue
        shared = set(rb.covers) & set(b.covers)
        if not shared:
            continue
        prin = sorted(shared & principles)
        bridges.append((rb, prin, sorted(shared - principles)))
    if not bridges:
        r.axes["cross_field"] = 0.0
        return
    has_principle = any(p for _, p, _ in bridges)
    r.axes["cross_field"] = 1.0 if has_principle else 0.6
    for rb, prin, conc in bridges[:3]:
        if prin:
            r.reasons.append(
                f"別分野の既読「{rb.title}」({'・'.join(rb.fields)})と共通原理「{'、'.join(prin)}」でつながる"
            )
        else:
            r.reasons.append(f"別分野の既読「{rb.title}」と共通概念「{'、'.join(conc)}」を共有")
