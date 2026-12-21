"""報告書の出力: report.html(サムネイル一覧・編集プラン作成)/ report.md(検査報告書)/ issues.csv。"""
from __future__ import annotations

import csv
import json
from collections import Counter
from pathlib import Path

from .rules import CATEGORY_LABEL, SEVERITY_LABEL

TEMPLATE = Path(__file__).with_name("templates") / "report.html"


def _pages_str(pages: list[int]) -> str:
    if not pages:
        return "文書全体"
    if len(pages) > 6:
        return f"{pages[0]}〜{pages[-1]}"
    return ", ".join(map(str, pages))


def _md_escape(s: str) -> str:
    return str(s).replace("|", "\\|").replace("\n", " ")


def write_markdown(r: dict, out: Path) -> None:
    d, st, issues = r["document"], r["stats"], r["issues"]
    cnt = Counter(i["severity"] for i in issues)
    L = [
        "# 書籍スキャン品質検査報告書", "",
        "## 1. 概要", "",
        "| 項目 | 内容 |", "|---|---|",
        f"| ファイル | `{d['file_name']}` |",
        f"| ファイルサイズ | {d['file_size'] / 1048576:.1f} MB |",
        f"| SHA-256 | `{d['sha256']}` |",
        f"| ページ数 | {d['page_count']} |",
        f"| 基準ページサイズ | {st['major_size_mm'][0]}×{st['major_size_mm'][1]} mm({'縦長' if st['major_orientation'] == 'portrait' else '横長' if st['major_orientation'] == 'landscape' else '正方形'}) |",
        f"| 実効解像度(中央値) | {st['median_dpi']:.0f} dpi |" if st.get("median_dpi") else "| 実効解像度 | 画像なし |",
        f"| OCR テキストのあるページ | {st.get('ocr_pages', 0)} / {d['page_count'] - len(st['blank_pages'])}(白紙除く) |",
        f"| 白紙ページ | {len(st['blank_pages'])} |",
        f"| ノンブル検出ページ | {st.get('pagenum_detected', 0)} / {d['page_count']} |",
        f"| 検査日時 | {r['inspected_at']}(所要 {r['elapsed_sec']} 秒) |",
        f"| ツール | Book Scan Quality Inspector {r['tool_version']}(Tesseract {'使用' if r['tesseract'] else '未使用'}) |",
        "",
        "## 2. 判定サマリ", "",
        f"- 確定した不備: {cnt.get('confirmed', 0)} 件",
        f"- 要目視確認: {cnt.get('review', 0)} 件",
        f"- 参考情報(書籍構成として想定される事象): {cnt.get('info', 0)} 件",
        "",
        "| 区分 | " + " | ".join(SEVERITY_LABEL.values()) + " |",
        "|---|" + "---:|" * len(SEVERITY_LABEL),
    ]
    by_cat = Counter((i["category"], i["severity"]) for i in issues)
    for cat, label in CATEGORY_LABEL.items():
        row = [by_cat.get((cat, s), 0) for s in SEVERITY_LABEL]
        if any(row):
            L.append(f"| {label} | " + " | ".join(map(str, row)) + " |")
    L.append("")

    sections = [("confirmed", "3. 確定した不備", "計測値または複数の根拠から不備と判断したもの。修正または再スキャンが必要です。"),
                ("review", "4. 要目視確認", "扉・白紙・図版・折込など意図的な構成と区別できないもの。報告書 HTML で該当ページを確認してください。"),
                ("info", "5. 参考情報", "書籍の構成として想定される事象。通常は対応不要です。")]
    for sev, title, desc in sections:
        L += [f"## {title}", "", desc, ""]
        items = [i for i in issues if i["severity"] == sev]
        if not items:
            L += ["該当なし。", ""]
            continue
        L += ["| ID | 種別 | PDFページ | 内容 | 詳細 | 推奨対応 |", "|---|---|---|---|---|---|"]
        for i in items:
            L.append(f"| {i['id']} | {i['category_label']} | {_pages_str(i['pages'])} | {_md_escape(i['title'])} | "
                     f"{_md_escape(i['detail'])} | {_suggest_text(i.get('suggestion'))} |")
        L.append("")

    L += ["## 6. ノンブル(印刷頁番号)解析", "",
          "同じ「PDFページ位置と印刷頁番号の差(オフセット)」が続く区間です。区間の切れ目が欠落・過剰・順序不整合の候補になります。", ""]
    for kind, s in r["pagenum"].items():
        L += [f"### {'アラビア数字' if kind == 'arabic' else 'ローマ数字(前付)'}", "",
              "| PDFページ | 印刷頁 | オフセット | ページ数 | 根拠区間 |", "|---|---|---:|---:|---|"]
        for run in s["runs"]:
            L.append(f"| {run['start_index']}〜{run['end_index']} | {run['start_value']}〜{run['end_value']} | "
                     f"{run['offset'] - 1:+d} | {run['end_index'] - run['start_index'] + 1} | {'○' if run['stable'] else '-'} |")
        L.append("")

    c = r["config"]
    L += ["## 7. 検査方法と判定基準", "",
          "| 項目 | 方法 | 主な基準 |", "|---|---|---|",
          f"| ページサイズ | ページ寸法を多数派と比較 | 差 {c['size_tolerance_mm']}mm 超で確定。幅が約2倍なら見開き・折込として要確認 |",
          "| 縦横方向 | 表示上の縦横を多数派と比較、OSD による文字の向き推定 | 縦横不一致は確定、天地逆転の疑いは要確認 |",
          f"| 白紙 | 紙色より十分暗い画素の比率とテキスト量 | 画素比 {c['blank_ink_ratio'] * 100:.2f}% 未満かつ {c['blank_max_chars']} 文字以下。ノンブルと整合する位置は参考 |",
          f"| 重複・類似 | dHash で候補抽出 → テキスト3-gram一致度・画像相関 | 一致度 {c['dup_text_sim']} 以上で重複(確定)、{c['similar_text_sim']} 以上で類似(要確認) |",
          f"| ノンブル | テキスト層または Tesseract で上下 {c['pagenum_band_ratio'] * 100:.0f}% の帯を読み取り、近傍との多数決で採用 | {c['anchor_min_run']} ページ以上連続した区間を根拠とし、その間の変化で判定 |",
          f"| OCR | テキスト層の文字数 | 0 文字で確定、本文中央値の {c['low_ocr_ratio'] * 100:.0f}% 未満で要確認 |",
          f"| 解像度 | 埋め込み画像の画素数 ÷ 表示寸法 | {c['min_dpi']}dpi 未満で確定 |",
          f"| 傾き | 投影プロファイル法 | {c['skew_confirm_deg']}° 以上で確定、{c['skew_review_deg']}° 以上で要確認 |",
          f"| 余白 | 内容の外接矩形(奇数・偶数ページ別に中央値と比較) | 端から {c['edge_margin_ratio'] * 100:.1f}% 以内、または中央値から {c['margin_deviation'] * 100:.0f}% 以上のずれで要確認 |",
          f"| 黒い領域 | 暗部の連結成分 | 面積 {c['black_area_ratio'] * 100:.0f}% 以上の塗りつぶし領域で要確認 |",
          "",
          "## 8. 検査の限界", "",
          "- 欠落・順序の判定はノンブルの検出に依存します。ノンブルが印刷されていない区間(前付・図版・付録)は判定できず、推定値で補っています。",
          "- 意図的に省いた白紙ページも「欠落」として検出されます。原本の構成と照合してください。",
          "- OCR の誤読(例: 8 と 3)は「ノンブルの重複または誤読」として要確認に分類しています。",
          "- 傾き・余白・黒い領域は画像処理による推定です。写真・図版の多いページでは誤検出が起こり得ます。",
          "- テキスト層の文字数は OCR の精度(誤認識)までは評価しません。",
          ""]
    (out / "report.md").write_text("\n".join(L), encoding="utf-8")


