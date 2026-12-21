"""計測値から指摘事項(issue)を作る判定ルール。

判定区分
  confirmed : 確定した不備。計測値や複数の根拠から不備と言えるもの
  review    : 要目視確認。意図的な構成(扉・白紙・図版・折込)と区別できないもの
  info      : 参考。書籍の構成として想定される事象(前付・章間の白紙など)
"""
from __future__ import annotations

import statistics
from collections import Counter

from .config import Config

SEVERITY_LABEL = {"confirmed": "確定", "review": "要確認", "info": "参考"}
CATEGORY_LABEL = {
    "page_count": "ページ数",
    "size": "サイズ不統一",
    "orientation": "向き",
    "blank": "白紙",
    "duplicate": "重複",
    "similar": "類似",
    "missing": "欠落",
    "order": "順序",
    "pagenum": "ノンブル",
    "ocr_none": "OCRなし",
    "ocr_low": "OCR少",
    "resolution": "解像度",
    "margin": "余白",
    "skew": "傾き",
    "black": "黒領域",
}


class IssueList(list):
    def add(self, category: str, severity: str, pages: list[int], title: str, detail: str,
            suggestion: dict | None = None, evidence: dict | None = None) -> None:
        self.append({
            "id": f"I{len(self) + 1:04d}", "category": category, "category_label": CATEGORY_LABEL[category],
            "severity": severity, "severity_label": SEVERITY_LABEL[severity], "pages": pages,
            "title": title, "detail": detail, "suggestion": suggestion, "evidence": evidence or {},
        })


def _median(vals):
    vals = [v for v in vals if v is not None]
    return statistics.median(vals) if vals else None


