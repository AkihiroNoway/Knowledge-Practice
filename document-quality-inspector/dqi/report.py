"""検査レポート出力(Markdown / HTML / Excel / JSON)。"""
from __future__ import annotations

import base64
import html
import json
from collections import Counter
from pathlib import Path

from . import APP_NAME, __version__
from .model import CATEGORIES, METHODS, SEVERITIES

FORMATS = ("md", "html", "xlsx", "json")


def _md_escape(s: str) -> str:
    return str(s).replace("|", "\\|").replace("\n", " ")


def to_json(result: dict) -> str:
    data = {"tool": APP_NAME, "version": __version__, **result}
    return json.dumps(data, ensure_ascii=False, indent=2)


def to_markdown(result: dict) -> str:
    s = result["summary"]
    v = result.get("visual", {})
    L = [f"# 品質検査レポート:{result['file_name']}", "",
         f"- 判定:{s['verdict']}(エラー {s['by_severity']['error']} / 警告 {s['by_severity']['warning']} / 情報 {s['by_severity']['info']})",
         f"- 検査日時:{result['started_at']}",
         f"- 種別:{result['file_kind']}/サイズ {result['file_size']:,} バイト/SHA-256 {result['sha256'][:16]}…",
         f"- ルールセット:{result['ruleset_name']}(v{result['ruleset_version']})/実行ルール {len(result['rules_executed'])} 件",
         f"- データ区分:{'サンプル' if result.get('is_sample') else '実データ'}",
         f"- 検出:{s['total']} 件(要対応 {s['open']} / 例外適用 {s['excepted']} / 自動修正可 {s['fixable']})",
         f"- 検査方法別:構造検査 {s['by_method'].get('structure', 0)} 件/視覚検査 {s['by_method'].get('visual', 0)} 件",
         f"- 描画検査:{_visual_status(v)}", ""]
    if result.get("errors"):
        L += ["## 検査時のエラー・未検査項目", ""] + [f"- {_md_escape(e)}" for e in result["errors"]] + [""]
    if result.get("stats"):
        L += ["## 文書の概要", "", "| 項目 | 値 |", "|---|---|"]
        L += [f"| {k} | {_md_escape(v_)} |" for k, v_ in result["stats"].items() if k != "traceback"] + [""]
    L += ["## ルール別集計", "", "| ルールID | 区分 | 件数(要対応) | 名称 |", "|---|---|---:|---|"]
    cnt = Counter(f["rule_id"] for f in result["findings"] if f["status"] == "open")
    titles = {f["rule_id"]: (f["title"], f["category_label"]) for f in result["findings"]}
    for rid, n in sorted(cnt.items(), key=lambda kv: (-kv[1], kv[0])):
        L.append(f"| {rid} | {titles[rid][1]} | {n} | {_md_escape(titles[rid][0])} |")
    L.append("")
    for method in ("structure", "visual"):
        rows = [f for f in result["findings"] if f["method"] == method]
        L += [f"## {METHODS[method]}の結果({len(rows)} 件)", ""]
        if not rows:
            L += ["検出なし" if method == "structure" or v.get("status") == "done" else f"未実施:{v.get('reason', '')}", ""]
            continue
        L += ["| # | 重大度 | 区分 | 状態 | ルール | 検出箇所 | 内容 | 検出根拠 | 修正案 |", "|---:|---|---|---|---|---|---|---|---|"]
        for i, f in enumerate(rows, 1):
            st = f["status_label"] + (f"({f['exception_id']}: {f['exception_reason']})" if f["status"] == "excepted" else "")
            L.append(f"| {i} | {f['severity_label']} | {f['category_label']} | {_md_escape(st)} | {f['rule_id']} | {_md_escape(f['location_label'])} | "
                     f"{_md_escape(f['message'])} | {_md_escape(f['evidence'])} | {_md_escape(f['suggestion'])}{'(自動修正可)' if f['fixable'] else ''} |")
        L.append("")
    L += ["## 注意事項", "",
          "- 構造検査は OOXML(XML)を名前空間解決して解析した結果です。文字切れ・重なりの一部は寸法からの推定値を含みます。",
          "- 視覚検査は互換レンダラー(LibreOffice)の描画結果に基づきます。PowerPoint/Word/Excel 本体での表示を保証するものではありません。",
          "- 例外適用の項目は、ルールファイルの exceptions に定義された理由により対応不要と判断されたものです。", "",
          f"_{APP_NAME} v{__version__} により生成_", ""]
    return "\n".join(L)


