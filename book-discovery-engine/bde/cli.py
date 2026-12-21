"""コマンドラインインタフェース。  python -m bde <command> ..."""

import argparse
import datetime as dt
import json
import os
import sys

from . import db, ndl, outputs, repo
from .constants import CATEGORIES, RELATION_TYPES
from .importer import import_csv, import_json
from .plan import purchase_candidates, reading_plan
from .recommend import STRATEGIES, recommend


def _write(text, out):
    if out:
        d = os.path.dirname(os.path.abspath(out))
        os.makedirs(d, exist_ok=True)
        # CSV は Excel で文字化けしないよう BOM 付き UTF-8 で出力する
        enc = "utf-8-sig" if out.lower().endswith(".csv") else "utf-8"
        with open(out, "w", encoding=enc, newline="") as f:
            f.write(text if text.endswith("\n") else text + "\n")
        print(f"出力しました: {out}")
    else:
        print(text)


def _book_attrs(a):
    return dict(
        isbn=a.isbn, published=a.published, pages=a.pages, category=a.category,
        difficulty=a.difficulty, status=a.status, purpose=a.purpose, notes=a.notes,
        owned=a.owned, want=a.want,
    )


def build_parser():
    p = argparse.ArgumentParser(prog="bde", description="Book Discovery Engine: 知識体系と読書履歴から次に読む本を探索する")
    p.add_argument("--db", default=None, help=f"データベースファイル(既定: 環境変数 BDE_DB または {db.DEFAULT_DB})")
    sub = p.add_subparsers(dest="cmd", required=True)

    sub.add_parser("init", help="データベースを初期化する")
    sub.add_parser("sample", help="架空のサンプルデータを投入する")

    def book_opts(sp, required_title=True):
        if required_title:
            sp.add_argument("title")
        sp.add_argument("-a", "--author", action="append", default=[], help="著者(複数可)")
        sp.add_argument("--publisher")
        sp.add_argument("--published", help="出版年")
        sp.add_argument("--isbn")
        sp.add_argument("--pages", type=int)
        sp.add_argument("-c", "--category", help="分類: " + " / ".join(CATEGORIES))
        sp.add_argument("-d", "--difficulty", type=int, choices=range(1, 6), help="難易度 1〜5")
        sp.add_argument("-f", "--field", action="append", default=[], help="分野(複数可)")
        sp.add_argument("--status", help="unread/未読, reading/読書中, read/既読")
        sp.add_argument("--owned", action=argparse.BooleanOptionalAction, default=None, help="所有している")
        sp.add_argument("--want", action=argparse.BooleanOptionalAction, default=None, help="読みたい")
        sp.add_argument("--purpose", help="読書目的")
        sp.add_argument("--notes")
        sp.add_argument("--covers", action="append", default=[], help="扱う内容 'トピック:レベル(1-3)'")
        sp.add_argument("--prereq", action="append", default=[], help="前提知識 'トピック:レベル'")
        sp.add_argument("--principle", action="append", default=[], help="扱う共通原理 '原理:レベル'")

    sp = sub.add_parser("add", help="書籍を登録する")
    book_opts(sp)

    sp = sub.add_parser("update", help="書籍を更新する")
    sp.add_argument("id", type=int)
    sp.add_argument("--title")
    book_opts(sp, required_title=False)

    sp = sub.add_parser("delete", help="書籍を削除する")
    sp.add_argument("id", type=int)

    sp = sub.add_parser("read", help="既読にして得られた知識を記録する")
    sp.add_argument("id", type=int)
    sp.add_argument("--on", help="読了日 YYYY-MM-DD(既定: 今日)")
    sp.add_argument("-g", "--gained", action="append", default=[], help="得られた知識 'トピック:レベル'")
    sp.add_argument("--note", help="得られた知識の内容メモ")

    sp = sub.add_parser("list", help="書籍一覧")
    sp.add_argument("--status")
    sp.add_argument("--owned", action=argparse.BooleanOptionalAction, default=None)
    sp.add_argument("--want", action="store_true")
    sp.add_argument("--field")
    sp.add_argument("--category")
    sp.add_argument("--author")
    sp.add_argument("--publisher")

    sp = sub.add_parser("show", help="書籍の詳細")
    sp.add_argument("id", type=int)

    sp = sub.add_parser("relate", help="書籍間の関係を登録する")
    sp.add_argument("from_id", type=int)
    sp.add_argument("to_id", type=int)
    sp.add_argument("type", choices=list(RELATION_TYPES))
    sp.add_argument("--note")

    sp = sub.add_parser("know", help="読書以外で得た知識を自己申告する")
    sp.add_argument("topic")
    sp.add_argument("level", type=int, choices=range(0, 4))
    sp.add_argument("--principle", action="store_true", help="共通原理として登録")
    sp.add_argument("--note")

    sp = sub.add_parser("interest", help="関心領域を登録する")
    g = sp.add_mutually_exclusive_group(required=True)
    g.add_argument("--field")
    g.add_argument("--topic")
    sp.add_argument("--weight", type=int, default=3, choices=range(1, 6))

    sp = sub.add_parser("theme", help="読書テーマを登録し、書籍を追加する")
    sp.add_argument("name")
    sp.add_argument("--purpose")
    sp.add_argument("--book", type=int, action="append", default=[])
    sp.add_argument("--note")

    sp = sub.add_parser("recommend", help="次に読む候補を提示する")
    sp.add_argument("-s", "--strategy", choices=list(STRATEGIES), default="balanced")
    sp.add_argument("-n", "--limit", type=int, default=5)
    sp.add_argument("--scope", choices=["all", "owned", "buy", "want"], default="all")
    sp.add_argument("--json", action="store_true")
    sp.add_argument("-o", "--out")

    sub.add_parser("knowledge", help="現在の知識体系(推定)と根拠")
    sub.add_parser("gaps", help="知識不足と、それを補う登録書籍")
    sp = sub.add_parser("overlaps", help="内容重複の検出")
    sp.add_argument("--threshold", type=float, default=0.5)

    sp = sub.add_parser("explore", help="分野横断探索")
    esub = sp.add_subparsers(dest="mode", required=True)
    ep = esub.add_parser("principles", help="2分野以上にまたがる共通原理")
    ep.add_argument("--concepts", action="store_true", help="概念も含める")
    ep = esub.add_parser("book", help="指定書籍から分野を越えた関連書籍")
    ep.add_argument("id", type=int)
    ep = esub.add_parser("path", help="2冊を結ぶ知識経路")
    ep.add_argument("from_id", type=int)
    ep.add_argument("to_id", type=int)

    sp = sub.add_parser("plan", help="読書計画を出力する")
    sp.add_argument("-n", "--count", type=int, default=6)
    sp.add_argument("-s", "--strategy", choices=list(STRATEGIES), default="balanced")
    sp.add_argument("--scope", choices=["all", "owned", "buy", "want"], default="all")
    sp.add_argument("--pages-per-day", type=int, default=20)
    sp.add_argument("--start", help="開始日 YYYY-MM-DD(既定: 今日)")
    sp.add_argument("--book", type=int, action="append", help="計画に入れる書籍ID(指定時は推薦より優先)")
    sp.add_argument("--theme", help="テーマの書籍で計画を作る")
    sp.add_argument("--csv", action="store_true")
    sp.add_argument("-o", "--out")

    sp = sub.add_parser("purchase", help="購入候補を出力する")
    sp.add_argument("-s", "--strategy", choices=list(STRATEGIES), default="balanced")
    sp.add_argument("-n", "--limit", type=int, default=15)
    sp.add_argument("--csv", action="store_true")
    sp.add_argument("-o", "--out")

    sp = sub.add_parser("themes", help="テーマ別書籍リストを出力する")
    sp.add_argument("--csv", action="store_true")
    sp.add_argument("-o", "--out")

    sp = sub.add_parser("report", help="全出力(Markdown/CSV)をまとめて書き出す")
    sp.add_argument("--dir", default="output")
    sp.add_argument("-s", "--strategy", choices=list(STRATEGIES), default="balanced")
    sp.add_argument("--pages-per-day", type=int, default=20)
    sp.add_argument("--start")

    sp = sub.add_parser("lookup", help="国立国会図書館サーチで書誌情報を検索する")
    sp.add_argument("--isbn")
    sp.add_argument("--title")
    sp.add_argument("--creator")
    sp.add_argument("--publisher")
    sp.add_argument("-n", "--cnt", type=int, default=5)
    sp.add_argument("--from-file", help="保存済みのAPIレスポンス(XML)を読む(オフライン検証用)")
    sp.add_argument("--add", type=int, metavar="N", help="N番目の結果を新規書籍として登録")
    sp.add_argument("--apply", type=int, nargs=2, metavar=("N", "BOOK_ID"), help="N番目の結果で既存書籍の空欄を補完")
    sp.add_argument("--overwrite", action="store_true", help="--apply で手入力済みの値も上書きする")

    sp = sub.add_parser("export", help="全データをJSONで書き出す(バックアップ)")
    sp.add_argument("-o", "--out")
    sp = sub.add_parser("import", help="JSON(export形式)またはCSVを取り込む")
    sp.add_argument("path")
    return p


