"""HTML 出力(単一ファイル・印刷対応)。"""
from __future__ import annotations

import html

from . import correct_label, split_code_blocks
from ..stats import LEVEL_LABELS


def _rich(text: str) -> str:
    parts = []
    for kind, body in split_code_blocks(text or ""):
        if kind == "code":
            parts.append(f"<pre><code>{html.escape(body)}</code></pre>")
        else:
            parts.append("<p>" + html.escape(body).replace("\n", "<br>") + "</p>")
    return "".join(parts)


CSS = """
:root{--ink:#222;--sub:#555;--line:#d9d9d9;--head:#17365d;--bg2:#f2f2f2}
*{box-sizing:border-box}
body{font-family:"Meiryo UI","Meiryo","Hiragino Sans","Noto Sans JP",sans-serif;color:var(--ink);
 line-height:1.75;max-width:900px;margin:24px auto;padding:0 24px;font-size:15px}
h1{color:var(--head);font-size:24px;border-bottom:2px solid var(--head);padding-bottom:6px}
h2{color:var(--head);font-size:19px;margin-top:40px;border-bottom:1px solid var(--line);padding-bottom:4px}
h3{font-size:16px;margin:28px 0 6px}
.meta{color:var(--sub);font-size:13px}
table{border-collapse:collapse;width:100%;font-size:13px;margin:8px 0}
th,td{border:1px solid var(--line);padding:4px 8px;text-align:left;vertical-align:top}
th{background:var(--bg2)}
ol.choices{list-style:none;padding-left:0}
ol.choices li{margin:4px 0;padding-left:2.2em;text-indent:-2.2em}
.lbl{display:inline-block;width:2.2em;text-indent:0;font-weight:bold}
pre{background:var(--bg2);border:1px solid var(--line);padding:8px 12px;overflow:auto;
 font-family:"Cascadia Code","Consolas",monospace;font-size:13px;line-height:1.5}
.q{page-break-inside:avoid;margin-bottom:24px}
.answer{border-left:3px solid var(--head);padding-left:12px}
.notice{border:1px solid var(--line);padding:8px 12px;font-size:13px;color:var(--sub)}
.chapter{page-break-before:always}
@media print{body{margin:0;max-width:none}a{color:inherit}}
"""


def render(title: str, questions: list[dict], syl: dict, stats: dict, *, include_answers=True,
           include_meta=True, subtitle: str = "", time_limit: int | None = None, sample_note: bool = False) -> str:
    h = [f"<!DOCTYPE html><html lang='ja'><head><meta charset='utf-8'><title>{html.escape(title)}</title>"
         f"<style>{CSS}</style></head><body>"]
    h.append(f"<h1>{html.escape(title)}</h1>")
    meta = [f"問題数 {len(questions)}"]
    if time_limit:
        meta.append(f"制限時間 {time_limit} 分")
    if subtitle:
        meta.append(html.escape(subtitle))
    h.append(f"<p class='meta'>{' / '.join(meta)}</p>")
    if sample_note:
        h.append("<p class='notice'>この資料にはサンプルデータが含まれています。</p>")
    h.append("<p class='notice'>本問題は公開された出題範囲に基づき作成したオリジナル問題です。</p>")

    h.append("<section><h2>問題</h2>")
    for i, q in enumerate(questions, 1):
        h.append(f"<div class='q'><h3>問{i}" + (f" <span class='meta'>[{html.escape(q['public_id'])}]</span>"
                                                if include_meta else "") + "</h3>")
        h.append(_rich(q["stem"]))
        h.append("<ol class='choices'>")
        for c in q["choices"]:
            h.append(f"<li><span class='lbl'>{html.escape(c['label'])}</span>{html.escape(c['text'])}</li>")
        h.append("</ol></div>")
    h.append("</section>")

    if include_answers:
        h.append("<section class='chapter'><h2>解答・解説</h2>")
        h.append("<table><tr><th>問</th><th>正答</th>" + ("<th>問題ID</th>" if include_meta else "") + "</tr>")
        for i, q in enumerate(questions, 1):
            h.append(f"<tr><td>問{i}</td><td>{html.escape(correct_label(q))}</td>" +
                     (f"<td>{html.escape(q['public_id'])}</td>" if include_meta else "") + "</tr>")
        h.append("</table>")
        for i, q in enumerate(questions, 1):
            s = syl.get(q.get("syllabus_item_id")) or {}
            h.append(f"<div class='q answer'><h3>問{i} 正答 {html.escape(correct_label(q))}</h3>")
            h.append(_rich(q["explanation"]))
            rows = "".join(
                f"<tr><td>{html.escape(c['label'])}</td><td>{'正答' if c['is_correct'] else '誤答'}</td>"
                f"<td>{html.escape(c.get('rationale') or '')}</td></tr>" for c in q["choices"])
            h.append(f"<table><tr><th>選択肢</th><th>区分</th><th>解説</th></tr>{rows}</table>")
            if include_meta:
                st = stats.get(q["id"]) or {}
                ml = st.get("measured_level")
                info = [
                    ("出題分野", f"{s.get('field', '')} / {s.get('code', '')} {s.get('title', '')}"),
                    ("学習目標", q.get("learning_objective", "")),
                    ("確認すべき前提知識", q.get("prerequisites", "")),
                    ("推定難易度(作問時)", f"{q['estimated_difficulty']}({LEVEL_LABELS.get(q['estimated_difficulty'], '')})"
                     if q.get("estimated_difficulty") else "未設定"),
                    ("実測難易度", f"{ml}({LEVEL_LABELS[ml]}) 正答率 {st['p']:.1%} n={st['n']}" if ml else
                     (f"算出不可(回答数 {st.get('n', 0)})" if st else "データなし")),
                ]
                h.append("<table>" + "".join(f"<tr><th style='width:11em'>{k}</th><td>{html.escape(str(v))}</td></tr>"
                                             for k, v in info) + "</table>")
            h.append("</div>")
        h.append("</section>")
    h.append("</body></html>")
    return "".join(h)