def _visual_status(v: dict) -> str:
    st = v.get("status")
    if st == "done":
        return f"実施({v.get('renderer', '')}、{v.get('page_count', 0)} 頁、{v.get('seconds', 0)} 秒)"
    if st == "failed":
        return f"失敗:{v.get('reason', '')}"
    return f"未実施:{v.get('reason', '')}"


CSS = """
:root{--bg:#fff;--fg:#202124;--sub:#5f6368;--line:#d9d9d9;--head:#17365D;--headfg:#fff;--alt:#f6f7f9;--acc:#0070C0;
--err:#b3261e;--warn:#8a5a00;--info:#3c4a5c}
@media (prefers-color-scheme:dark){:root{--bg:#16181c;--fg:#e4e6ea;--sub:#a0a6ae;--line:#3a3f46;--head:#1f3550;--headfg:#e8eef6;--alt:#1d2026;
--acc:#5aa7e6;--err:#f28b82;--warn:#e7b65c;--info:#9fb3c8}}
body{margin:0;padding:24px 32px;background:var(--bg);color:var(--fg);font:14px/1.6 "Meiryo UI","Meiryo","Hiragino Sans","Noto Sans JP",sans-serif}
h1{font-size:22px;color:var(--acc);margin:0 0 8px}h2{font-size:17px;border-bottom:1px solid var(--line);padding-bottom:4px;margin-top:28px}
table{border-collapse:collapse;width:100%}th,td{border:1px solid var(--line);padding:6px 8px;vertical-align:top;text-align:left}
th{background:var(--head);color:var(--headfg);font-weight:normal;cursor:pointer;white-space:nowrap;position:sticky;top:0}
tr:nth-child(even) td{background:var(--alt)}td.num{text-align:right}
.kv td:first-child{width:180px;color:var(--sub)}td.sev-error,td.sev-warning,td.sev-info{white-space:nowrap}.sev-error{color:var(--err);font-weight:bold}.sev-warning{color:var(--warn);font-weight:bold}.sev-info{color:var(--info)}
.tools{display:flex;gap:8px;flex-wrap:wrap;margin:8px 0}input,select{font:inherit;padding:4px 6px;border:1px solid var(--line);background:var(--bg);color:var(--fg)}
.muted{color:var(--sub)}.ev{font-family:"Cascadia Code",Consolas,monospace;font-size:12px;color:var(--sub)}
.thumbs{display:flex;flex-wrap:wrap;gap:8px}.thumbs figure{margin:0;border:1px solid var(--line)}.thumbs img{display:block;max-width:240px}
.thumbs figcaption{font-size:12px;padding:2px 6px;color:var(--sub)}
"""

JS = """
const tb=document.querySelector('#f tbody');const rows=[...tb.rows];
function apply(){const q=document.getElementById('q').value.toLowerCase();const s=document.getElementById('sev').value;
const m=document.getElementById('met').value;const st=document.getElementById('st').value;let n=0;
rows.forEach(r=>{const ok=(!q||r.innerText.toLowerCase().includes(q))&&(!s||r.dataset.sev===s)&&(!m||r.dataset.met===m)&&(!st||r.dataset.st===st);
r.style.display=ok?'':'none';if(ok)n++});document.getElementById('cnt').textContent=n+' 件表示';}
['q','sev','met','st'].forEach(id=>document.getElementById(id).addEventListener('input',apply));
document.querySelectorAll('#f th').forEach((th,i)=>th.addEventListener('click',()=>{const asc=th.dataset.asc!=='1';th.dataset.asc=asc?'1':'0';
rows.sort((a,b)=>{const x=a.cells[i].dataset.k||a.cells[i].innerText,y=b.cells[i].dataset.k||b.cells[i].innerText;
return (isNaN(x)||isNaN(y)?x.localeCompare(y,'ja'):x-y)*(asc?1:-1)});rows.forEach(r=>tb.appendChild(r))}));apply();
"""


