"""コマンドラインインターフェース。

    python -m pdrl serve                 画面を起動 (既定 http://127.0.0.1:8765)
    python -m pdrl add-folder <path>     フォルダを登録してスキャン
    python -m pdrl scan                  登録済みフォルダを再スキャン
    python -m pdrl search <語>           全文検索
    python -m pdrl ocr <資料ID>           OCRを実行 (派生PDFを作成)
    python -m pdrl export-context ...    AI調査用Markdownを出力
    python -m pdrl backup / restore <zip> / backups
    python -m pdrl load-samples / remove-samples
    python -m pdrl check                 動作環境とDBの検査
"""

from __future__ import annotations

import argparse
import logging
import sys
import webbrowser
from pathlib import Path

from . import APP_NAME, __version__
from . import backup as backupmod
from . import db as dbmod
from . import export as exportmod
from . import ocr as ocrmod
from .config import DEFAULT_HOST, DEFAULT_PORT, default_data_dir
from .library import Library, ValidationError

SAMPLES_DIR = Path(__file__).resolve().parent.parent / "samples" / "pdf"


def _setup_logging(lib: Library | None, verbose: bool) -> None:
    handlers: list[logging.Handler] = [logging.StreamHandler(sys.stderr)]
    if lib is not None:
        handlers.append(logging.FileHandler(lib.paths.logs / "pdrl.log", encoding="utf-8"))
    logging.basicConfig(level=logging.DEBUG if verbose else logging.INFO,
                        format="%(asctime)s %(levelname)s %(name)s: %(message)s", handlers=handlers, force=True)
    logging.getLogger("pypdf").setLevel(logging.ERROR)


