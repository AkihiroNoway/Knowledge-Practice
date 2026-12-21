"""コマンドライン: bsqi inspect / plan / apply / sample"""
from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from pathlib import Path

from . import __version__


def _progress(i: int, n: int) -> None:
    if i == n or i % 10 == 0:
        print(f"\r  解析中 {i}/{n} ページ", end="" if i < n else "\n", file=sys.stderr, flush=True)


def cmd_inspect(a) -> int:
    from .config import Config
    from .pipeline import inspect_pdf
    cfg = Config.load(a.config, min_dpi=a.min_dpi, workers=a.workers)
    if a.no_orient:
        cfg.orient_check = False
    if a.no_ocr:
        cfg.pagenum_ocr = False
        cfg.orient_check = False
    pdf = Path(a.pdf)
    out = Path(a.out) if a.out else pdf.with_name(pdf.stem + "_inspection")
    r = inspect_pdf(str(pdf), str(out), cfg, a.expected_pages, _progress)
    c = Counter(i["severity"] for i in r["issues"])
    print(f"検査完了: {r['document']['page_count']} ページ / 確定 {c.get('confirmed', 0)} 件・要確認 {c.get('review', 0)} 件・参考 {c.get('info', 0)} 件"
          f"({r['elapsed_sec']} 秒)")
    if not r["tesseract"]:
        print("注意: Tesseract が見つからないため、ノンブルの OCR と天地・向き判定を省略しました。", file=sys.stderr)
    print(f"報告書: {out / 'report.html'}\n        {out / 'report.md'}\n        {out / 'issues.csv'}")
    return 2 if a.fail_on_confirmed and c.get("confirmed") else 0


def cmd_plan(a) -> int:
    from .edit import Plan, parse_ops
    plan = Plan.load(a.base) if a.base else Plan.identity(a.pdf)
    if a.suggest:
        insp = json.loads(Path(a.suggest).read_text(encoding="utf-8"))
        if insp["document"]["sha256"] != plan.data["sources"]["orig"]["sha256"]:
            print("エラー: 検査結果と PDF が一致しません(SHA-256 不一致)", file=sys.stderr)
            return 1
        levels = {"confirmed"} if a.level == "confirmed" else {"confirmed", "review"}
        for line in plan.apply_suggestions(insp, levels):
            print("  " + line)
    parse_ops(plan, getattr(a, "ops", None) or [], a.reason or "")
    if a.unify_size is not None:
        plan.set_unify_size(a.unify_size)
    out = a.out or str(Path(a.pdf or a.base).with_suffix("")) + "_plan.json"
    plan.save(out)
    print(f"編集プラン: {out}({len(plan.pages)} ページ)")
    return 0


def cmd_apply(a) -> int:
    from .edit import Plan, apply_plan
    plan = Plan.load(a.plan)
    out = a.out or str(plan.source_path("orig").with_name(plan.source_path("orig").stem + "_fixed.pdf"))
    h = apply_plan(plan, out, a.note or "")
    s = h["summary"]
    print(f"出力: {out}({s['output_pages']} ページ / 削除 {s['deleted']}・移動 {s['moved']}・差し替え {s['replaced']}・"
          f"挿入 {s['inserted']}・回転 {s['rotated']}・サイズ変更 {s['resized']})")
    print(f"修正履歴: {Path(out).with_suffix('.history.md')}")
    ok = all(v["unchanged"] for v in h["sources"].values())
    print("原本の保全: " + ("SHA-256 一致(変更なし)" if ok else "警告: ソースが変化しました"))
    if a.reinspect:
        from .config import Config
        from .pipeline import inspect_pdf
        r = inspect_pdf(out, str(Path(out).with_suffix("")) + "_inspection", Config.load(a.config), None, _progress)
        c = Counter(i["severity"] for i in r["issues"])
        print(f"再検査: 確定 {c.get('confirmed', 0)} 件・要確認 {c.get('review', 0)} 件・参考 {c.get('info', 0)} 件")
    return 0 if ok else 1


