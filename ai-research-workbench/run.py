#!/usr/bin/env python3
"""AI Research Workbench の起動スクリプト。

使い方:
    python run.py                 # http://127.0.0.1:8765 で起動
    python run.py --open          # 起動後にブラウザを開く
    python run.py --port 9000     # ポート変更
    python run.py --no-samples    # 初回起動時にサンプルを読み込まない
"""
import argparse
import logging
import os
import sys
import threading
import webbrowser

if sys.version_info < (3, 9):
    sys.exit("Python 3.9 以上が必要です(現在: %s)" % sys.version.split()[0])

BASE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, BASE)

from workbench import __version__  # noqa: E402
from workbench.server import App, make_server  # noqa: E402


def main(argv=None):
    ap = argparse.ArgumentParser(description="AI Research Workbench")
    ap.add_argument("--host", default=os.environ.get("WORKBENCH_HOST", "127.0.0.1"),
                    help="待ち受けアドレス(既定 127.0.0.1。LAN公開は非推奨)")
    ap.add_argument("--port", type=int, default=int(os.environ.get("WORKBENCH_PORT", "8765")))
    ap.add_argument("--data-dir", default=os.environ.get("WORKBENCH_DATA_DIR", os.path.join(BASE, "data")))
    ap.add_argument("--env-file", default=os.path.join(BASE, ".env"), help="APIキー等を記載する .env ファイル")
    ap.add_argument("--no-samples", action="store_true", help="初回起動時にサンプルデータを読み込まない")
    ap.add_argument("--allow-host", action="append", default=[],
                    help="Host ヘッダーとして許可する追加のホスト名(タブレットからLAN接続する場合など)")
    ap.add_argument("--open", action="store_true", help="起動後にブラウザを開く")
    ap.add_argument("--verbose", action="store_true")
    args = ap.parse_args(argv)

    logging.basicConfig(level=logging.DEBUG if args.verbose else logging.INFO,
                        format="%(asctime)s %(levelname)s %(message)s")
    app = App(args.data_dir, os.path.join(BASE, "static"),
              samples_path=os.path.join(BASE, "samples", "sample_data.json"),
              load_samples=not args.no_samples, env_file=args.env_file)
    app.extra_hosts.update(args.allow_host)
    try:
        server = make_server(app, args.host, args.port)
    except OSError as e:
        sys.exit(f"ポート {args.port} で起動できません: {e}\n--port で別のポートを指定してください")
    url = f"http://{'127.0.0.1' if args.host in ('0.0.0.0', '::') else args.host}:{args.port}/"
    print(f"AI Research Workbench {__version__}")
    print(f"  URL       : {url}")
    print(f"  データ保存: {app.data_dir}")
    print("  終了するには Ctrl+C を押してください")
    if args.open:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n終了しています…")
    finally:
        server.server_close()
        app.close()


if __name__ == "__main__":
    main()
