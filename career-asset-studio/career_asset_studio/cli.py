"""コマンドライン操作。

  python -m career_asset_studio serve   [--data FILE] [--port 8765]
  python -m career_asset_studio validate [--data FILE]
  python -m career_asset_studio report KIND [--audience A] [--format md|html|docx] [--job ID] [-o FILE]
  python -m career_asset_studio export-all [--audience A] [--job ID] --out DIR
  python -m career_asset_studio init [--data FILE] [--sample]
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
from pathlib import Path

from .document import FORMATS, render
from .reports import REPORTS, generate
from .schema import AUDIENCES
from .store import Store
from .validate import SEVERITY_LABEL, validate

DEFAULT_DATA = Path(os.environ.get("CAS_DATA", Path.home() / "CareerAssetStudio" / "career.json"))
SAMPLE = Path(__file__).resolve().parent.parent / "examples" / "sample_career.json"


def _load(args) -> Store:
    path = Path(args.data)
    if not path.exists():
        print(f"データファイルがありません: {path}\n"
              f"  新規作成: python -m career_asset_studio init --data {path}", file=sys.stderr)
        raise SystemExit(2)
    return Store.load(path)


def cmd_init(args):
    path = Path(args.data)
    if path.exists():
        print(f"既に存在するため作成しません: {path}", file=sys.stderr)
        return 1
    path.parent.mkdir(parents=True, exist_ok=True)
    if args.sample:
        shutil.copy(SAMPLE, path)
    else:
        Store(path=path).save()
    print(f"作成しました: {path}")
    return 0


def cmd_serve(args):
    from .server import serve
    path = Path(args.data)
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        Store(path=path).save()
        print(f"データファイルを新規作成しました: {path}")
    serve(Store.load(path), args.port, not args.no_browser)
    return 0


def cmd_validate(args):
    store = _load(args)
    findings = validate(store)
    if args.json:
        print(json.dumps(findings, ensure_ascii=False, indent=2))
    else:
        for f in findings:
            item = store.get(f["item_id"]) if f["item_id"] else None
            label = ""
            if item:
                label = next((str(item.get(k)) for k in ("name", "statement", "title", "organization",
                                                         "summary") if item.get(k)), "")[:30]
            print(f"[{SEVERITY_LABEL[f['severity']]}] {f['item_id']} {label}: {f['message']}")
            if f["hint"]:
                print(f"    → {f['hint']}")
        n = {s: sum(1 for f in findings if f["severity"] == s) for s in SEVERITY_LABEL}
        print(f"\n要修正 {n['error']} 件 / 要確認 {n['warning']} 件 / 参考 {n['info']} 件")
    return 1 if any(f["severity"] == "error" for f in findings) else 0


def _write(doc, fmt, out: Path):
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(render(doc, fmt))


def cmd_report(args):
    store = _load(args)
    opts = {"job": args.job, "include_unverified": args.include_unverified}
    doc, warnings = generate(store, args.kind, args.audience, opts)
    for w in warnings:
        print(f"注意: {w}", file=sys.stderr)
    if args.output:
        _write(doc, args.format, Path(args.output))
        print(f"出力しました: {args.output}", file=sys.stderr)
    else:
        if args.format == "docx":
            print("Word 形式は -o でファイルを指定してください", file=sys.stderr)
            return 2
        sys.stdout.write(render(doc, args.format).decode("utf-8"))
    # 漏えい検査で問題が見つかった場合は終了コード 3(スクリプトからの検出用)
    return 3 if any("出力に" in w for w in warnings) else 0


def cmd_export_all(args):
    store = _load(args)
    out = Path(args.out)
    status = 0
    for kind, spec in REPORTS.items():
        if spec.get("needs_job") and not args.job:
            print(f"スキップ: {spec['label']}(--job が必要)", file=sys.stderr)
            continue
        aud = args.audience or spec["default_audience"]
        doc, warnings = generate(store, kind, aud, {"job": args.job})
        for w in warnings:
            print(f"注意[{spec['label']}]: {w}", file=sys.stderr)
            if "出力に" in w:
                status = 3
        for fmt in args.formats.split(","):
            fn = out / f"{kind}_{aud}{FORMATS[fmt][1]}"
            _write(doc, fmt, fn)
            print(f"出力: {fn}")
    return status


def build_parser():
    ap = argparse.ArgumentParser(prog="career_asset_studio",
                                 description="Career Asset Studio — キャリア資産の管理と出力")
    sub = ap.add_subparsers(dest="cmd", required=True)

    def data_arg(p):
        p.add_argument("--data", default=str(DEFAULT_DATA),
                       help=f"データファイル(既定: {DEFAULT_DATA}、環境変数 CAS_DATA で変更可)")

    p = sub.add_parser("init", help="データファイルを作成する")
    data_arg(p)
    p.add_argument("--sample", action="store_true", help="架空のサンプルデータで作成する")
    p.set_defaults(func=cmd_init)

    p = sub.add_parser("serve", help="管理画面を起動する")
    data_arg(p)
    p.add_argument("--port", type=int, default=8765)
    p.add_argument("--no-browser", action="store_true")
    p.set_defaults(func=cmd_serve)

    p = sub.add_parser("validate", help="根拠不足・誇張表現・公開リスクを検査する")
    data_arg(p)
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=cmd_validate)

    p = sub.add_parser("report", help="出力を1種類生成する")
    data_arg(p)
    p.add_argument("kind", choices=list(REPORTS))
    p.add_argument("--audience", choices=list(AUDIENCES))
    p.add_argument("--format", choices=list(FORMATS), default="md")
    p.add_argument("--job", help="求人のID(job-...)")
    p.add_argument("--include-unverified", action="store_true",
                   help="本人記録のみ(証明可能性D)の実績も応募用・公開用に含める")
    p.add_argument("-o", "--output")
    p.set_defaults(func=cmd_report)

    p = sub.add_parser("export-all", help="全出力をまとめて生成する")
    data_arg(p)
    p.add_argument("--audience", choices=list(AUDIENCES), help="省略時は出力ごとの既定")
    p.add_argument("--job")
    p.add_argument("--formats", default="md,html,docx")
    p.add_argument("--out", required=True)
    p.set_defaults(func=cmd_export_all)
    return ap


def main(argv=None):
    args = build_parser().parse_args(argv)
    try:
        return args.func(args)
    except (ValueError, RuntimeError) as e:
        print(f"エラー: {e}", file=sys.stderr)
        return 2
