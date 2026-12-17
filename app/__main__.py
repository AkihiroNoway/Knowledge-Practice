"""起動: python -m app [--port 8765] [--host 127.0.0.1] [--data-dir PATH] [--open] [--load-samples]"""
from __future__ import annotations

import argparse
import sys
import threading
import webbrowser
from pathlib import Path

from . import config as cfgmod
from .core import App
from .server import make_server


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app", description=cfgmod.APP_NAME)
    parser.add_argument("--host", help="待受アドレス(既定: 127.0.0.1)")
    parser.add_argument("--port", type=int, help="ポート番号(既定: 8765)")
    parser.add_argument("--data-dir", help="データ保存先ディレクトリ(既定: ./data)")
    parser.add_argument("--open", action="store_true", help="起動後にブラウザで開く")
    parser.add_argument("--load-samples", action="store_true", help="サンプルデータを読み込んでから起動する")
    parser.add_argument("--backup-now", action="store_true", help="手動バックアップを作成して終了する")
    args = parser.parse_args(argv)

    overrides = {}
    if args.host:
        overrides["host"] = args.host
    if args.port is not None:
        overrides["port"] = args.port
    if args.data_dir:
        overrides["data_dir"] = Path(args.data_dir).expanduser()
    config = cfgmod.Config.from_env(**overrides)
    if config.host not in ("127.0.0.1", "localhost", "::1"):
        print("警告: ローカル以外のアドレスで待ち受けます。認証機能はないため、信頼できるネットワークでのみ使用してください。",
              file=sys.stderr)

    app = App(config)
    for msg in app.startup_messages:
        print(msg)
    if args.backup_now:
        print("バックアップを作成しました:", app.create_backup()["name"])
        return 0
    if args.load_samples:
        result = app.load_samples()
        print("サンプルデータを読み込みました。事前バックアップ:", result["backup"])

    try:
        server = make_server(app)
    except OSError as exc:
        print(f"ポート {config.port} で起動できません: {exc}\n--port で別のポートを指定してください。", file=sys.stderr)
        return 1
    url = f"http://{'127.0.0.1' if config.host in ('0.0.0.0', '::') else config.host}:{server.server_address[1]}/"
    print(f"{cfgmod.APP_NAME} v{cfgmod.APP_VERSION}")
    print(f"データ: {config.db_path}")
    print(f"AI処理: {app.ai.status()['provider']}")
    print(f"ブラウザで開いてください: {url}  (終了: Ctrl+C)")
    if args.open:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n終了します。")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
