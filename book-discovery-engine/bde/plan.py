"""読書計画・購入候補・テーマ別書籍リストの生成。"""

import datetime as dt
import math
from collections import defaultdict

from .constants import CATEGORIES, CATEGORY_STAGE
from .knowledge import knowledge_state
from .recommend import recommend

DEFAULT_DAYS_PER_BOOK = 14


def reading_plan(lib, count=6, strategy="balanced", scope="all", pages_per_day=20,
                 start=None, book_ids=None, theme=None):
    """推薦上位(または指定書籍・テーマ)から、前提関係を守る順序で読書計画を作る。

    順序の制約(A→B は A を先に読む):
      - 登録関係 prerequisite_of / sequel / advanced
      - A が扱う内容に、B の不足前提知識が含まれる場合
    期間: 頁数 ÷ 1日の頁数。頁数未登録の本は DEFAULT_DAYS_PER_BOOK 日と仮定し、その旨を明記する。
    """
    ks = knowledge_state(lib)
    all_recs = {r.book.id: r for r in recommend(lib, strategy=strategy, limit=0, scope="all", ks=ks)}
    notes = []
    if book_ids:
        chosen = [i for i in book_ids if i in lib.books and not lib.books[i].is_read]
    elif theme:
        if theme not in lib.themes:
            raise ValueError(f"テーマ '{theme}' は未登録です")
        chosen = [i for i, _ in lib.themes[theme]["books"] if not lib.books[i].is_read]
    else:
        scoped = recommend(lib, strategy=strategy, limit=count, scope=scope, ks=ks)
        chosen = [r.book.id for r in scoped]

    # 前提書を補う(登録関係 prerequisite_of の未読書籍)
    added = True
    while added:
        added = False
        for f, t, typ, _ in lib.relations:
            if typ == "prerequisite_of" and t in chosen and f not in chosen and not lib.books[f].is_read:
                chosen.append(f)
                notes.append(f"「{lib.books[f].title}」を「{lib.books[t].title}」の前提書として追加")
                added = True

    order, cyc = _topo_order(lib, chosen, all_recs)
    if cyc:
        notes.append("前提関係に循環があるため、一部は推薦スコア順で配置: " + "、".join(lib.books[i].title for i in cyc))

    day = start or dt.date.today()
    rows = []
    for i, bid in enumerate(order, 1):
        b = lib.books[bid]
        earlier = [lib.books[x] for x in order[:i - 1]]
        plan_notes = []
        for t, lv in b.prerequisites.items():
            if ks.known(t) >= lv:
                continue
            src = [e.title for e in earlier if e.covers.get(t, 0) >= 1]
            if src:
                plan_notes.append(f"前提知識「{t}」は計画内の先行書籍で補う: " + "、".join(f"「{x}」" for x in src))
            else:
                plan_notes.append(f"前提知識「{t}」を補う書籍が計画内にない(必要レベル{lv})")
        earlier_titles = {e.title for e in earlier}
        if b.pages:
            days = max(1, math.ceil(b.pages / pages_per_day))
            basis = f"{b.pages}頁÷{pages_per_day}頁/日"
        else:
            days = DEFAULT_DAYS_PER_BOOK
            basis = f"頁数未登録のため{DEFAULT_DAYS_PER_BOOK}日と仮定"
        end = day + dt.timedelta(days=days - 1)
        rec = all_recs.get(bid)
        rows.append({
            "order": i, "book": bid, "start": day.isoformat(), "end": end.isoformat(),
            "days": days, "basis": basis, "owned": b.owned,
            "score": rec.score if rec else None,
            "reasons": rec.reasons if rec else [],
            # 計画内で先に読む前提書・前提知識に関する注意は、計画上の補完状況に置き換える
            "cautions": [c for c in (rec.cautions if rec else [])
                         if not c.startswith("不足する前提知識")
                         and not any(c == f"前提書「{t}」が未読" for t in earlier_titles)],
            "plan_notes": plan_notes,
        })
        day = end + dt.timedelta(days=1)
    return {"rows": rows, "notes": notes, "strategy": strategy, "pages_per_day": pages_per_day}


def _topo_order(lib, ids, recs):
    ids = list(dict.fromkeys(ids))
    idset = set(ids)
    ks = knowledge_state(lib)
    edges = defaultdict(set)
    for f, t, typ, _ in lib.relations:
        if typ in ("prerequisite_of", "sequel", "advanced") and f in idset and t in idset:
            edges[f].add(t)
    for a in ids:
        for b in ids:
            if a == b:
                continue
            need = {t for t, lv in lib.books[b].prerequisites.items() if ks.known(t) < lv}
            if need & set(lib.books[a].covers):
                # 逆向きの依存もある場合は循環として扱う
                edges[a].add(b)
    indeg = {i: 0 for i in ids}
    for a in edges:
        for b in edges[a]:
            indeg[b] += 1

    def key(i):
        r = recs.get(i)
        return (-(r.score if r else 0), i)

    ready = sorted([i for i in ids if indeg[i] == 0], key=key)
    order = []
    while ready:
        n = ready.pop(0)
        order.append(n)
        for m in edges[n]:
            indeg[m] -= 1
            if indeg[m] == 0:
                ready.append(m)
        ready.sort(key=key)
    rest = [i for i in ids if i not in order]
    return order + sorted(rest, key=key), rest


def purchase_candidates(lib, strategy="balanced", limit=15):
    """未所有の未読書籍を推薦スコア順に並べる。価格・在庫は管理しない(取得根拠がないため)。"""
    recs = recommend(lib, strategy=strategy, limit=0, scope="buy")
    recs.sort(key=lambda r: (-(1 if r.book.want else 0), -r.score, r.book.id))
    return recs[:limit] if limit else recs


def theme_lists(lib):
    """テーマごとの書籍リスト。学習段階(入門→体系的教科書→専門書→原典)→難易度の順に並べ、
    段階外(実務書・歴史・思想)は後ろに置く。"""
    out = []
    for name, t in lib.themes.items():
        books = [lib.books[i] for i, _ in t["books"]]
        notes = {i: n for i, n in t["books"]}
        books.sort(key=lambda b: (
            CATEGORY_STAGE.get(b.category) or 9,
            CATEGORIES.index(b.category) if b.category in CATEGORIES else 99,
            b.difficulty or 9, b.id,
        ))
        out.append({
            "theme": name, "purpose": t["purpose"],
            "books": [(b.id, notes.get(b.id)) for b in books],
            "read": sum(1 for b in books if b.is_read), "total": len(books),
        })
    return out