def evaluate(doc: dict, pages: list[dict], pagenum: dict, sim_pairs: list[dict], cfg: Config,
             expected_pages: int | None = None, orient_check: dict | None = None) -> tuple[IssueList, dict]:
    issues = IssueList()
    n = len(pages)
    stats: dict = {"page_count": n}

    # ---- ページ数 ----
    if expected_pages:
        if expected_pages != n:
            issues.add("page_count", "confirmed", [], "ページ数が想定と一致しない",
                       f"PDF は {n} ページですが、想定は {expected_pages} ページです(差 {n - expected_pages:+d})。")
    if n % 2 == 1:
        issues.add("page_count", "info", [], "総ページ数が奇数",
                   f"総ページ数が {n}(奇数)です。製本された本は通常偶数ページのため、表紙・見返しの扱いや欠落を確認してください。")

    # ---- 天地・向き(OCR スコア比較)。基準角度(その本の正常ページの最良角度)との差で判定
    rot_fix: dict[int, int] = {}
    if orient_check and orient_check.get("checked"):
        base = orient_check["baseline"] or 0
        stats["orient_baseline"] = base
        for i in orient_check["checked"]:
            p = pages[i - 1]
            sc, best = p.get("orient_scores"), p.get("orient_best")
            if not sc or best == base or sc[best] < 30:
                continue
            ratio = sc[best] / max(sc[base], 5.0)
            fix = (best - base) % 360
            if ratio < cfg.orient_review_ratio:
                continue
            sev = "confirmed" if ratio >= cfg.orient_confirm_ratio else "review"
            rot_fix[i] = fix
            what = "天地が逆" if fix == 180 else f"時計回りに {fix}° 回転が必要"
            issues.add("orientation", sev, [i], "天地・向きの誤り" if sev == "confirmed" else "天地・向きの誤りの疑い",
                       f"OCR 認識スコアの比較で、このページは{what}と判定しました"
                       f"(0°/90°/180°/270° のスコア {sc[0]}/{sc[90]}/{sc[180]}/{sc[270]}、基準 {base}°)。",
                       {"action": "rotate", "page": i, "angle": fix}, {"scores": sc})

    # ---- サイズ・向き ----
    sizes = Counter((round(min(p["width_mm"], p["height_mm"])), round(max(p["width_mm"], p["height_mm"]))) for p in pages)
    major = sizes.most_common(1)[0][0]
    stats["major_size_mm"] = list(major)
    orient = Counter(p["orientation"] for p in pages).most_common(1)[0][0]
    stats["major_orientation"] = orient
    tol = cfg.size_tolerance_mm
    major_rot = Counter(p["rotation_attr"] for p in pages).most_common(1)[0][0]
    for p in pages:
        s, l = min(p["width_mm"], p["height_mm"]), max(p["width_mm"], p["height_mm"])
        ds, dl = s - major[0], l - major[1]
        if abs(ds) > tol or abs(dl) > tol:
            spread = abs(p["width_mm"] - 2 * major[0]) <= 3 * tol and abs(p["height_mm"] - major[1]) <= 3 * tol
            if spread:
                issues.add("size", "review", [p["index"]], "見開き・折込の可能性があるサイズ",
                           f"{p['width_mm']}×{p['height_mm']}mm。基準 {major[0]}×{major[1]}mm の約2倍幅です。見開きの分割漏れか折込ページかを確認してください。",
                           {"action": "unify_size"})
            else:
                issues.add("size", "confirmed", [p["index"]], "ページサイズ不統一",
                           f"{p['width_mm']}×{p['height_mm']}mm(基準 {major[0]}×{major[1]}mm、差 {ds:+.1f}/{dl:+.1f}mm)。",
                           {"action": "unify_size"})
        if p["orientation"] != orient and p["orientation"] != "square" and orient != "square":
            issues.add("orientation", "confirmed", [p["index"]], "縦横方向の不整合",
                       f"このページは{'横長' if p['orientation'] == 'landscape' else '縦長'}ですが、多数派は"
                       f"{'横長' if orient == 'landscape' else '縦長'}です(回転属性 {p['rotation_attr']}°)。",
                       None if p["index"] in rot_fix else
                       {"action": "rotate", "page": p["index"], "angle": (major_rot - p["rotation_attr"]) % 360})
    rots = Counter(p["rotation_attr"] for p in pages)
    if len(rots) > 1:
        base = rots.most_common(1)[0][0]
        for p in pages:
            if p["rotation_attr"] != base:
                issues.add("orientation", "info", [p["index"]], "回転属性が他と異なる",
                           f"/Rotate={p['rotation_attr']}°(多数派 {base}°)。表示上の向きが正しければ問題ありません。")

    # ---- 白紙 ----
    arabic = pagenum.get("arabic", {})
    inferred = arabic.get("inferred", [None] * n)
    first_num = next((i + 1 for i, v in enumerate(inferred) if v is not None), None)
    blank_idx = [p["index"] for p in pages if p["is_blank"]]
    stats["blank_pages"] = blank_idx
    runs, cur = [], []
    for i in blank_idx:
        if cur and i == cur[-1] + 1:
            cur.append(i)
        else:
            if cur:
                runs.append(cur)
            cur = [i]
    if cur:
        runs.append(cur)
    extra_ranges = [set(f["pages"]) for f in arabic.get("findings", []) if f["type"] == "extra"]
    for run in runs:
        if len(run) >= cfg.blank_run_review:
            issues.add("blank", "review", run, f"白紙の連続({len(run)} ページ)",
                       f"PDF {run[0]}〜{run[-1]} ページが連続して白紙です。スキャン時の空送り・重複の可能性があります。",
                       {"action": "delete", "pages": run})
            continue
        for i in run:
            if any(i in r for r in extra_ranges):
                issues.add("blank", "review", [i], "白紙(余分なページの可能性)",
                           "ノンブルの連続性から見て余分なページが含まれる区間にある白紙です。",
                           {"action": "delete", "page": i})
            elif first_num is None or i < first_num:
                issues.add("blank", "info", [i], "前付・扉周辺の白紙", "本文開始前の白紙です。見返し・扉裏などの意図的な白紙と推定されます。")
            elif i == n:
                issues.add("blank", "info", [i], "巻末の白紙", "最終ページの白紙です。奥付後の白紙などと推定されます。")
            elif inferred[i - 1] is not None:
                issues.add("blank", "info", [i], "章間の白紙(ノンブル連続)",
                           f"ノンブルの連続性と整合しています(推定 p.{inferred[i - 1]})。章末・扉裏の白紙と推定されます。")
            else:
                issues.add("blank", "review", [i], "白紙(位置づけ不明)",
                           "前後のノンブルから位置づけを判断できない白紙です。意図的な白紙か、スキャンミスかを確認してください。")

    # ---- 重複・類似 ----
    for pr in sim_pairs:
        a, b = pr["pages"]
        ev = {k: pr[k] for k in ("hamming", "image_corr", "text_sim")}
        if pr["kind"] == "duplicate":
            adj = b - a == 1
            issues.add("duplicate", "confirmed", [a, b], "重複ページ" + ("(連続)" if adj else ""),
                       f"PDF {a} ページと {b} ページが同一内容と判定されました"
                       f"(テキスト一致度 {pr['text_sim'] if pr['text_sim'] is not None else '-'}、画像相関 {pr['image_corr']})。",
                       {"action": "delete", "page": b}, ev)
        else:
            issues.add("similar", "review", [a, b], "類似ページ",
                       f"PDF {a} ページと {b} ページの内容が類似しています(テキスト一致度 "
                       f"{pr['text_sim'] if pr['text_sim'] is not None else '-'}、画像相関 {pr['image_corr']})。再スキャン時の取り違えや部分重複を確認してください。",
                       None, ev)

    # ---- ノンブル(欠落・順序) ----
    dup_pairs = [pr["pages"] for pr in sim_pairs if pr["kind"] == "duplicate"]
    for kind, series in pagenum.items():
        prefix = "前付(ローマ数字)の" if kind == "roman" else ""
        for f in series["findings"]:
            cat = {"missing": "missing", "order": "order"}.get(f["type"], "pagenum")
            sev, detail = f["severity"], f["detail"]
            if f["type"] == "extra":
                lo, hi = min(f["pages"]), max(f["pages"])
                explained = [pr for pr in dup_pairs if lo <= pr[1] <= hi]
                if len(explained) >= int(f["title"].split("(")[1].split(" ")[0]):
                    sev = "info"
                    detail += " → 重複ページ(" + "、".join(f"PDF {a}/{b}" for a, b in explained) + ")で説明できます。"
            issues.add(cat, sev, f["pages"], prefix + f["title"], detail, f.get("suggestion"))
    det = arabic.get("detected", 0)
    stats["pagenum_detected"] = det
    if n >= 10 and det < n * 0.3:
        issues.add("pagenum", "review", [], "ノンブルの検出が少ない",
                   f"印刷頁番号を検出できたのは {det}/{n} ページです。欠落・順序の判定根拠が不十分なため、目視確認を併用してください。"
                   "(ノンブルが上下端以外にある、装飾書体、漢数字などの場合に起こります)")

    # ---- OCR テキスト ----
    content = [p for p in pages if not p["is_blank"]]
    with_text = [p for p in content if p["text_chars"] > 0]
    stats["ocr_pages"] = len(with_text)
    if content and not with_text:
        issues.add("ocr_none", "confirmed", [], "文書全体に OCR テキストがない",
                   "どのページにもテキスト層がありません。検索・コピーができないため、OCR 処理を実施してください。")
    else:
        med_chars = _median([p["text_chars"] for p in with_text])
        med_ink = _median([p["ink_ratio"] for p in content])
        stats["median_chars"] = med_chars
        for p in content:
            if p["text_chars"] == 0:
                sev = "confirmed" if p["ink_ratio"] >= 0.3 * (med_ink or 0) else "review"
                issues.add("ocr_none", sev, [p["index"]], "OCR テキストなし",
                           "内容があるページですがテキスト層がありません。" + ("" if sev == "confirmed" else "図版・写真のみのページであれば問題ありません。"))
            elif med_chars and p["text_chars"] < max(cfg.low_ocr_min_chars, cfg.low_ocr_ratio * med_chars):
                dense = p["ink_ratio"] >= 0.6 * (med_ink or 0)
                if dense:
                    issues.add("ocr_low", "review", [p["index"]], "OCR 結果が極端に少ない",
                               f"文字数 {p['text_chars']}(本文ページ中央値 {med_chars:.0f})。他ページ並みの印字量があるのに文字数が少なく、認識漏れの可能性があります。")
                else:
                    issues.add("ocr_low", "info", [p["index"]], "文字数が少ないページ",
                               f"文字数 {p['text_chars']}。扉・図版・章見出しページと推定されます。")

    # ---- 解像度 ----
    dpis = [p["dpi"] for p in pages if p.get("dpi")]
    med_dpi = _median(dpis)
    stats["median_dpi"] = med_dpi
    for p in pages:
        d = p.get("dpi")
        if not d:
            continue
        if d < cfg.min_dpi * 0.97:
            issues.add("resolution", "confirmed", [p["index"]], "解像度不足",
                       f"実効解像度 {d:.0f}dpi(要件 {cfg.min_dpi}dpi)。", {"action": "rescan", "page": p["index"]})
        elif med_dpi and d < med_dpi * cfg.dpi_variation_ratio:
            issues.add("resolution", "review", [p["index"]], "解像度が他ページより低い",
                       f"実効解像度 {d:.0f}dpi(中央値 {med_dpi:.0f}dpi)。")
    if not dpis:
        issues.add("resolution", "info", [], "画像を含まない PDF",
                   "スキャン画像が埋め込まれていないため、解像度は判定していません。")

    # ---- 傾き ----
    for p in pages:
        sk, conf = p.get("skew_deg"), p.get("skew_conf")
        if sk is None:
            continue
        a = abs(sk)
        if a >= cfg.skew_confirm_deg and conf and conf >= 1.5:
            issues.add("skew", "confirmed", [p["index"]], "傾き", f"約 {sk:+.1f}°(推定信頼度 {conf})。",
                       {"action": "rescan", "page": p["index"]})
        elif a >= cfg.skew_review_deg and conf and conf >= 1.2:
            issues.add("skew", "review", [p["index"]], "傾きの疑い", f"約 {sk:+.1f}°(推定信頼度 {conf})。図版ページでは誤推定があります。")

    # ---- 余白 ----
    med_ink_all = _median([p["ink_ratio"] for p in pages if not p["is_blank"]]) or 0
    for parity in (0, 1):
        group = [p for p in pages if p.get("margins") and p["index"] % 2 == parity]
        if len(group) < 5:
            continue
        body = [p for p in group if p["ink_ratio"] >= 0.5 * med_ink_all] or group
        med = {k: _median([p["margins"][k] for p in body]) for k in ("left", "right", "top", "bottom")}
        for p in group:
            m = p["margins"]
            near = [k for k in ("left", "right", "top", "bottom") if m[k] < cfg.edge_margin_ratio]
            if any(r["touches_edge"] for r in p.get("black_regions", [])):
                continue  # 端部の黒い領域として別途報告する(余白の計測値が信頼できない)
            if near:
                jp = {"left": "左", "right": "右", "top": "上", "bottom": "下"}
                issues.add("margin", "review", [p["index"]], "内容が端に接している",
                           f"{'・'.join(jp[k] for k in near)}端まで内容があります。文字切れ・トリミング過多・ノド側の写り込みを確認してください。",
                           {"action": "rescan", "page": p["index"]})
                continue
            dev = [k for k in med if abs(m[k] - med[k]) > cfg.margin_deviation]
            if dev:
                jp = {"left": "左", "right": "右", "top": "上", "bottom": "下"}
                desc = "、".join(f"{jp[k]} {m[k] * 100:.1f}%(中央値 {med[k] * 100:.1f}%)" for k in dev)
                sparse = p["ink_ratio"] < 0.5 * med_ink_all
                if sparse:
                    issues.add("margin", "info", [p["index"]], "余白が本文ページと異なる(扉・図版等)",
                               desc + "。印字量が少ないため、扉・章扉・目次などのレイアウト差と推定されます。")
                else:
                    issues.add("margin", "review", [p["index"]], "余白が他ページと大きく異なる",
                               desc + "。位置ずれ・トリミング不良・天地逆の可能性があります。")

    # ---- 黒い領域 ----
    for p in pages:
        for r in p.get("black_regions", []):
            where = "端部" if r["touches_edge"] else "内部"
            issues.add("black", "review", [p["index"]], f"大きな黒い領域({where})",
                       f"面積比 {r['area_ratio'] * 100:.1f}%。"
                       + ("スキャナの影・指・背景の写り込みの可能性があります。" if r["touches_edge"]
                          else "写真・黒ベタ図版であれば問題ありません。"),
                       None, {"bbox": r["bbox"]})
            break

    order = {"confirmed": 0, "review": 1, "info": 2}
    issues.sort(key=lambda x: (order[x["severity"]], min(x["pages"]) if x["pages"] else 0))
    for k, it in enumerate(issues, 1):
        it["id"] = f"I{k:04d}"
    return issues, stats