def main(argv=None):
    args = build_parser().parse_args(argv)
    conn = db.connect(args.db)
    try:
        return _dispatch(args, conn)
    except ValueError as e:
        print(f"エラー: {e}", file=sys.stderr)
        return 2
    finally:
        conn.close()


def _dispatch(a, conn):
    lib = lambda: repo.load_library(conn)  # noqa: E731
    c = a.cmd
    if c == "init":
        print("データベースを初期化しました。")
    elif c == "sample":
        if conn.execute("SELECT COUNT(*) FROM books").fetchone()[0]:
            raise ValueError("既に書籍が登録されています。空のデータベースに投入してください(--db で別ファイルを指定)。")
        from .sample import load_sample
        ids = load_sample(conn)
        print(f"架空のサンプル書籍 {len(ids)} 冊を登録しました。")
    elif c == "add":
        bid = repo.add_book(conn, a.title, authors=a.author, publisher=a.publisher, fields=a.field,
                            covers=a.covers, prerequisites=a.prereq, principles=a.principle, **_book_attrs(a))
        print(f"登録しました: ID {bid}")
    elif c == "update":
        attrs = _book_attrs(a)
        if a.title:
            attrs["title"] = a.title
        repo.update_book(conn, a.id, publisher=a.publisher, authors=a.author or None, add_fields_=a.field, **attrs)
        for s in a.covers:
            repo.add_book_topic(conn, a.id, s, "covers")
        for s in a.prereq:
            repo.add_book_topic(conn, a.id, s, "prerequisite")
        for s in a.principle:
            repo.add_book_topic(conn, a.id, s, "covers", kind="principle")
        conn.commit()
        print(f"更新しました: ID {a.id}")
    elif c == "delete":
        repo.delete_book(conn, a.id)
        print(f"削除しました: ID {a.id}")
    elif c == "read":
        repo.mark_read(conn, a.id, read_on=a.on or dt.date.today().isoformat(), gained=a.gained, note=a.note)
        print(f"既読にしました: ID {a.id}")
    elif c == "list":
        L = lib()
        books = list(L.books.values())
        from .constants import normalize_category, normalize_status
        if a.status:
            s = normalize_status(a.status)
            books = [b for b in books if b.status == s]
        if a.owned is not None:
            books = [b for b in books if b.owned == a.owned]
        if a.want:
            books = [b for b in books if b.want]
        if a.field:
            books = [b for b in books if a.field in b.fields]
        if a.category:
            cat = normalize_category(a.category)
            books = [b for b in books if b.category == cat]
        if a.author:
            books = [b for b in books if any(a.author in x for x in b.authors)]
        if a.publisher:
            books = [b for b in books if b.publisher and a.publisher in b.publisher]
        print(outputs.md_book_list(L, books))
    elif c == "show":
        L = lib()
        if a.id not in L.books:
            raise ValueError(f"書籍ID {a.id} は存在しません")
        print(outputs.md_book_detail(L, a.id))
    elif c == "relate":
        repo.add_relation(conn, a.from_id, a.to_id, a.type, a.note)
        print(f"関係を登録しました: {a.from_id} → {a.to_id}({RELATION_TYPES[a.type]})")
    elif c == "know":
        repo.set_user_knowledge(conn, a.topic, a.level, a.note, kind="principle" if a.principle else None)
        print(f"知識を登録しました: {a.topic} レベル{a.level}")
    elif c == "interest":
        if a.field:
            repo.set_interest(conn, "field", a.field, a.weight)
        else:
            repo.set_interest(conn, "topic", a.topic, a.weight)
        print("関心領域を登録しました。")
    elif c == "theme":
        repo.add_theme(conn, a.name, a.purpose)
        for bid in a.book:
            repo.add_theme_book(conn, a.name, bid, a.note)
        print(f"テーマ「{a.name}」を登録しました。")
    elif c == "recommend":
        L = lib()
        recs = recommend(L, strategy=a.strategy, limit=a.limit, scope=a.scope)
        if a.json:
            text = json.dumps([{
                "id": r.book.id, "title": r.book.title, "score": r.score, "coverage": round(r.coverage, 2),
                "axes": r.axes, "reasons": r.reasons, "cautions": r.cautions,
            } for r in recs], ensure_ascii=False, indent=2)
        else:
            text = outputs.md_recommendations(L, recs, a.strategy)
        _write(text, a.out)
    elif c == "knowledge":
        print(outputs.md_knowledge(lib()))
    elif c == "gaps":
        print(outputs.md_gaps(lib()))
    elif c == "overlaps":
        print(outputs.md_overlaps(lib(), a.threshold))
    elif c == "explore":
        L = lib()
        if a.mode == "principles":
            print(outputs.md_principles(L, include_concepts=a.concepts))
        elif a.mode == "book":
            if a.id not in L.books:
                raise ValueError(f"書籍ID {a.id} は存在しません")
            print(outputs.md_neighbors(L, a.id))
        else:
            for i in (a.from_id, a.to_id):
                if i not in L.books:
                    raise ValueError(f"書籍ID {i} は存在しません")
            print(outputs.md_path(L, a.from_id, a.to_id))
    elif c == "plan":
        L = lib()
        start = dt.date.fromisoformat(a.start) if a.start else None
        p = reading_plan(L, count=a.count, strategy=a.strategy, scope=a.scope,
                         pages_per_day=a.pages_per_day, start=start, book_ids=a.book, theme=a.theme)
        _write(outputs.csv_plan(L, p) if a.csv else outputs.md_plan(L, p), a.out)
    elif c == "purchase":
        L = lib()
        recs = purchase_candidates(L, strategy=a.strategy, limit=a.limit)
        _write(outputs.csv_purchase(L, recs) if a.csv else outputs.md_purchase(L, recs), a.out)
    elif c == "themes":
        L = lib()
        _write(outputs.csv_themes(L) if a.csv else outputs.md_themes(L), a.out)
    elif c == "report":
        L = lib()
        start = dt.date.fromisoformat(a.start) if a.start else None
        p = reading_plan(L, strategy=a.strategy, pages_per_day=a.pages_per_day, start=start)
        recs = purchase_candidates(L, strategy=a.strategy)
        files = {
            "report.md": outputs.md_report(L, a.strategy, a.pages_per_day, start),
            "reading_plan.csv": outputs.csv_plan(L, p),
            "purchase_candidates.csv": outputs.csv_purchase(L, recs),
            "theme_lists.csv": outputs.csv_themes(L),
        }
        for name, text in files.items():
            _write(text, os.path.join(a.dir, name))
    elif c == "lookup":
        _lookup(a, conn)
    elif c == "export":
        _write(outputs.export_json(lib()), a.out)
    elif c == "import":
        if a.path.lower().endswith(".json"):
            with open(a.path, encoding="utf-8") as f:
                ids = import_json(conn, f.read())
        else:
            ids = import_csv(conn, a.path)
        print(f"{len(ids)} 冊を取り込みました。")
    return 0


