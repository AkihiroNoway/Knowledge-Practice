"""コマンドラインインターフェース。

    dqi inspect <ファイル/フォルダ...> [--rules R] [--format md,html,xlsx,json] [--out DIR] [--no-visual] [--fail-on error]
    dqi fix <ファイル> [--preview | --apply [--only ID,..] [--yes]] [--out PATH]
    dqi rules validate <YAML> | dqi rules checks
    dqi serve [--host 127.0.0.1] [--port 8765] [--data DIR]
    dqi backup [--out ZIP] | dqi restore <ZIP> [--yes]
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from . import APP_NAME, __version__
from .engine import inspect
from .fixer import apply_fixes, build_plan
from .ooxml import detect_kind
from .report import FORMATS, write_reports
from .rules import RuleError, default_rules_path, describe_checks, load_ruleset
from .service import is_sample_name
from .storage import Storage


def _load_rules(arg: str | None, data: str | None):
    if not arg or arg == "default":
        return load_ruleset(default_rules_path())
    p = Path(arg)
    if p.exists():
        return load_ruleset(p)
    return Storage(Path(data) if data else None).load_ruleset(arg)


def _collect(paths: list[str]) -> list[Path]:
    out = []
    for a in paths:
        p = Path(a)
        if p.is_dir():
            out += sorted(x for x in p.rglob("*") if x.is_file() and detect_kind(x.name) and not x.name.startswith("~$"))
        else:
            out.append(p)
    return out


def cmd_inspect(a) -> int:
    rs = _load_rules(a.rules, a.data)
    formats = [f.strip() for f in a.format.split(",") if f.strip()]
    bad = [f for f in formats if f not in FORMATS]
    if bad:
        print(f"未対応のレポート形式: {', '.join(bad)}(対応: {', '.join(FORMATS)})", file=sys.stderr)
        return 2
    files = _collect(a.files)
    if not files:
        print("検査対象のファイルがありません", file=sys.stderr)
        return 2
    out = Path(a.out)
    worst = 0
    index = []
    for f in files:
        stem = f.stem
        rdir = out / (stem + "_render")
        res = inspect(f, rs, visual=not a.no_visual, render_dir=rdir, dpi=a.dpi)
        res.is_sample = is_sample_name(f.name)
        data = res.to_dict()
        paths = write_reports(data, out, formats, stem=stem + "_検査レポート", image_dir=rdir)
        s = data["summary"]
        print(f"[{s['verdict']}] {f}  エラー{s['by_severity']['error']} 警告{s['by_severity']['warning']} 情報{s['by_severity']['info']}"
              f"(例外{s['excepted']}/修正可{s['fixable']})描画検査: {data['visual'].get('status')}")
        for e in data["errors"]:
            print(f"    ! {e}")
        for fmt, p in paths.items():
            print(f"    {fmt}: {p}")
        index.append({"file": str(f), "summary": s, "errors": data["errors"], "reports": paths})
        level = 2 if s["by_severity"]["error"] or data["errors"] else (1 if s["by_severity"]["warning"] else 0)
        worst = max(worst, level)
    if len(files) > 1:
        (out / "一括検査_概要.json").write_text(json.dumps(index, ensure_ascii=False, indent=1), encoding="utf-8")
        lines = ["# 一括検査の概要", "", "| ファイル | 判定 | エラー | 警告 | 情報 |", "|---|---|---:|---:|---:|"]
        lines += [f"| {Path(x['file']).name} | {x['summary']['verdict']} | {x['summary']['by_severity']['error']} | "
                  f"{x['summary']['by_severity']['warning']} | {x['summary']['by_severity']['info']} |" for x in index]
        (out / "一括検査_概要.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
        print(f"概要: {out / '一括検査_概要.md'}")
    threshold = {"never": 99, "warning": 1, "error": 2}[a.fail_on]
    return 1 if worst >= threshold else 0


def cmd_fix(a) -> int:
    src = Path(a.file)
    rs = _load_rules(a.rules, a.data)
    plan = build_plan(src, rs)
    if not plan:
        print("自動修正できる項目はありません")
        return 0
    print(f"自動修正の候補: {len(plan)} 件(原本は変更しません)")
    for x in plan:
        print(f"  [{x.id}] {x.rule_id:14} {x.location[:40]:40} {x.description}: {x.before} → {x.after}")
    if a.plan_json:
        Path(a.plan_json).write_text(json.dumps([x.to_dict() for x in plan], ensure_ascii=False, indent=1), encoding="utf-8")
        print(f"修正計画を保存しました: {a.plan_json}")
    if not a.apply:
        print("※ プレビューのみです。適用するには --apply を付けて実行してください(--only で項目を限定できます)")
        return 0
    ids = [x.strip() for x in a.only.split(",")] if a.only else None
    n = len(ids) if ids else len(plan)
    if not a.yes:
        ans = input(f"{n} 件の修正を別ファイルに出力します。よろしいですか? [y/N]: ").strip().lower()
        if ans not in ("y", "yes"):
            print("中止しました(ファイルは作成していません)")
            return 1
    res = apply_fixes(src, ids, out=Path(a.out) if a.out else None, ruleset=rs)
    if res["unknown_ids"]:
        print(f"注意: 計画にない ID は無視しました: {', '.join(res['unknown_ids'])}")
    after = inspect(res["output"], rs, visual=False).summary()
    before = inspect(src, rs, visual=False).summary()
    print(f"出力: {res['output']}(適用 {res['applied_count']} 件)")
    print(f"構造検査の変化: エラー {before['by_severity']['error']}→{after['by_severity']['error']}、"
          f"警告 {before['by_severity']['warning']}→{after['by_severity']['warning']}")
    return 0


def cmd_rules(a) -> int:
    if a.action == "checks":
        for c in describe_checks():
            print(f"{c['check']:32} [{c['target']}] {c['doc'].splitlines()[0] if c['doc'] else ''}")
            if a.verbose:
                print(f"    既定パラメータ: {json.dumps(c['defaults'], ensure_ascii=False)}")
        return 0
    if a.action == "validate":
        if not a.path:
            print("YAML ファイルを指定してください", file=sys.stderr)
            return 2
        try:
            rs = load_ruleset(a.path)
        except RuleError as e:
            print(str(e), file=sys.stderr)
            return 1
        print(f"OK: {rs.name} v{rs.version} ルール {len(rs.rules)} 件(有効 {sum(r.enabled for r in rs.rules)})/例外 {len(rs.exceptions)} 件")
        for w in rs.warnings:
            print(f"  警告: {w}")
        return 0
    if a.action == "export":
        print(default_rules_path().read_text(encoding="utf-8"))
        return 0
    return 2


def cmd_serve(a) -> int:
    from .server import serve
    serve(a.host, a.port, Path(a.data) if a.data else None, open_browser=a.open)
    return 0


def cmd_backup(a) -> int:
    st = Storage(Path(a.data) if a.data else None)
    p = st.backup(Path(a.out) if a.out else None, include_originals=not a.no_originals)
    print(f"バックアップを作成しました: {p}")
    return 0


def cmd_restore(a) -> int:
    st = Storage(Path(a.data) if a.data else None)
    if not a.yes:
        ans = input("現在のデータを置き換えて復元します(現状は自動バックアップされます)。よろしいですか? [y/N]: ").strip().lower()
        if ans not in ("y", "yes"):
            print("中止しました")
            return 1
    r = st.restore(Path(a.zip))
    print(f"復元しました(結果 {r['results']} 件)。復元前の状態: {r['pre_restore_backup']}")
    return 0


def main(argv=None) -> int:
    p = argparse.ArgumentParser(prog="dqi", description=f"{APP_NAME} v{__version__} - Office 教材の品質検査")
    p.add_argument("--version", action="version", version=__version__)
    p.add_argument("--data", help="データ保存先(既定: ./dqi-data または環境変数 DQI_DATA)")
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("inspect", help="ファイル/フォルダを検査してレポートを出力")
    s.add_argument("files", nargs="+")
    s.add_argument("--rules", help="ルール YAML のパス、または保存済みルールセット名")
    s.add_argument("--format", default="md,html,xlsx,json")
    s.add_argument("--out", default="dqi-reports")
    s.add_argument("--no-visual", action="store_true", help="描画検査を行わない")
    s.add_argument("--dpi", type=int, default=60, help="描画検査の解像度(既定 60)")
    s.add_argument("--fail-on", choices=["error", "warning", "never"], default="never", help="終了コードを 1 にする重大度")
    s.set_defaults(fn=cmd_inspect)
    s = sub.add_parser("fix", help="自動修正(プレビュー→承認→別ファイル出力)")
    s.add_argument("file")
    s.add_argument("--rules")
    s.add_argument("--apply", action="store_true", help="修正を適用して別ファイルに出力")
    s.add_argument("--only", help="適用する修正 ID(カンマ区切り)")
    s.add_argument("--yes", action="store_true", help="確認を省略")
    s.add_argument("--out", help="出力ファイル(既定: 原本と同じフォルダに *_修正版_日時)")
    s.add_argument("--plan-json", help="修正計画を JSON で保存")
    s.set_defaults(fn=cmd_fix)
    s = sub.add_parser("rules", help="ルールの検証・一覧")
    s.add_argument("action", choices=["validate", "checks", "export"])
    s.add_argument("path", nargs="?")
    s.add_argument("-v", "--verbose", action="store_true")
    s.set_defaults(fn=cmd_rules)
    s = sub.add_parser("serve", help="ローカル Web UI を起動")
    s.add_argument("--host", default="127.0.0.1")
    s.add_argument("--port", type=int, default=8765)
    s.add_argument("--open", action="store_true", help="ブラウザを開く")
    s.set_defaults(fn=cmd_serve)
    s = sub.add_parser("backup", help="データをバックアップ(ZIP)")
    s.add_argument("--out")
    s.add_argument("--no-originals", action="store_true", help="原本の控えを含めない")
    s.set_defaults(fn=cmd_backup)
    s = sub.add_parser("restore", help="バックアップから復元")
    s.add_argument("zip")
    s.add_argument("--yes", action="store_true")
    s.set_defaults(fn=cmd_restore)
    a = p.parse_args(argv)
    try:
        return a.fn(a)
    except RuleError as e:
        print(str(e), file=sys.stderr)
        return 2
    except (FileNotFoundError, ValueError) as e:
        print(f"エラー: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
