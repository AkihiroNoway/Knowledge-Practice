"""検査レポート(Markdown / JSON)。太字記法は使わない。"""
from __future__ import annotations

COMPAT_NOTE = ("描画検査は LibreOffice による PDF 化のみで行った。PowerPoint・Word 本体での表示・互換性は未保証。"
               "Meiryo UI / Cascadia Code が無い環境では代替フォント(config/fonts.conf)で描画しており、"
               "実機では字幅・改行位置・行の高さが変わる可能性がある。")

NOT_INSPECTED = [
    "PowerPoint / Word 本体での描画(LibreOffice の描画のみで確認)",
    "Meiryo UI・Cascadia Code での実際の字幅・改行(代替フォントで描画)",
    "教育内容の正確性・到達目標との対応・演習の難易度(人によるレビューが必要)",
    "マスターの txStyles・lstStyle 経由で継承される文字属性(直接指定とテーマ書体のみ検査)",
    "SmartArt の内部構造(描画キャッシュの図形のみ検査)、埋め込み画像の中身",
    "色のみで区別していないか、コントラストなどの視覚的な可読性(コンタクトシートで目視)",
]


def summarize(r: dict) -> dict:
    ps = r.get("pptx_structure", {})
    before = ps.get("before", {}).get("counts", {})
    after = ps.get("after", {}).get("counts", {})
    found = before.get("error", 0) + before.get("warning", 0)
    pr = r.get("pptx_render", {})
    dr = r.get("docx_render", {})
    ds = r.get("docx_structure", {})
    render_n = len(pr.get("findings", [])) + len(dr.get("findings", []))
    docx_n = ds.get("counts", {}).get("error", 0) + ds.get("counts", {}).get("warning", 0)
    man_n = sum(1 for i in r.get("manuscript", {}).get("issues", []) if i["level"] in ("error", "warning"))
    build_n = sum(1 for i in r.get("build", {}).get("issues", []) if i["level"] in ("error", "warning"))
    remaining = after.get("error", 0) + after.get("warning", 0) + render_n + docx_n
    errors_left = after.get("error", 0) + ds.get("counts", {}).get("error", 0)
    rendered = bool(pr.get("pages")) and bool(dr.get("pages"))
    if errors_left:
        status = "要対応(構造エラーが残存)"
    elif remaining or man_n or build_n:
        status = "要確認(警告・描画検出あり)"
    elif not rendered:
        status = "構造検査のみ合格(描画検査は未実施)"
    else:
        status = "機械検査は合格(目視・内容レビューは別途必要)"
    return dict(
        pptx_slides_structure_inspected=ps.get("before", {}).get("stats", {}).get("slides", 0),
        docx_paragraphs_structure_inspected=ds.get("stats", {}).get("paragraphs", 0),
        pptx_pages_inspected=pr.get("pages", 0), docx_pages_inspected=dr.get("pages", 0),
        found=found + render_n + docx_n + man_n + build_n,
        found_breakdown=dict(manuscript=man_n, build=build_n, pptx_structure=found, render=render_n, docx_structure=docx_n),
        fixed=ps.get("fixed_count", 0), remaining=remaining + man_n + build_n, status=status)


