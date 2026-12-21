"""Markdown / CSV / JSON 出力。"""

import csv
import datetime as dt
import io
import json

from .constants import DIFFICULTY_LABELS, STATUSES
from .explore import cross_field_neighbors, describe_node, find_path, principle_map
from .knowledge import knowledge_gaps, knowledge_state, overlap_pairs
from .ndl import ATTRIBUTION
from .plan import purchase_candidates, reading_plan, theme_lists
from .recommend import AXES, STRATEGY_LABELS, recommend


def _esc(s):
    return str(s if s is not None else "").replace("|", "\\|").replace("\n", " ")


def _flags(b):
    f = [STATUSES[b.status]]
    f.append("所有" if b.owned else "未所有")
    if b.want:
        f.append("読みたい")
    return "・".join(f)


def _bib_line(b):
    if b.bib_source == "ndlsearch":
        return f"国立国会図書館サーチ(取得日 {b.bib_retrieved_at or '不明'})"
    return "手入力"


# ---------------------------------------------------------------- 一覧・詳細

def md_book_list(lib, books=None):
    books = books if books is not None else list(lib.books.values())
    lines = ["| ID | 書名 | 著者 | 出版社 | 分類 | 難易度 | 分野 | 状態 |", "|---:|---|---|---|---|---:|---|---|"]
    for b in books:
        lines.append(
            f"| {b.id} | {_esc(b.title)} | {_esc('・'.join(b.authors))} | {_esc(b.publisher)} | "
            f"{_esc(b.category)} | {b.difficulty or ''} | {_esc('・'.join(b.fields))} | {_flags(b)} |"
        )
    return "\n".join(lines)


def md_book_detail(lib, book_id):
    b = lib.books[book_id]
    L = [f"## [{b.id}] {b.title}", ""]
    L.append(f"- 著者: {'・'.join(b.authors) or '未登録'}")
    L.append(f"- 出版社: {b.publisher or '未登録'} / 出版年: {b.published or '未登録'} / ISBN: {b.isbn or '未登録'}")
    L.append(f"- 分類: {b.category or '未分類'} / 難易度: "
             + (f"{b.difficulty}({DIFFICULTY_LABELS[b.difficulty]})" if b.difficulty else "未登録"))
    L.append(f"- 分野: {'・'.join(b.fields) or '未登録'} / 頁数: {b.pages or '未登録'}")
    L.append(f"- 状態: {_flags(b)}" + (f" / 読了日: {b.read_on}" if b.read_on else ""))
    L.append(f"- 読書目的: {b.purpose or '未登録'}")
    L.append(f"- 書誌情報の出典: {_bib_line(b)}" + (f" {b.bib_source_url}" if b.bib_source_url else ""))

    def topics(d):
        return "、".join(f"{t}(L{lv})" + ("※共通原理" if lib.topics.get(t) == "principle" else "") for t, lv in d.items()) or "未登録"

    L.append(f"- 扱う内容: {topics(b.covers)}")
    L.append(f"- 前提知識: {topics(b.prerequisites)}")
    L.append(f"- 得られた知識: {topics(b.gained)}")
    for t, n in b.gained_notes.items():
        L.append(f"  - {t}: {n}")
    rels = [(f, t, typ, n) for f, t, typ, n in lib.relations if b.id in (f, t)]
    if rels:
        from .constants import RELATION_TYPES
        L.append("- 関連書籍:")
        for f, t, typ, n in rels:
            o = lib.books[t if f == b.id else f]
            arrow = "→" if f == b.id else "←"
            L.append(f"  - {arrow} 「{o.title}」[{o.id}] {RELATION_TYPES[typ]}" + (f"({n})" if n else ""))
    if b.themes:
        L.append(f"- テーマ: {'、'.join(b.themes)}")
    if b.notes:
        L.append(f"- メモ: {b.notes}")
    return "\n".join(L)


# ---------------------------------------------------------------- 推薦・分析