def to_html(result: dict, image_dir: Path | None = None, max_thumbs: int = 40) -> str:
    e = html.escape
    s = result["summary"]
    v = result.get("visual", {})
    out = [f"<!DOCTYPE html><html lang='ja'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'>"
           f"<title>品質検査レポート - {e(result['file_name'])}</title><style>{CSS}</style></head><body>",
           f"<h1>品質検査レポート:{e(result['file_name'])}</h1>",
           "<table class='kv'>"]
    kv = [("判定", f"{s['verdict']}(エラー {s['by_severity']['error']} / 警告 {s['by_severity']['warning']} / 情報 {s['by_severity']['info']})"),
          ("検査日時", result["started_at"]), ("ファイル", f"{result['file_kind']}/{result['file_size']:,} バイト/SHA-256 {result['sha256'][:16]}…"),
          ("ルールセット", f"{result['ruleset_name']}(v{result['ruleset_version']})/実行 {len(result['rules_executed'])} ルール"),
          ("データ区分", "サンプル" if result.get("is_sample") else "実データ"),
          ("検出", f"{s['total']} 件(要対応 {s['open']}/例外適用 {s['excepted']}/自動修正可 {s['fixable']})"),
          ("検査方法別", f"構造検査 {s['by_method'].get('structure', 0)} 件/視覚検査 {s['by_method'].get('visual', 0)} 件"),
          ("描画検査", _visual_status(v))]
    kv += [(k, str(val)) for k, val in result.get("stats", {}).items() if k != "traceback"]
    out += [f"<tr><td>{e(k)}</td><td>{e(val)}</td></tr>" for k, val in kv] + ["</table>"]
    if result.get("errors"):
        out.append("<h2>検査時のエラー・未検査項目</h2><ul>" + "".join(f"<li>{e(x)}</li>" for x in result["errors"]) + "</ul>")
    out.append("<h2>検出一覧</h2><div class='tools'><input id='q' placeholder='検索(内容・箇所・ルール)' size='30'>"
               "<select id='sev'><option value=''>重大度:すべて</option>" + "".join(f"<option value='{k}'>{v_}</option>" for k, v_ in SEVERITIES.items()) + "</select>"
               "<select id='met'><option value=''>検査方法:すべて</option>" + "".join(f"<option value='{k}'>{v_}</option>" for k, v_ in METHODS.items()) + "</select>"
               "<select id='st'><option value='open'>要対応のみ</option><option value=''>すべて</option><option value='excepted'>例外適用のみ</option></select>"
               "<span id='cnt' class='muted'></span></div>")
    out.append("<table id='f'><thead><tr><th>#</th><th>重大度</th><th>区分</th><th>検査方法</th><th>ルール</th><th>検出箇所</th><th>内容・検出根拠</th><th>修正案</th></tr></thead><tbody>")
    order = {"error": 0, "warning": 1, "info": 2}
    for i, f in enumerate(result["findings"], 1):
        exc = f"<div class='muted'>例外適用 {e(f['exception_id'])}:{e(f['exception_reason'])}</div>" if f["status"] == "excepted" else ""
        out.append(f"<tr data-sev='{f['severity']}' data-met='{f['method']}' data-st='{f['status']}'><td class='num'>{i}</td>"
                   f"<td class='sev-{f['severity']}' data-k='{order.get(f['severity'], 9)}'>{e(f['severity_label'])}</td><td>{e(f['category_label'])}</td>"
                   f"<td>{e(f['method_label'])}</td><td>{e(f['rule_id'])}<div class='muted'>{e(f['title'])}</div></td>"
                   f"<td>{e(f['location_label'])}</td><td>{e(f['message'])}<div class='ev'>{e(f['evidence'])}</div>{exc}</td>"
                   f"<td>{e(f['suggestion'])}{'<div class=muted>自動修正可</div>' if f['fixable'] else ''}</td></tr>")
    out.append("</tbody></table>")
    if image_dir and v.get("status") == "done" and v.get("pages"):
        out.append("<h2>描画結果(視覚検査に使用した画像)</h2><p class='muted'>互換レンダラーによる描画です。Office 本体の表示と異なる場合があります。</p><div class='thumbs'>")
        for i, rel in enumerate(v["pages"][:max_thumbs], 1):
            p = image_dir / rel
            if p.exists():
                b64 = base64.b64encode(p.read_bytes()).decode()
                out.append(f"<figure><img alt='描画 {i} 頁' src='data:image/png;base64,{b64}'><figcaption>描画 {i} 頁</figcaption></figure>")
        out.append("</div>")
    out.append(f"<h2>注意事項</h2><ul><li>構造検査は OOXML を名前空間解決して解析した結果です。文字切れ・重なりの一部は寸法からの推定です。</li>"
               f"<li>視覚検査は LibreOffice による互換描画の結果で、Office 本体での表示を保証しません。</li></ul>"
               f"<p class='muted'>{APP_NAME} v{__version__}</p><script>{JS}</script></body></html>")
    return "".join(out)


