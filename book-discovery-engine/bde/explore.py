"""分野横断探索: 共通原理・共通概念・書籍関係のグラフから、分野をまたぐつながりを探す。"""

from collections import defaultdict, deque

from .constants import RELATION_TYPES


def principle_map(lib, min_fields=2, include_concepts=False):
    """原理(または概念)ごとに、それを扱う書籍を分野別に集約する。
    min_fields 以上の分野にまたがるものを「分野横断の共通原理」として返す。"""
    out = []
    for topic, kind in sorted(lib.topics.items()):
        if kind != "principle" and not include_concepts:
            continue
        by_field = defaultdict(list)
        for b in lib.books.values():
            if topic in b.covers or topic in b.gained:
                for f in (b.fields or ["(分野未登録)"]):
                    by_field[f].append(b.id)
        n_books = len({i for ids in by_field.values() for i in ids})
        if len(by_field) >= min_fields and n_books >= 2:
            out.append({"topic": topic, "kind": kind, "fields": dict(sorted(by_field.items()))})
    out.sort(key=lambda x: (-len(x["fields"]), x["topic"]))
    return out


def cross_field_neighbors(lib, book_id):
    """指定書籍と分野が重ならず、原理・概念を共有する書籍、および登録された関係を持つ書籍。"""
    b = lib.books[book_id]
    mine = set(b.covers) | set(b.gained)
    out = []
    for o in lib.books.values():
        if o.id == book_id:
            continue
        theirs = set(o.covers) | set(o.gained)
        shared = mine & theirs
        same_field = bool(set(o.fields) & set(b.fields))
        rels = [
            RELATION_TYPES[t] + (f"({n})" if n else "")
            for f, to, t, n in lib.relations if {f, to} == {book_id, o.id}
        ]
        if not shared and not rels:
            continue
        if same_field and not rels:
            continue
        prin = sorted(t for t in shared if lib.topics.get(t) == "principle")
        out.append({
            "book": o.id, "same_field": same_field,
            "shared_principles": prin, "shared_concepts": sorted(shared - set(prin)),
            "relations": rels,
        })
    out.sort(key=lambda x: (x["same_field"], -len(x["shared_principles"]), -len(x["shared_concepts"]), x["book"]))
    return out


def build_graph(lib):
    """ノード: ('book', id) / ('topic', name)。辺に意味ラベルを持たせる。"""
    g = defaultdict(list)

    def link(a, b, label):
        g[a].append((b, label))
        g[b].append((a, label))

    for b in lib.books.values():
        for t in set(b.covers) | set(b.gained):
            kind = "共通原理" if lib.topics.get(t) == "principle" else "概念"
            link(("book", b.id), ("topic", t), f"扱う{kind}")
        for t in b.prerequisites:
            link(("book", b.id), ("topic", t), "前提知識")
    for f, t, typ, n in lib.relations:
        link(("book", f), ("book", t), RELATION_TYPES[typ])
    return g


def find_path(lib, from_book, to_book, max_depth=8):
    """2冊の書籍を結ぶ最短の知識経路(書籍・トピック・関係を経由)を幅優先探索で求める。"""
    g = build_graph(lib)
    start, goal = ("book", from_book), ("book", to_book)
    prev = {start: None}
    q = deque([(start, 0)])
    while q:
        node, d = q.popleft()
        if node == goal:
            break
        if d >= max_depth:
            continue
        for nxt, label in sorted(g[node], key=lambda x: str(x)):
            if nxt not in prev:
                prev[nxt] = (node, label)
                q.append((nxt, d + 1))
    if goal not in prev:
        return None
    path = []
    cur = goal
    while prev[cur] is not None:
        p, label = prev[cur]
        path.append((p, label, cur))
        cur = p
    return list(reversed(path))


def describe_node(lib, node):
    kind, key = node
    if kind == "book":
        b = lib.books[key]
        return f"書籍「{b.title}」[{b.id}]({'・'.join(b.fields) or '分野未登録'})"
    k = "共通原理" if lib.topics.get(key) == "principle" else "概念"
    return f"{k}「{key}」"