def md_recommendations(lib, recs, strategy):
    L = [f"## 次に読む候補({STRATEGY_LABELS[strategy]})", ""]
    if not recs:
        return "\n".join(L + ["候補となる未読書籍がありません。書籍を登録してください。"])
    for i, r in enumerate(recs, 1):
        b = r.book
        L.append(f"### {i}. {b.title} [{b.id}] スコア {r.score:.2f}(データ充足度 {round(r.coverage*100)}%)")
        L.append(f"- {'・'.join(b.authors) or '著者未登録'} / {b.category or '未分類'} / 難易度 {b.difficulty or '未登録'} / {_flags(b)}")
        axes = " / ".join(f"{AXES[a]} {'—' if v is None else f'{v:.2f}'}" for a, v in r.axes.items())
        L.append(f"- 評価軸: {axes}")
        if r.reasons:
            L.append("- 推薦理由(登録データに基づく):")
            L += [f"  - {x}" for x in r.reasons]
        if r.cautions:
            L.append("- 注意点:")
            L += [f"  - {x}" for x in r.cautions]
        L.append("")
    return "\n".join(L)


def md_gaps(lib):
    gaps = knowledge_gaps(lib)
    L = ["## 知識不足(ギャップ)", ""]
    if not gaps:
        return "\n".join(L + ["検出された知識不足はありません(読みたい・所有・読書中の書籍の前提知識と関心トピックで判定)。"])
    L += ["| トピック | 種別 | 現在 | 必要 | 必要とする理由 | 補える登録書籍 |", "|---|---|---:|---:|---|---|"]
    for g in gaps:
        books = "、".join(f"{lib.books[i].title}[{i}]" for i in g["covering_books"]) or "登録書籍なし(探索が必要)"
        kind = "共通原理" if g["kind"] == "principle" else "概念"
        L.append(f"| {_esc(g['topic'])} | {kind} | {g['current_level']} | {g['required_level']} | "
                 f"{_esc('、'.join(g['required_by']))} | {_esc(books)} |")
    return "\n".join(L)


def md_knowledge(lib):
    ks = knowledge_state(lib)
    L = ["## 現在の知識体系(推定)", "", "| トピック | 種別 | レベル | 根拠 |", "|---|---|---:|---|"]
    for t in sorted(ks.level, key=lambda x: (-ks.level[x], x)):
        kind = "共通原理" if lib.topics.get(t) == "principle" else "概念"
        L.append(f"| {_esc(t)} | {kind} | {ks.level[t]} | {_esc('; '.join(ks.evidence[t]))} |")
    if len(L) == 4:
        L.append("| (なし) | | | |")
    return "\n".join(L)


def md_overlaps(lib, threshold=0.5):
    pairs = overlap_pairs(lib, threshold)
    L = [f"## 内容重複(扱う内容の一致率 {threshold} 以上、または登録済み重複)", ""]
    if not pairs:
        return "\n".join(L + ["該当なし"])
    for p in pairs:
        a, b = (lib.books[i] for i in p["books"])
        j = f"一致率 {p['jaccard']}" if p["jaccard"] is not None else p["source"]
        shared = f" 共通: {'、'.join(p['shared'])}" if p["shared"] else ""
        L.append(f"- 「{a.title}」({STATUSES[a.status]}) ⇔ 「{b.title}」({STATUSES[b.status]}): {j}{shared}")
    return "\n".join(L)


def md_principles(lib, include_concepts=False):
    pm = principle_map(lib, include_concepts=include_concepts)
    L = ["## 分野横断の共通原理", ""]
    if not pm:
        return "\n".join(L + ["2分野以上にまたがる共通原理は未登録です。書籍登録時に --principle で原理を付与してください。"])
    for p in pm:
        k = "共通原理" if p["kind"] == "principle" else "概念"
        L.append(f"### {k}「{p['topic']}」({len(p['fields'])}分野)")
        for f, ids in p["fields"].items():
            L.append(f"- {f}: " + "、".join(f"{lib.books[i].title}[{i}]({STATUSES[lib.books[i].status]})" for i in ids))
        L.append("")
    return "\n".join(L)