def to_xlsx(result: dict, path: Path) -> None:
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
    from openpyxl.utils import get_column_letter
    wb = Workbook()
    font = Font(name="Meiryo UI", size=10)
    hfont = Font(name="Meiryo UI", size=10, color="FFFFFF")
    hfill = PatternFill("solid", fgColor="17365D")
    thin = Side(style="thin", color="D9D9D9")
    border = Border(left=thin, right=thin, top=thin, bottom=thin)
    wrap = Alignment(wrap_text=True, vertical="top")

    def header(ws, cols, widths):
        ws.append(cols)
        for i, w in enumerate(widths, 1):
            c = ws.cell(row=1, column=i)
            c.font, c.fill, c.border, c.alignment = hfont, hfill, border, Alignment(vertical="center")
            ws.column_dimensions[get_column_letter(i)].width = w
        ws.freeze_panes = "A2"

    def body(ws):
        for row in ws.iter_rows(min_row=2):
            for c in row:
                c.font, c.border, c.alignment = font, border, wrap

    s = result["summary"]
    ws = wb.active
    ws.title = "概要"
    header(ws, ["項目", "値"], [22, 90])
    rows = [("ファイル名", result["file_name"]), ("判定", s["verdict"]), ("検査日時", result["started_at"]),
            ("種別", result["file_kind"]), ("サイズ(バイト)", result["file_size"]), ("SHA-256", result["sha256"]),
            ("ルールセット", f"{result['ruleset_name']} v{result['ruleset_version']}"), ("データ区分", "サンプル" if result.get("is_sample") else "実データ"),
            ("検出 合計", s["total"]), ("要対応", s["open"]), ("例外適用", s["excepted"]), ("自動修正可", s["fixable"]),
            ("エラー", s["by_severity"]["error"]), ("警告", s["by_severity"]["warning"]), ("情報", s["by_severity"]["info"]),
            ("構造検査", s["by_method"].get("structure", 0)), ("視覚検査", s["by_method"].get("visual", 0)),
            ("描画検査", _visual_status(result.get("visual", {})))]
    rows += [(k, str(v)) for k, v in result.get("stats", {}).items() if k != "traceback"]
    rows += [("検査時エラー", e) for e in result.get("errors", [])]
    for r in rows:
        ws.append(list(r))
    body(ws)

    ws = wb.create_sheet("検出一覧")
    cols = ["#", "重大度", "区分", "状態", "検査方法", "ルールID", "ルール名", "検出箇所", "スライド/段落/頁", "シート", "セル",
            "内容", "検出根拠", "修正案", "自動修正", "例外ID", "例外理由", "パート", "検出ID"]
    header(ws, cols, [5, 8, 8, 9, 9, 15, 24, 30, 10, 12, 10, 44, 50, 44, 8, 12, 30, 26, 14])
    for i, f in enumerate(result["findings"], 1):
        loc = f["location"]
        pos = loc.get("slide") or loc.get("paragraph") or loc.get("page") or ""
        ws.append([i, f["severity_label"], f["category_label"], f["status_label"], f["method_label"], f["rule_id"], f["title"],
                   f["location_label"], pos, loc.get("sheet", ""), loc.get("cell", ""), f["message"], f["evidence"], f["suggestion"],
                   "可" if f["fixable"] else "", f["exception_id"], f["exception_reason"], loc.get("part", ""), f["id"]])
    body(ws)
    ws.auto_filter.ref = f"A1:{get_column_letter(len(cols))}{max(1, ws.max_row)}"
    sev_font = {"エラー": "B3261E", "警告": "8A5A00"}
    for row in ws.iter_rows(min_row=2, min_col=2, max_col=2):
        for c in row:
            if c.value in sev_font:
                c.font = Font(name="Meiryo UI", size=10, color=sev_font[c.value], bold=True)

    ws = wb.create_sheet("ルール別集計")
    header(ws, ["ルールID", "ルール名", "区分", "要対応", "例外適用", "エラー", "警告", "情報"], [16, 40, 8, 8, 8, 8, 8, 8])
    agg = {}
    for f in result["findings"]:
        a = agg.setdefault(f["rule_id"], [f["title"], f["category_label"], 0, 0, 0, 0, 0])
        if f["status"] == "open":
            a[2] += 1
            a[4 + ["error", "warning", "info"].index(f["severity"])] += 1
        else:
            a[3] += 1
    for rid in sorted(agg):
        ws.append([rid] + agg[rid])
    body(ws)

    ws = wb.create_sheet("検査方法")
    header(ws, ["項目", "値"], [22, 90])
    v = result.get("visual", {})
    for k, val in [("描画検査の状態", v.get("status", "")), ("理由・備考", v.get("reason", "")), ("レンダラー", v.get("renderer", "")),
                   ("描画頁数", v.get("page_count", "")), ("所要秒数", v.get("seconds", "")),
                   ("描画PDF内の書体", ", ".join(sorted({x["name"] for x in v.get("fonts", [])}))),
                   ("構造検査", "OOXML を ZIP 展開し、lxml で名前空間を解決して XML を解析。継承(テーマ・マスター・レイアウト・スタイル)を解決して実効値を判定"),
                   ("視覚検査", "LibreOffice で PDF 化し、pdftoppm で画像化した描画結果を解析(互換描画のため Office 本体の表示を保証しない)"),
                   ("実行ルール", ", ".join(result["rules_executed"]))]:
        ws.append([k, str(val)])
    body(ws)
    wb.save(path)


def write_reports(result: dict, out_dir: Path, formats=FORMATS, stem: str = "report", image_dir: Path | None = None) -> dict:
    out_dir.mkdir(parents=True, exist_ok=True)
    paths = {}
    for fmt in formats:
        p = out_dir / f"{stem}.{fmt}"
        if fmt == "json":
            p.write_text(to_json(result), encoding="utf-8")
        elif fmt == "md":
            p.write_text(to_markdown(result), encoding="utf-8")
        elif fmt == "html":
            p.write_text(to_html(result, image_dir), encoding="utf-8")
        elif fmt == "xlsx":
            to_xlsx(result, p)
        else:
            raise ValueError(f"未対応の形式: {fmt}")
        paths[fmt] = str(p)
    return paths