def to_markdown(r: dict) -> str:
    s = r["summary"]
    L = []
    L.append(f"# QAレポート {r['input']['manuscript']}")
    L.append("")
    L.append(f"- 生成日時: {r['generated_at']}  ツール: AI教材制作工場 v{r['tool_version']}")
    L.append(f"- 判定: {s['status']}")
    L.append(f"- 互換性: {COMPAT_NOTE}")
    L.append("")
    L.append("## 1. 概要")
    L.append("")
    L.append("| 項目 | 値 |")
    L.append("|---|---:|")
    L.append(f"| PPTX 構造検査スライド数 | {s['pptx_slides_structure_inspected']} |")
    L.append(f"| PPTX 描画検査頁数 | {s['pptx_pages_inspected']} |")
    L.append(f"| DOCX 構造検査段落数 | {s['docx_paragraphs_structure_inspected']} |")
    L.append(f"| DOCX 描画検査頁数 | {s['docx_pages_inspected']} |")
    L.append(f"| 発見数(警告以上) | {s['found']} |")
    for k, label in (("manuscript", "原稿"), ("build", "生成時の見積り"), ("pptx_structure", "PPTX構造(修正前)"),
                     ("render", "描画検査"), ("docx_structure", "DOCX構造")):
        L.append(f"| 内訳: {label} | {s['found_breakdown'][k]} |")
    L.append(f"| 自動修正数 | {s['fixed']} |")
    L.append(f"| 残存(警告以上) | {s['remaining']} |")
    L.append("")
    L.append("件数の定義: 発見数は警告以上の検出件数(参考 info は含まない)。自動修正数は修正操作の件数で、1つの検出に複数の操作が対応することがある。"
             "残存は修正後の構造検査・描画検査・DOCX検査・原稿と生成時の指摘の合計。終了コードは構造エラーが残ったときだけ1になり、描画検査の検出は判定欄の「要確認」で示す。")
    L.append("")
    L.append("## 2. 成果物")
    L.append("")
    for k, v in r["outputs"].items():
        L.append(f"- {k}: {v}")
    L.append("")
    L.append("## 3. 原稿・生成時の指摘")
    L.append("")
    issues = r["manuscript"]["issues"] + r["build"]["issues"]
    if issues:
        L.append("| 重大度 | 行 | 内容 |")
        L.append("|---|---:|---|")
        for i in issues:
            L.append(f"| {i['level']} | {i['line'] or '-'} | {i['message']} |")
    else:
        L.append("指摘なし")
    L.append("")
    ps = r.get("pptx_structure", {})
    L.append("## 4. PPTX 構造検査")
    L.append("")
    if ps:
        b, a = ps["before"]["counts"], ps["after"]["counts"]
        L.append(f"- 修正前: エラー {b['error']} / 警告 {b['warning']} / 参考(実効なし) {b['info']}")
        L.append(f"- 自動修正: {ps['fixed_count']} 件")
        L.append(f"- 修正後: エラー {a['error']} / 警告 {a['warning']} / 参考(実効なし) {a['info']}")
        L.append("")
        rows = [f for f in ps["after"]["findings"] if f["severity"] != "info"]
        if rows:
            L.append("| 重大度 | 規則 | 頁 | 図形 | 内容 | 由来 |")
            L.append("|---|---|---:|---|---|---|")
            for f in rows:
                L.append(f"| {f['severity']} | {f['rule']} | {f['slide'] or '-'} | {f['shape']} | {f['detail']} | {f['source']} |")
            L.append("")
        for x in ps.get("fixes", []):
            L.append(f"- 修正: {x['part']} {x['shape']}: " + " / ".join(x["changes"]))
    else:
        L.append("未実施")
    L.append("")
    L.append("## 5. 描画検査(LibreOffice)")
    L.append("")
    for key, label in (("pptx_render", "PPTX"), ("docx_render", "DOCX")):
        rr = r.get(key)
        if not rr or rr.get("skipped"):
            L.append(f"- {label}: 未実施({(rr or {}).get('reason', '指定により省略')})")
            continue
        L.append(f"- {label}: {rr['pages']} 頁を PNG 化、検出 {len(rr['findings'])} 件、一覧画像 {rr['contact_sheet']}")
        if rr.get("chapter_pages"):
            L.append("  - 章見出しの開始頁: " + ", ".join(f"{k} = p.{v}" for k, v in rr["chapter_pages"].items()))
        for f in rr["findings"][:40]:
            L.append(f"  - p.{f.get('page') or '-'} {f['kind']}: {f['detail']}")
        if len(rr["findings"]) > 40:
            L.append(f"  - ほか {len(rr['findings']) - 40} 件(JSON参照)")
    L.append("")
    ds = r.get("docx_structure", {})
    L.append("## 6. DOCX 構造検査")
    L.append("")
    if ds:
        st = ds["stats"]
        L.append(f"- 段落 {st['paragraphs']} / 章見出し {st['headings1']} / コード段落 {st['code_paragraphs']} / 練習問題・解説見出し {st['exercises']} / 空段落 {st['empty_paragraphs']}")
        L.append(f"- エラー {ds['counts']['error']} / 警告 {ds['counts']['warning']}")
        for f in ds["findings"][:40]:
            L.append(f"  - [{f['severity']}] {f['rule']} {f['where']}: {f['detail']}")
    L.append("")
    L.append("## 7. 未検査項目(機械検査の対象外)")
    L.append("")
    for x in r["not_inspected"]:
        L.append(f"- {x}")
    L.append("")
    L.append("## 8. 実行環境")
    L.append("")
    for k, v in r["environment"].items():
        L.append(f"- {k}: {v}")
    L.append("")
    return "\n".join(L)