def md_neighbors(lib, book_id):
    b = lib.books[book_id]
    L = [f"## 「{b.title}」から分野を越えて探索", ""]
    ns = cross_field_neighbors(lib, book_id)
    if not ns:
        return "\n".join(L + ["共有する原理・概念や登録関係を持つ書籍がありません。"])
    for n in ns:
        o = lib.books[n["book"]]
        tag = "同分野(登録関係あり)" if n["same_field"] else f"別分野: {'・'.join(o.fields) or '未登録'}"
        parts = []
        if n["shared_principles"]:
            parts.append("共通原理 " + "、".join(n["shared_principles"]))
        if n["shared_concepts"]:
            parts.append("共通概念 " + "、".join(n["shared_concepts"]))
        if n["relations"]:
            parts.append("登録関係 " + "、".join(n["relations"]))
        L.append(f"- 「{o.title}」[{o.id}]({tag} / {STATUSES[o.status]}): " + " / ".join(parts))
    return "\n".join(L)


def md_path(lib, a, b):
    path = find_path(lib, a, b)
    L = [f"## 知識経路: 「{lib.books[a].title}」→「{lib.books[b].title}」", ""]
    if path is None:
        return "\n".join(L + ["登録データ上でつながる経路はありません。"])
    for i, (x, label, y) in enumerate(path, 1):
        L.append(f"{i}. {describe_node(lib, x)} —[{label}]— {describe_node(lib, y)}")
    return "\n".join(L)


# ---------------------------------------------------------------- 計画・購入・テーマ

def md_plan(lib, plan):
    L = [f"## 読書計画({STRATEGY_LABELS[plan['strategy']]}、1日 {plan['pages_per_day']} 頁)", "",
         "| 順 | 書名 | 開始 | 終了 | 日数 | 日数の根拠 | 所有 | 主な理由 |", "|---:|---|---|---|---:|---|---|---|"]
    for r in plan["rows"]:
        b = lib.books[r["book"]]
        reason = r["reasons"][0] if r["reasons"] else "(推薦理由なし: 前提書として追加等)"
        L.append(f"| {r['order']} | {_esc(b.title)}[{b.id}] | {r['start']} | {r['end']} | {r['days']} | "
                 f"{_esc(r['basis'])} | {'○' if r['owned'] else '要入手'} | {_esc(reason)} |")
    if plan["notes"]:
        L += ["", "補足:"] + [f"- {n}" for n in plan["notes"]]
    pn = [(lib.books[r["book"]].title, c) for r in plan["rows"] for c in r["plan_notes"]]
    if pn:
        L += ["", "前提知識の補完状況:"] + [f"- 「{t}」: {c}" for t, c in pn]
    cautions = [(lib.books[r["book"]].title, c) for r in plan["rows"] for c in r["cautions"]
                if not c.startswith("データ不足")]
    if cautions:
        L += ["", "注意点:"] + [f"- 「{t}」: {c}" for t, c in cautions]
    return "\n".join(L)


def md_purchase(lib, recs):
    L = ["## 購入候補(未所有の未読書籍)", "",
         "価格・在庫・販売状況は管理していません(取得根拠のない情報を表示しないため)。購入前に販売元で確認してください。", "",
         "| 順 | 書名 | 著者 | 出版社 | ISBN | 分類 | 難易度 | 読みたい | スコア | 主な理由 | 書誌出典 |",
         "|---:|---|---|---|---|---|---:|---|---:|---|---|"]
    for i, r in enumerate(recs, 1):
        b = r.book
        L.append(f"| {i} | {_esc(b.title)}[{b.id}] | {_esc('・'.join(b.authors))} | {_esc(b.publisher)} | {b.isbn or ''} | "
                 f"{_esc(b.category)} | {b.difficulty or ''} | {'○' if b.want else ''} | {r.score:.2f} | "
                 f"{_esc(r.reasons[0] if r.reasons else '')} | {_bib_line(b)} |")
    return "\n".join(L)


def md_themes(lib):
    L = ["## 読書テーマ別 書籍リスト", ""]
    tl = theme_lists(lib)
    if not tl:
        return "\n".join(L + ["テーマが未登録です。"])
    for t in tl:
        L.append(f"### {t['theme']}(既読 {t['read']}/{t['total']})")
        if t["purpose"]:
            L.append(f"目的: {t['purpose']}")
        L.append("")
        for bid, note in t["books"]:
            b = lib.books[bid]
            L.append(f"- [{'x' if b.is_read else ' '}] {b.title}[{b.id}] — {b.category or '未分類'} / 難易度 {b.difficulty or '未登録'} / {_flags(b)}"
                     + (f" — {note}" if note else ""))
        L.append("")
    return "\n".join(L)


