"""コマンドライン入口。

  python -m aorc serve      サーバー起動(既定 http://127.0.0.1:8765)
  python -m aorc backup     バックアップ作成
  python -m aorc backups    バックアップ一覧
  python -m aorc restore NAME  バックアップから復元(現在の状態は自動バックアップ)
  python -m aorc export FILE   全データをJSONにエクスポート
  python -m aorc import FILE   JSONを新規データとして取り込み
"""

import argparse
import json
import os
import sys
import webbrowser

from . import backup, transfer
from . import constants as C
from .db import connect, default_data_dir, init_db

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SAMPLE_PATH = os.path.join(BASE, "sample_data", "sample.json")


def main(argv=None):
    if hasattr(sys.stdout, "reconfigure"):
        try:
            sys.stdout.reconfigure(encoding="utf-8")
            sys.stderr.reconfigure(encoding="utf-8")
        except Exception:
            pass
    p = argparse.ArgumentParser(prog="aorc", description=C.APP_NAME)
    p.add_argument("--data-dir", default=None, help="データ保存先(既定: ./data または環境変数 AORC_DATA_DIR)")
    sub = p.add_subparsers(dest="cmd")
    s = sub.add_parser("serve", help="サーバーを起動する")
    s.add_argument("--host", default=os.environ.get("AORC_HOST", "127.0.0.1"))
    s.add_argument("--port", type=int, default=int(os.environ.get("AORC_PORT", "8765")))
    s.add_argument("--open", action="store_true", help="起動後にブラウザを開く")
    s.add_argument("--quiet", action="store_true", help="アクセスログを出力しない")
    sub.add_parser("backup", help="バックアップを作成する")
    sub.add_parser("backups", help="バックアップ一覧を表示する")
    r = sub.add_parser("restore", help="バックアップから復元する")
    r.add_argument("name")
    e = sub.add_parser("export", help="JSONにエクスポートする")
    e.add_argument("file")
    e.add_argument("--redact", action="store_true", help="機密区分の本文・プロンプトを除外する")
    i = sub.add_parser("import", help="JSONを新規データとして取り込む")
    i.add_argument("file")
    i.add_argument("--as", dest="as_", choices=["keep", "real", "sample"], default="keep")
    args = p.parse_args(argv)

    data_dir = os.path.abspath(args.data_dir) if args.data_dir else default_data_dir()
    os.makedirs(data_dir, exist_ok=True)
    db_path = os.path.join(data_dir, "aorc.db")
    init_db(db_path)

    if args.cmd in (None, "serve"):
        from .server import make_server
        host = getattr(args, "host", "127.0.0.1")
        port = getattr(args, "port", 8765)
        if host not in ("127.0.0.1", "localhost", "::1"):
            print("警告: ローカル以外のアドレスで待ち受けます。認証機能はないため、信頼できるネットワークでのみ使用してください。",
                  file=sys.stderr)
        try:
            server, _ = make_server(data_dir, host, port, SAMPLE_PATH, quiet=getattr(args, "quiet", False))
        except OSError as e:
            print(f"エラー: {host}:{port} で待ち受けできません({e.strerror or e})。"
                  "既に起動しているか、別のアプリが使用中です。--port で別のポートを指定してください。", file=sys.stderr)
            return 1
        url = f"http://{'127.0.0.1' if host in ('0.0.0.0', '::') else host}:{server.server_address[1]}/"
        print(f"{C.APP_NAME} {C.APP_VERSION}")
        print(f"データ保存先: {data_dir}")
        print(f"URL: {url}  (終了は Ctrl+C)")
        if getattr(args, "open", False):
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            print("\n終了します")
        finally:
            server.server_close()
        return 0
    if args.cmd == "backup":
        info = backup.create_backup(db_path, data_dir, "manual")
        print(f"バックアップを作成しました: {info['name']} ({info['size']} bytes)")
    elif args.cmd == "backups":
        for b in backup.list_backups(data_dir):
            print(f"{b['name']}\t{b['size']}\t{b['modified']}")
    elif args.cmd == "restore":
        result = backup.restore_backup(db_path, data_dir, args.name)
        print(f"復元しました: {result['restored']}(復元前の状態: {result['safety_backup']})")
    elif args.cmd == "export":
        conn = connect(db_path)
        try:
            data = transfer.export_data(conn, redact_confidential=args.redact)
        finally:
            conn.close()
        if os.path.exists(args.file):
            print("エラー: 出力先ファイルが既に存在します(上書きしません)", file=sys.stderr)
            return 1
        with open(args.file, "wb") as f:
            f.write(transfer.to_json_bytes(data))
        print(f"エクスポートしました: {args.file}(成果物 {len(data['artifacts'])}件)")
    elif args.cmd == "import":
        with open(args.file, encoding="utf-8") as f:
            data = json.load(f)
        safety = backup.create_backup(db_path, data_dir, "before_import")
        conn = connect(db_path)
        try:
            force = {"keep": None, "real": False, "sample": True}[args.as_]
            counts = transfer.import_data(conn, data, force_sample=force)
        finally:
            conn.close()
        print(f"取り込みました: {counts}(取り込み前の状態: {safety['name']})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
