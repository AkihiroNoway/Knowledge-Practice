"""エクスポート: AI調査用コンテキスト (Markdown)、蔵書目録 (CSV/JSON)。

外部AI APIは一切呼び出さない。利用者がMarkdownを確認したうえで、自分の判断で
任意のAIツールに貼り付ける運用とする (APIキー不要、送信内容を人が管理できる)。
"""

from __future__ import annotations

import csv
import datetime as _dt
import io
import json
import re

from .backup import catalog
from .config import READING_STATUSES
from .textutil import make_snippet

NOTICE = (
    "この文書は個人の調査用に生成したものです。著作権のある資料の抜粋を含むため、"
    "外部公開・再配布はしないでください。AIサービスに入力する場合は、そのサービスの"
    "データ取扱い (学習利用の有無等) を確認してください。"
)


def _md_escape_cell(s) -> str:
    return str(s if s is not None else "").replace("|", "\\|").replace("\n", " ")


def _quote_block(text: str) -> str:
    return "\n".join("> " + line for line in (text or "").splitlines() or [""])


def _segments_text(segs) -> str:
    return "".join(s for s, _ in segs)


def build_context(
    lib,
    doc_ids: list[int] | None = None,
    query: str = "",
    title: str = "",
    purpose: str = "",
    include_meta: bool = True,
    include_memo: bool = True,
    include_highlights: bool = True,
    include_quotes: bool = True,
    include_hits: bool = True,
    hit_width: int = 160,
    max_hits: int = 60,
    max_chars: int = 60000,
    sample: str = "all",
) -> dict:
    doc_ids = [int(i) for i in (doc_ids or [])]
    if not doc_ids and not query:
        raise ValueError("資料を選択するか、検索語を入力してください。")
    max_chars = max(2000, min(int(max_chars), 500000))
    now = _dt.datetime.now().strftime("%Y-%m-%d %H:%M")
    heading = title.strip() or (f"「{query}」に関する調査コンテキスト" if query else "調査コンテキスト")
    out: list[str] = [f"# {heading}", ""]
    out.append(f"- 生成日時: {now}")
    out.append("- 生成元: Personal Digital Research Library (ローカル)")
    if query:
        out.append(f"- 検索語: {query}")
    if purpose:
        out.append(f"- 調査目的: {purpose}")
    out += ["", f"> 注意: {NOTICE}", ""]
    out += [
        "## AIへの依頼の前提",
        "",
        "- 以下の資料情報のみを根拠として回答し、資料に無い内容は推測であると明示すること。",
        "- 根拠を示すときは参照キー (例: [D3 p.45]) と書名・ページを併記すること。",
        "- 引用文は改変せず、要約と引用を区別すること。",
        "",
    ]

    search = None
    if query and include_hits:
        search = lib.search(query, doc_ids=doc_ids or None, sample=sample, group=True, limit=500, per_doc=1000)
        for g in search["groups"]:
            if g["doc_id"] not in doc_ids:
                doc_ids.append(g["doc_id"])

    docs = []
    for i in doc_ids:
        try:
            docs.append(lib.get_document(i))
        except LookupError:
            continue

    if include_meta and docs:
        out += ["## 資料一覧", "", "| 参照キー | タイトル | 著者 | 出版社 | 刊行年 | ISBN | 分類 | 読書状況 | タグ |",
                "|---|---|---|---|---|---|---|---|---|"]
        for d in docs:
            out.append("| " + " | ".join(_md_escape_cell(x) for x in (
                f"D{d['id']}", d["title"], d["author"], d["publisher"], d["pub_year"] or "", d["isbn"],
                d["classification"], READING_STATUSES.get(d["reading_status"], ""), ", ".join(d["tags"]),
            )) + " |")
        out.append("")

    for d in docs:
        sec: list[str] = [f"## [D{d['id']}] {d['title']}", "", f"- 出典表記: {lib.citation(d)}"]
        if d["is_sample"]:
            sec.append("- 種別: サンプルデータ (実在の書籍ではありません)")
        if include_memo and d["memo"].strip():
            sec += ["", "### 読書メモ", "", d["memo"].strip()]
        if include_highlights:
            hs = lib.list_highlights(doc_id=d["id"])
            if hs:
                sec += ["", "### 重要箇所", ""]
                for h in hs:
                    sec.append(f"- [D{d['id']} p.{h['page_no']}] (重要度{h['importance']}) {h['text']}")
                    if h["note"]:
                        sec.append(f"  - メモ: {h['note']}")
        if include_quotes:
            qs = lib.list_quotes(doc_id=d["id"])
            if qs:
                sec += ["", "### 引用", ""]
                for q in qs:
                    pages = f"pp.{q['page_start']}-{q['page_end']}" if q["page_end"] else f"p.{q['page_start']}"
                    sec.append(f"[D{d['id']} {pages}] {q['citation']}")
                    sec.append("")
                    sec.append(_quote_block(q["text"]))
                    if q["comment"]:
                        sec.append(f"\n- コメント: {q['comment']}")
                    sec.append("")
        out += sec + [""]

    truncated = False
    if search:
        out += [f"## 全文検索結果: {query}", "",
                f"該当 {search['total_docs']} 資料 / {search['total_pages']} ページ (抜粋は前後{hit_width}文字)", ""]
        n = 0
        for g in search["groups"]:
            for p in g["pages"]:
                if n >= max_hits:
                    truncated = True
                    break
                text = lib.get_page(g["doc_id"], p["page_no"])["text"]
                snip = _segments_text(make_snippet(text, search["terms"], width=hit_width, max_len=hit_width * 2 + 40))
                out.append(f"- [D{g['doc_id']} p.{p['page_no']}] 『{g['title']}』: {snip}")
                n += 1
        out.append("")

    md = "\n".join(out).rstrip() + "\n"
    if len(md) > max_chars:
        md = md[:max_chars].rstrip() + f"\n\n(以下省略: 上限 {max_chars} 文字に達しました)\n"
        truncated = True
    slug = re.sub(r"[^\w\-]+", "_", heading)[:40].strip("_") or "context"
    filename = f"context-{_dt.datetime.now().strftime('%Y%m%d-%H%M%S')}-{slug}.md"
    path = lib.paths.exports / filename
    path.write_text(md, encoding="utf-8")
    return {"markdown": md, "filename": filename, "chars": len(md), "truncated": truncated,
            "documents": len(docs)}


def catalog_csv(lib) -> str:
    cat = catalog(lib)
    buf = io.StringIO()
    cols = ["id", "title", "author", "isbn", "publisher", "pub_year", "classification", "reading_status",
            "rating", "tags", "page_count", "ocr_status", "is_sample", "file_path", "sha256", "memo"]
    w = csv.writer(buf, lineterminator="\r\n")
    w.writerow(cols)
    for d in cat["documents"]:
        row = dict(d)
        row["tags"] = ";".join(d["tags"])
        w.writerow([row.get(c, "") if row.get(c) is not None else "" for c in cols])
    return "\ufeff" + buf.getvalue()


def catalog_json(lib) -> str:
    return json.dumps(catalog(lib), ensure_ascii=False, indent=2, default=str)