def _progress(i: int, n: int, label: str) -> None:
    print(f"\r  [{i}/{n}] {label[:60]:<60}", end="", file=sys.stderr, flush=True)
    if i == n:
        print(file=sys.stderr)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="pdrl", description=f"{APP_NAME} {__version__}")
    ap.add_argument("--data-dir", default=None, help="データフォルダ (既定: ./data または環境変数 PDRL_DATA_DIR)")
    ap.add_argument("-v", "--verbose", action="store_true")
    sub = ap.add_subparsers(dest="cmd")

    s = sub.add_parser("serve", help="画面を起動")
    s.add_argument("--host", default=DEFAULT_HOST)
    s.add_argument("--port", type=int, default=DEFAULT_PORT)
    s.add_argument("--no-browser", action="store_true")

    s = sub.add_parser("add-folder", help="フォルダを登録してスキャン")
    s.add_argument("path")
    s.add_argument("--no-recursive", action="store_true")

    sub.add_parser("scan", help="登録済みフォルダを再スキャン")

    s = sub.add_parser("search", help="全文検索")
    s.add_argument("query", nargs="+")
    s.add_argument("--limit", type=int, default=20)

    s = sub.add_parser("ocr", help="OCRを実行")
    s.add_argument("doc_id", type=int)
    s.add_argument("--lang", default=None)

    s = sub.add_parser("export-context", help="AI調査用Markdownを出力")
    s.add_argument("--docs", default="", help="資料IDのカンマ区切り")
    s.add_argument("--query", default="")
    s.add_argument("--title", default="")
    s.add_argument("--out", default=None, help="出力先ファイル (既定: data/exports/)")

    s = sub.add_parser("backup", help="バックアップを作成")
    s.add_argument("--note", default="")
    s.add_argument("--include-ocr", action="store_true")
    sub.add_parser("backups", help="バックアップ一覧")
    s = sub.add_parser("restore", help="バックアップから復元 (復元前に自動バックアップ)")
    s.add_argument("zip")
    s.add_argument("--yes", action="store_true", help="確認を省略")

    sub.add_parser("load-samples", help="サンプルデータを読み込む")
    sub.add_parser("remove-samples", help="サンプルデータの登録を解除")
    sub.add_parser("check", help="環境とDBの検査")

    a = ap.parse_args(argv)
    if not a.cmd:
        ap.print_help()
        return 0
    data_dir = Path(a.data_dir).expanduser() if a.data_dir else default_data_dir()
    try:
        lib = Library(data_dir)
    except RuntimeError as e:
        print(f"エラー: {e}", file=sys.stderr)
        return 2
    _setup_logging(lib, a.verbose)

    try:
        if a.cmd == "serve":
            from .server import make_server
            if a.host not in ("127.0.0.1", "localhost", "::1"):
                print("エラー: 著作物の外部公開を防ぐため、待受はこのPC内 (127.0.0.1 / localhost / ::1) に限定しています。",
                      file=sys.stderr)
                return 2
            try:
                httpd, app = make_server(lib, a.host, a.port)
            except OSError as e:
                print(f"エラー: {a.host}:{a.port} で待ち受けできません ({e})。"
                      "既に起動していないか確認するか、--port で別の番号を指定してください。", file=sys.stderr)
                return 2
            host_disp = "[::1]" if a.host == "::1" else a.host
            url = f"http://{host_disp}:{httpd.server_address[1]}/"
            print(f"{APP_NAME} {__version__}")
            print(f"  データフォルダ: {lib.paths.data_dir}")
            print(f"  URL: {url}")
            print("  終了するには Ctrl+C を押してください。")
            if not a.no_browser:
                try:
                    webbrowser.open(url)
                except Exception:
                    pass
            try:
                httpd.serve_forever()
            except KeyboardInterrupt:
                print("\n終了します。")
            finally:
                httpd.server_close()
            return 0

        if a.cmd == "add-folder":
            f = lib.add_folder(a.path, recursive=not a.no_recursive)
            r = lib.scan_folder(f["id"], _progress)
            print(r.summary())
            for e in r.errors:
                print("  エラー:", e)
            return 0

        if a.cmd == "scan":
            for r in lib.scan_all(_progress):
                print(r.folder, ":", r.summary())
            return 0

        if a.cmd == "search":
            res = lib.search(" ".join(a.query), group=False, limit=a.limit)
            print(f"{res['total_docs']} 資料 / {res['total_pages']} ページ")
            for it in res["items"]:
                snip = "".join(f"[{s}]" if h else s for s, h in it["snippet"])
                print(f"- D{it['doc_id']} p.{it['page_no']} 『{it['title']}』 ({it['hits']}件)\n    {snip}")
            return 0

        if a.cmd == "ocr":
            d = lib.get_document(a.doc_id, detail=False)
            lang = a.lang or lib.get_setting("ocr_language", "jpn+eng")
            out, texts, msg = ocrmod.run_ocr(lib.resolve_file(a.doc_id), lib.paths.ocr_dir,
                                            f"doc{a.doc_id}-{d['sha256'][:12]}.pdf", lang, _progress)
            lib.apply_ocr_result(a.doc_id, out, texts, msg)
            nd = lib.get_document(a.doc_id, detail=False)
            print(f"{msg}: {nd['text_pages']}/{nd['page_count']} ページ")
            return 0

        if a.cmd == "export-context":
            ids = [int(x) for x in a.docs.split(",") if x.strip().isdigit()]
            res = exportmod.build_context(lib, doc_ids=ids, query=a.query, title=a.title)
            if a.out:
                Path(a.out).write_text(res["markdown"], encoding="utf-8")
                print(f"出力: {a.out} ({res['chars']} 文字)")
            else:
                print(f"出力: {lib.paths.exports / res['filename']} ({res['chars']} 文字)")
            return 0

        if a.cmd == "backup":
            b = backupmod.create_backup(lib, a.note, a.include_ocr)
            print(f"作成: {lib.paths.backups / b['name']} ({b['size']:,} bytes)")
            return 0

        if a.cmd == "backups":
            for b in backupmod.list_backups(lib):
                print(f"{b['name']}  {b.get('created_at', '')}  資料 {b.get('counts', {}).get('documents', '?')} 件  {b.get('note', '')}")
            return 0

        if a.cmd == "restore":
            p = Path(a.zip)
            if not p.exists():
                p = lib.paths.backups / a.zip
            m = backupmod.verify_backup(p)
            print(f"検査OK: {p.name} 作成 {m.get('created_at')} 資料 {m.get('verified_documents')} 件")
            if not a.yes:
                ans = input("現在のデータを置き換えます (事前に自動バックアップします)。続行しますか? [y/N]: ")
                if ans.strip().lower() not in ("y", "yes"):
                    print("中止しました。")
                    return 1
            r = backupmod.restore_backup(lib, p)
            print(f"復元しました。復元前の状態: {r['pre_restore_backup']}")
            return 0

        if a.cmd == "load-samples":
            existing = [f for f in lib.list_folders() if f["path"] == str(SAMPLES_DIR.resolve())]
            f = existing[0] if existing else lib.add_folder(str(SAMPLES_DIR), True, is_sample=True)
            print(lib.scan_folder(f["id"], _progress).summary())
            return 0

        if a.cmd == "remove-samples":
            print(f"サンプル {lib.remove_samples()} 件の登録を解除しました (ファイルは削除していません)。")
            return 0

        if a.cmd == "check":
            caps = ocrmod.capabilities()
            print(f"{APP_NAME} {__version__}")
            print(f"  Python: {sys.version.split()[0]}")
            print(f"  データフォルダ: {lib.paths.data_dir}")
            print(f"  FTS5 trigram: {'OK' if dbmod.fts5_available() else 'NG'}")
            with lib.lock:
                print(f"  DB整合性: {dbmod.check_integrity(lib.conn)}")
            print(f"  統計: {lib.stats()}")
            print(f"  OCR: {'利用可 (' + caps['mode'] + ')' if caps['available'] else '利用不可'}"
                  f"  日本語: {'あり' if caps['japanese'] else 'なし'}")
            return 0
    except (ValidationError, LookupError, ValueError, RuntimeError) as e:
        print(f"エラー: {e}", file=sys.stderr)
        return 1
    finally:
        if a.cmd != "serve":
            lib.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
