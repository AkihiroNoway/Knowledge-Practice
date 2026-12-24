"""利用者の知識状態の推定と、知識不足(ギャップ)・内容重複の分析。

推定はすべて登録データのみに基づく。各知識には根拠(どの記録から推定したか)を付ける。
"""

from collections import defaultdict
from dataclasses import dataclass, field


@dataclass
class KnowledgeState:
    level: dict = field(default_factory=dict)      # topic -> 推定レベル(0〜3)
    evidence: dict = field(default_factory=lambda: defaultdict(list))  # topic -> [根拠文字列]

    def known(self, topic):
        return self.level.get(topic, 0)

    def _raise(self, topic, level, why):
        if level > self.level.get(topic, 0) or topic not in self.level:
            self.level[topic] = max(level, self.level.get(topic, 0))
        self.evidence[topic].append(why)


def knowledge_state(lib):
    """知識レベルの推定規則:
    1. 自己申告(user_knowledge)はそのレベル
    2. 既読書籍の「得られた知識」(gained)はそのレベル
    3. 既読書籍の「扱う内容」(covers)は、gained が未記録の場合に限りそのレベル
       (読んだが知識記録をしていない書籍も知識として数えるための推定。根拠に明記)
    """
    ks = KnowledgeState()
    for topic, lv in lib.user_knowledge.items():
        ks._raise(topic, lv, f"自己申告 レベル{lv}")
    for b in lib.books.values():
        if not b.is_read:
            continue
        for topic, lv in b.gained.items():
            ks._raise(topic, lv, f"既読「{b.title}」で得た知識 レベル{lv}")
        if not b.gained:
            for topic, lv in b.covers.items():
                ks._raise(topic, lv, f"既読「{b.title}」の扱う内容から推定 レベル{lv}")
    return ks


def field_experience(lib):
    """分野ごとの既読実績: 最大難易度・最大学習段階・冊数。"""
    from .constants import CATEGORY_STAGE

    exp = {}
    for b in lib.books.values():
        if not b.is_read:
            continue
        for f in b.fields:
            e = exp.setdefault(f, {"count": 0, "max_difficulty": None, "max_stage": None})
            e["count"] += 1
            if b.difficulty:
                e["max_difficulty"] = max(e["max_difficulty"] or 0, b.difficulty)
            st = CATEGORY_STAGE.get(b.category)
            if st:
                e["max_stage"] = max(e["max_stage"] or 0, st)
    return exp


def unmet_prerequisites(book, ks):
    return {t: lv for t, lv in book.prerequisites.items() if ks.known(t) < lv}


def knowledge_gaps(lib, ks=None):
    """知識不足の一覧。

    「必要とされている知識」= 未読書籍のうち (読みたい・読書中・所有) の前提知識 + 関心トピック。
    そのうち現在の推定レベルが不足するものをギャップとし、それを扱う未読登録書籍を示す。
    扱う書籍が未登録のものは「探索が必要」とする(書籍を推測で挙げない)。
    """
    ks = ks or knowledge_state(lib)
    needed = defaultdict(lambda: {"level": 0, "required_by": [], "by_books": set()})
    for b in lib.books.values():
        if b.is_read or not (b.want or b.owned or b.status == "reading"):
            continue
        for t, lv in unmet_prerequisites(b, ks).items():
            n = needed[t]
            n["level"] = max(n["level"], lv)
            n["required_by"].append(f"「{b.title}」の前提(レベル{lv})")
            n["by_books"].add(b.id)
    for (ttype, name), w in lib.interests.items():
        if ttype == "topic" and ks.known(name) < 2:
            n = needed[name]
            n["level"] = max(n["level"], 2)
            n["required_by"].append(f"関心トピック(重み{w})")
            n["by_books"].add(None)
    gaps = []
    for t, info in needed.items():
        covering = [
            b for b in lib.books.values()
            if not b.is_read and b.covers.get(t, 0) >= 1
        ]
        covering.sort(key=lambda b: (-(b.covers[t] >= info["level"]), b.difficulty or 9, b.id))
        gaps.append({
            "topic": t,
            "kind": lib.topics.get(t, "concept"),
            "current_level": ks.known(t),
            "required_level": info["level"],
            "required_by": info["required_by"],
            "required_by_books": info["by_books"],
            "covering_books": [b.id for b in covering],
        })
    gaps.sort(key=lambda g: (-len(g["required_by"]), -(g["required_level"] - g["current_level"]), g["topic"]))
    return gaps


def jaccard(a, b):
    a, b = set(a), set(b)
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


def overlap_pairs(lib, threshold=0.5):
    """扱う内容(covers)の Jaccard 係数が閾値以上の書籍ペアと、明示登録された重複関係。"""
    ids = sorted(lib.books)
    out = []
    for i, x in enumerate(ids):
        for y in ids[i + 1:]:
            bx, by = lib.books[x], lib.books[y]
            j = jaccard(bx.covers, by.covers)
            if j >= threshold:
                out.append({
                    "books": (x, y), "jaccard": round(j, 2),
                    "shared": sorted(set(bx.covers) & set(by.covers)), "source": "扱う内容の一致率",
                })
    for f, t, typ, note in lib.relations:
        if typ == "overlap":
            out.append({"books": (f, t), "jaccard": None, "shared": [], "source": f"登録済み重複関係 {note or ''}".strip()})
    return out
