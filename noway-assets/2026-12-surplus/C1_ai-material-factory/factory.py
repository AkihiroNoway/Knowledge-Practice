#!/usr/bin/env python3
"""AI教材制作工場 CLI。

  python factory.py build samples/git_basics.md          # 生成 -> 検査 -> 修正 -> 再検査 -> 描画検査 -> レポート
  python factory.py build 原稿.md --out out/ --id C1 --date 20261216 [--no-render] [--with-notes]
  python factory.py audit deck.pptx [--fix fixed.pptx] [--render]   # 既存PPTXの検査・修正
  python factory.py parse 原稿.md                         # 原稿の解析結果(JSON)と書式エラー

終了コード: 0 = 構造エラーなし / 1 = 構造エラー残存 / 2 = 原稿エラーで生成中止
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import platform
import re
import shutil
import subprocess
import sys
from dataclasses import asdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from mfactory import __version__  # noqa: E402
from mfactory import ooxml_audit, render_check, report  # noqa: E402
from mfactory.docx_audit import audit_docx  # noqa: E402
from mfactory.docx_builder import build_docx  # noqa: E402
from mfactory.md_parser import parse_file  # noqa: E402
from mfactory.pptx_builder import build_pptx  # noqa: E402

SAFE = re.compile(r"[^0-9A-Za-z぀-ヿ㐀-鿿\-_]")


def safe_name(s):
    return SAFE.sub("_", s)


def environment():
    import docx
    import lxml.etree
    import pptx
    env = dict(python=platform.python_version(), python_pptx=pptx.__version__,
               python_docx=getattr(docx, "__version__", "?"), lxml=".".join(map(str, lxml.etree.LXML_VERSION)))
    exe = render_check.soffice_available()
    if exe:
        try:
            env["libreoffice"] = subprocess.run([exe, "--version"], capture_output=True, text=True, timeout=60).stdout.strip()
        except Exception as e:  # pragma: no cover
            env["libreoffice"] = f"取得失敗: {e}"
    else:
        env["libreoffice"] = "なし"
    try:
        import pymupdf
        env["pymupdf"] = pymupdf.VersionBind
    except Exception:
        env["pymupdf"] = "なし"
    try:
        fm = subprocess.run(["fc-match", "-f", "%{family}", "Meiryo UI"], capture_output=True, text=True,
                            env={"FONTCONFIG_FILE": str(render_check.FONTS_CONF)}, timeout=30).stdout
        env["Meiryo UI の描画時代替"] = fm or "不明"
        fm2 = subprocess.run(["fc-match", "-f", "%{family}", "Cascadia Code"], capture_output=True, text=True,
                             env={"FONTCONFIG_FILE": str(render_check.FONTS_CONF)}, timeout=30).stdout
        env["Cascadia Code の描画時代替"] = fm2 or "不明"
    except Exception:
        pass
    return env


def cmd_build(a):
    src = Path(a.manuscript)
    date = a.date or dt.date.today().strftime("%Y%m%d")
    stem = safe_name(src.stem)
    out = Path(a.out or HERE / "out" / stem)
    out.mkdir(parents=True, exist_ok=True)
    base = f"{date}_{a.id}_{stem}"
    pptx_path = out / f"{base}.pptx"
    docx_path = out / f"{base}_受講者テキスト.docx"
    R = dict(tool_version=__version__, generated_at=dt.datetime.now().isoformat(timespec="seconds"),
             input=dict(manuscript=str(src)), outputs={}, environment=environment(),
             not_inspected=list(report.NOT_INSPECTED), compatibility_note=report.COMPAT_NOTE)

    print(f"[1/6] 原稿解析: {src}")
    deck = parse_file(src)
    R["manuscript"] = dict(issues=[asdict(i) for i in deck.issues], chapters=len(deck.chapters),
                           slides=sum(len(c.slides) for c in deck.chapters))
    for i in deck.issues:
        print(f"  [{i.level}] {i.line}行: {i.message}")
    R["build"] = dict(issues=[])
    if any(i.level == "error" for i in deck.issues):
        print("原稿エラーのため生成を中止しました")
        R["summary"] = report.summarize(R)
        R["summary"]["status"] = "生成中止(原稿エラー)"
        write_report(R, out, base)
        return 2

    print("[2/6] PPTX・DOCX 生成")
    issues, slide_map = build_pptx(deck, pptx_path)
    build_docx(deck, docx_path, with_notes=a.with_notes)
    R["build"] = dict(issues=[asdict(i) for i in issues], slide_map=slide_map)
    R["outputs"]["pptx"] = str(pptx_path)
    R["outputs"]["docx"] = str(docx_path)
    for i in issues:
        print(f"  [{i.level}] {i.line}行: {i.message}")

    print("[3/6] PPTX 構造検査 -> 自動修正 -> 再検査")
    fixed_tmp = out / f"{base}_fixed.tmp.pptx"
    res = ooxml_audit.audit_and_fix(pptx_path, fixed_tmp)
    if res["fixed_count"]:
        keep = out / f"{base}_修正前.pptx"
        shutil.move(pptx_path, keep)
        shutil.move(fixed_tmp, pptx_path)
        R["outputs"]["pptx_before_fix"] = str(keep)
    else:
        fixed_tmp.unlink()
    R["pptx_structure"] = res
    b, af = res["before"]["counts"], res["after"]["counts"]
    print(f"  修正前 エラー{b['error']} 警告{b['warning']} / 修正 {res['fixed_count']} / 修正後 エラー{af['error']} 警告{af['warning']}")

    print("[4/6] DOCX 構造検査")
    R["docx_structure"] = audit_docx(docx_path)
    print(f"  エラー{R['docx_structure']['counts']['error']} 警告{R['docx_structure']['counts']['warning']}")

    if a.no_render:
        R["pptx_render"] = dict(skipped=True, reason="--no-render 指定")
        R["docx_render"] = dict(skipped=True, reason="--no-render 指定")
    elif not render_check.soffice_available():
        R["pptx_render"] = dict(skipped=True, reason="LibreOffice が無い")
        R["docx_render"] = dict(skipped=True, reason="LibreOffice が無い")
    else:
        print("[5/6] 描画検査(LibreOffice -> PDF -> PNG)")
        rd = out / "render"
        R["pptx_render"] = render_check.run_render(pptx_path, rd, "pptx", title=f"{base}.pptx 全頁一覧")
        titles = [f"第{i}章  {c.title}" for i, c in enumerate(deck.chapters, 1)]
        R["docx_render"] = render_check.run_render(docx_path, rd, "docx", chapter_titles=titles,
                                                   title=f"{docx_path.name} 全頁一覧")
        R["outputs"]["pptx_pdf"] = R["pptx_render"]["pdf"]
        R["outputs"]["pptx_contact_sheet"] = R["pptx_render"]["contact_sheet"]
        R["outputs"]["docx_pdf"] = R["docx_render"]["pdf"]
        R["outputs"]["docx_contact_sheet"] = R["docx_render"]["contact_sheet"]
        print(f"  PPTX {R['pptx_render']['pages']}頁 検出{len(R['pptx_render']['findings'])} / "
              f"DOCX {R['docx_render']['pages']}頁 検出{len(R['docx_render']['findings'])}")

    print("[6/6] レポート出力")
    R["summary"] = report.summarize(R)
    md, js = write_report(R, out, base)
    print(f"  {md}\n  {js}\n判定: {R['summary']['status']}")
    errors = res["after"]["counts"]["error"] + R["docx_structure"]["counts"]["error"]
    return 1 if errors else 0


def write_report(R, out, base):
    md = out / f"{base}_QAレポート.md"
    js = out / f"{base}_QAレポート.json"
    R["outputs"]["report_md"] = str(md)
    R["outputs"]["report_json"] = str(js)
    with open(js, "w", encoding="utf-8") as f:
        json.dump(R, f, ensure_ascii=False, indent=2)
    with open(md, "w", encoding="utf-8") as f:
        f.write(report.to_markdown(R) if "pptx_structure" in R or True else "")
    return md, js


def cmd_audit(a):
    if a.fix:
        res = ooxml_audit.audit_and_fix(a.pptx, a.fix)
        final = res["after"]
    else:
        res = ooxml_audit.audit(a.pptx)
        final = res
    md = ooxml_audit.to_markdown(res)
    if a.render:
        target = a.fix or a.pptx
        rr = render_check.run_render(target, Path(a.render), "pptx", title=Path(target).name)
        md += f"\n\n## 描画検査\n\n- {rr['pages']} 頁、検出 {len(rr['findings'])} 件、一覧画像 {rr['contact_sheet']}\n"
        for f in rr["findings"]:
            md += f"- p.{f.get('page') or '-'} {f['kind']}: {f['detail']}\n"
        res = dict(structure=res, render=rr)
    md += "\n\n" + report.COMPAT_NOTE + "\n"
    if a.json:
        Path(a.json).write_text(json.dumps(res, ensure_ascii=False, indent=2), encoding="utf-8")
    if a.md:
        Path(a.md).write_text(md, encoding="utf-8")
    else:
        print(md)
    return 1 if final["counts"]["error"] else 0


def cmd_parse(a):
    deck = parse_file(a.manuscript)
    print(json.dumps(deck.to_dict(), ensure_ascii=False, indent=2))
    return 2 if any(i.level == "error" for i in deck.issues) else 0


def main(argv=None):
    ap = argparse.ArgumentParser(description="AI教材制作工場: Markdown原稿 -> PPTX/DOCX -> 自動QA")
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build", help="生成から検査・修正・再検査・レポートまで")
    b.add_argument("manuscript")
    b.add_argument("--out")
    b.add_argument("--id", default="C1", help="ファイル名に入れる案件ID(既定 C1)")
    b.add_argument("--date", help="YYYYMMDD(既定は今日)")
    b.add_argument("--no-render", action="store_true", help="LibreOffice の描画検査を省略")
    b.add_argument("--with-notes", action="store_true", help="DOCXに講師メモを含める(講師用)")
    b.set_defaults(func=cmd_build)
    au = sub.add_parser("audit", help="既存PPTXの構造検査(--fix で修正版を別名出力)")
    au.add_argument("pptx")
    au.add_argument("--fix", metavar="OUT.pptx")
    au.add_argument("--render", metavar="DIR", help="描画検査も行い、DIRへPDF・PNG・一覧画像を出力")
    au.add_argument("--json")
    au.add_argument("--md")
    au.set_defaults(func=cmd_audit)
    p = sub.add_parser("parse", help="原稿の解析結果を表示")
    p.add_argument("manuscript")
    p.set_defaults(func=cmd_parse)
    a = ap.parse_args(argv)
    return a.func(a)


if __name__ == "__main__":
    sys.exit(main())