def cmd_sample(a) -> int:
    from .sample import generate
    info = generate(a.out)
    print(f"サンプル PDF: {info['path']}({info['pages']} ページ)")
    for k, v in info["injected"].items():
        print(f"  仕込んだ不備: {v}")
    return 0


class _OpAction(argparse.Action):
    def __call__(self, parser, ns, values, option_string=None):
        ops = getattr(ns, "ops", None) or []
        ops.append((self.dest, values))
        ns.ops = ops


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="bsqi", description="Book Scan Quality Inspector - 書籍スキャン PDF の品質検査と非破壊修正")
    p.add_argument("--version", action="version", version=__version__)
    sub = p.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("inspect", help="PDF を検査して報告書を作る")
    s.add_argument("pdf")
    s.add_argument("-o", "--out", help="出力フォルダ(既定: <PDF名>_inspection)")
    s.add_argument("--config", help="しきい値の JSON")
    s.add_argument("--expected-pages", type=int, help="想定ページ数(奥付などから)")
    s.add_argument("--min-dpi", type=int, help="要件解像度(既定 300)")
    s.add_argument("--workers", type=int, help="並列数(既定: CPU 数)")
    s.add_argument("--no-orient", action="store_true", help="OCR による天地・向き判定を行わない")
    s.add_argument("--no-ocr", action="store_true", help="Tesseract を使わない")
    s.add_argument("--fail-on-confirmed", action="store_true", help="確定した不備があれば終了コード 2")
    s.set_defaults(func=cmd_inspect)

    s = sub.add_parser("plan", help="編集プラン(JSON)を作る・更新する")
    g = s.add_mutually_exclusive_group(required=True)
    g.add_argument("--pdf", help="原本 PDF(新規プラン)")
    g.add_argument("--base", help="既存の編集プラン JSON に操作を追加")
    s.add_argument("-o", "--out", help="出力する編集プラン JSON")
    s.add_argument("--suggest", help="inspection.json の提案(順序修正・重複削除・回転)を適用")
    s.add_argument("--level", choices=["confirmed", "review"], default="confirmed", help="適用する提案の判定区分")
    s.add_argument("--move", action=_OpAction, metavar="FROM:TO", help="位置 FROM のページを位置 TO へ移動")
    s.add_argument("--rotate", action=_OpAction, metavar="POS:DEG", help="位置 POS を時計回りに DEG 度回転")
    s.add_argument("--delete", action=_OpAction, metavar="POS", help="位置 POS のページを除外")
    s.add_argument("--replace", action=_OpAction, metavar="POS=FILE:PAGE", help="位置 POS を別 PDF のページで差し替え")
    s.add_argument("--insert", action=_OpAction, metavar="AFTER=FILE:PAGE", help="位置 AFTER の後ろに別 PDF のページを挿入(0=先頭)")
    s.add_argument("--unify-size", metavar="SPEC", help="majority / A5 / B5 / 四六判 ... / 148x210(mm) / none")
    s.add_argument("--reason", help="操作理由(履歴に記録)")
    s.set_defaults(func=cmd_plan)

    s = sub.add_parser("apply", help="編集プランを適用して新しい PDF と修正履歴を作る")
    s.add_argument("plan")
    s.add_argument("-o", "--out", help="出力 PDF(既定: <原本名>_fixed.pdf)")
    s.add_argument("--note", help="履歴に残すメモ")
    s.add_argument("--reinspect", action="store_true", help="出力 PDF を再検査する")
    s.add_argument("--config", help="再検査用しきい値の JSON")
    s.set_defaults(func=cmd_apply)

    s = sub.add_parser("sample", help="不備を仕込んだ動作確認用 PDF を生成")
    s.add_argument("-o", "--out", default="sample/sample_book.pdf")
    s.set_defaults(func=cmd_sample)
    return p


def main(argv: list[str] | None = None) -> int:
    a = build_parser().parse_args(argv)
    try:
        return a.func(a)
    except (ValueError, FileNotFoundError) as e:
        print(f"エラー: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