def md_report(lib, strategy="balanced", pages_per_day=20, start=None):
    recs = recommend(lib, strategy=strategy, limit=10)
    plan = reading_plan(lib, strategy=strategy, pages_per_day=pages_per_day, start=start)
    parts = [
        f"# Book Discovery Engine レポート({dt.date.today().isoformat()} 作成)", "",
        "推薦理由・知識状態はすべて登録データから計算しています。外部から取得できなかった書誌情報は「未登録」と表示します。",
        "", md_recommendations(lib, recs, strategy), md_gaps(lib), "", md_plan(lib, plan), "",
        md_purchase(lib, purchase_candidates(lib, strategy)), "", md_themes(lib), md_principles(lib), "",
        md_overlaps(lib), "", md_knowledge(lib), "", "## 登録書籍一覧", "", md_book_list(lib), "",
    ]
    if any(b.bib_source == "ndlsearch" for b in lib.books.values()):
        parts += ["---", ATTRIBUTION]
    return "\n".join(parts)


# ---------------------------------------------------------------- CSV / JSON

def csv_plan(lib, plan):
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["順", "書籍ID", "書名", "著者", "開始", "終了", "日数", "日数の根拠", "所有", "スコア", "推薦理由", "注意点"])
    for r in plan["rows"]:
        b = lib.books[r["book"]]
        w.writerow([r["order"], b.id, b.title, "・".join(b.authors), r["start"], r["end"], r["days"], r["basis"],
                    "所有" if r["owned"] else "要入手", r["score"], " / ".join(r["reasons"]), " / ".join(r["cautions"])])
    return buf.getvalue()


def csv_purchase(lib, recs):
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["順", "書籍ID", "書名", "著者", "出版社", "出版年", "ISBN", "分類", "難易度", "読みたい", "スコア", "推薦理由", "注意点", "書誌出典"])
    for i, r in enumerate(recs, 1):
        b = r.book
        w.writerow([i, b.id, b.title, "・".join(b.authors), b.publisher or "", b.published or "", b.isbn or "",
                    b.category or "", b.difficulty or "", "○" if b.want else "", r.score,
                    " / ".join(r.reasons), " / ".join(r.cautions), _bib_line(b)])
    return buf.getvalue()


def csv_themes(lib):
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["テーマ", "目的", "書籍ID", "書名", "著者", "分類", "難易度", "状態", "所有", "メモ"])
    for t in theme_lists(lib):
        for bid, note in t["books"]:
            b = lib.books[bid]
            w.writerow([t["theme"], t["purpose"] or "", b.id, b.title, "・".join(b.authors), b.category or "",
                        b.difficulty or "", STATUSES[b.status], "○" if b.owned else "", note or ""])
    return buf.getvalue()


def export_json(lib):
    data = {
        "format": "book-discovery-engine/v1",
        "books": [], "relations": [], "topics": [{"name": t, "kind": k} for t, k in sorted(lib.topics.items())],
        "user_knowledge": [{"topic": t, "level": lv} for t, lv in sorted(lib.user_knowledge.items())],
        "interests": [{"type": ty, "name": n, "weight": w} for (ty, n), w in sorted(lib.interests.items())],
        "themes": [{"name": n, "purpose": t["purpose"], "books": [{"book": i, "note": no} for i, no in t["books"]]}
                   for n, t in lib.themes.items()],
    }
    for b in lib.books.values():
        data["books"].append({
            "id": b.id, "title": b.title, "authors": b.authors, "publisher": b.publisher, "published": b.published,
            "isbn": b.isbn, "pages": b.pages, "category": b.category, "difficulty": b.difficulty,
            "owned": b.owned, "status": b.status, "want": b.want, "purpose": b.purpose, "notes": b.notes,
            "read_on": b.read_on, "fields": b.fields, "covers": b.covers, "prerequisites": b.prerequisites,
            "gained": b.gained, "gained_notes": b.gained_notes,
            "bib_source": b.bib_source, "bib_source_url": b.bib_source_url, "bib_retrieved_at": b.bib_retrieved_at,
        })
    for f, t, typ, n in lib.relations:
        data["relations"].append({"from": f, "to": t, "type": typ, "note": n})
    return json.dumps(data, ensure_ascii=False, indent=2)