def _suggest_text(s: dict | None) -> str:
    if not s:
        return ""
    a = s["action"]
    if a == "move":
        return "並べ替え"
    if a == "delete":
        return "削除" + (f"(PDF {s['page']})" if "page" in s else "")
    if a == "rotate":
        return f"回転 {s.get('angle', 90)}°"
    if a == "unify_size":
        return "サイズ統一"
    if a == "rescan":
        return "再スキャン・差し替え"
    return a


def write_csv(r: dict, out: Path) -> None:
    with open(out / "issues.csv", "w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow(["ID", "判定", "種別", "PDFページ", "内容", "詳細", "推奨対応"])
        for i in r["issues"]:
            w.writerow([i["id"], i["severity_label"], i["category_label"], " ".join(map(str, i["pages"])),
                        i["title"], i["detail"], _suggest_text(i.get("suggestion"))])


def write_html(r: dict, out: Path) -> None:
    data = json.dumps(r, ensure_ascii=False).replace("</", "<\\/")
    html = TEMPLATE.read_text(encoding="utf-8").replace("/*__BSQI_DATA__*/null", data)
    (out / "report.html").write_text(html, encoding="utf-8")


def write_reports(r: dict, out: Path) -> None:
    write_markdown(r, out)
    write_csv(r, out)
    write_html(r, out)
