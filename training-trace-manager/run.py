"""起動スクリプト: python run.py [--port 8765] [--db data/ttm.sqlite3] [--no-browser] [--no-sample]"""
from __future__ import annotations

import argparse
import sys
import threading
import webbrowser
from pathlib import Path

if sys.version_info < (3, 10):
    sys.exit("Python 3.10 以上が必要です。現在: " + sys.version.split()[0])

from ttm import constants as C  # noqa: E402
from ttm.server import make_server  # noqa: E402
from ttm.service import App  # noqa: E402

BASE = Path(__file__).resolve().parent


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=C.APP_NAME)
    ap.add_argument("--host", default="127.0.0.1", help="待受アドレス(既定: 127.0.0.1 = このPCからのみ利用可)")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--db", default=str(BASE / "data" / "ttm.sqlite3"), help="データベースファイル")
    ap.add_argument("--no-browser", action="store_true", help="ブラウザを自動で開かない")
    ap.add_argument("--no-sample", action="store_true", help="初回起動時にサンプルデータを投入しない")
    args = ap.parse_args(argv)

    app = App(args.db)
    if not args.no_sample:
        created = app.ensure_samples()
        if created:
            print("サンプルデータを登録しました: " + ", ".join(p["code"] for p in created))
    srv = make_server(app, args.host, args.port)
    url = f"http://{'127.0.0.1' if args.host in ('0.0.0.0', '::') else args.host}:{args.port}/"
    print(f"{C.APP_NAME} v{C.APP_VERSION}")
    print(f"データベース: {Path(args.db).resolve()}")
    print(f"URL: {url}  (終了: Ctrl+C)")
    if args.host not in ("127.0.0.1", "localhost", "::1"):
        print("注意: このPC以外からも接続できる設定です。認証機能はないため、信頼できるネットワークでのみ使用してください。")
    if not args.no_browser:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\n終了します。")
    finally:
        srv.server_close()
        app.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