def _lookup(a, conn):
    if a.from_file:
        with open(a.from_file, "rb") as f:
            recs = ndl.parse_opensearch(f.read())
        url = f"(ファイル) {a.from_file}"
    else:
        try:
            recs, url = ndl.search(isbn=a.isbn, title=a.title, creator=a.creator, publisher=a.publisher, cnt=a.cnt)
        except ndl.NDLError as e:
            raise ValueError(f"{e} 時間をおいて再実行してください。")
        except OSError as e:
            raise ValueError(f"国立国会図書館サーチに接続できませんでした({e})。書誌情報は手入力してください。")
    print(f"検索: {url}")
    if not recs:
        print("該当する書誌情報は見つかりませんでした。推測では補完しません。")
        return
    for i, r in enumerate(recs, 1):
        print(f"{i}. {r['title']} / 著者: {'・'.join(r['authors']) or '(記載なし)'} / 出版社: {r['publisher'] or '(記載なし)'}"
              f" / 出版: {r['published'] or '(記載なし)'} / ISBN: {r['isbn'] or '(記載なし)'}"
              f" / 頁: {r['pages'] or '(記載なし)'} / {r['ndc'] or 'NDC記載なし'}")
        if r["link"]:
            print(f"   {r['link']}")
    if a.add:
        bid = ndl.apply_record(conn, recs[a.add - 1])
        print(f"登録しました: ID {bid}(分類・難易度・分野・前提知識は update で追加してください)")
    if a.apply:
        n, bid = a.apply
        ndl.apply_record(conn, recs[n - 1], book_id=bid, overwrite=a.overwrite)
        print(f"書籍ID {bid} の空欄を補完しました。")
    print(ndl.ATTRIBUTION)
