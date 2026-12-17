"""視覚検査(描画結果に基づく検査)。構造検査とは method="visual" で区別される。

描画は LibreOffice による互換描画であり、Office 本体での表示と差異がありうる。
"""
from __future__ import annotations

import re

from ..model import Location
from ..ooxml import NS
from ..rules import check

try:
    from PIL import Image
except ImportError:  # pragma: no cover
    Image = None


def _need(ctx):
    r = ctx.render
    return r is not None and r.status == "done"


def _bg_color(im):
    w, h = im.size
    pts = [im.getpixel((x, y)) for x, y in ((1, 1), (w - 2, 1), (1, h - 2), (w - 2, h - 2), (w // 2, 1), (w // 2, h - 2))]
    return max(set(pts), key=pts.count)


def _diff_mask(im, bg, thresh):
    """背景色と異なる画素を 1 とする 'L' 画像。"""
    from PIL import ImageChops
    bgim = Image.new("RGB", im.size, bg)
    d = ImageChops.difference(im, bgim).convert("L")
    return d.point(lambda v: 255 if v > thresh else 0)


def _font_names(ctx):
    return [f["name"] for f in ctx.render.fonts]


@check("visual.font_substitution", "pptx", {"expected": ["Meiryo UI", "Cascadia Code"]})
def pptx_font_sub(ctx, rule):
    """描画時に指定書体が使えず代替書体で描画されたか(描画環境の制約として報告)。"""
    yield from _font_sub(ctx, rule)


@check("visual.docx_font_substitution", "docx", {"expected": ["Meiryo UI", "Cascadia Code"]})
def docx_font_sub(ctx, rule):
    """描画時の代替書体(Word)。"""
    yield from _font_sub(ctx, rule)


def _font_sub(ctx, rule):
    if not _need(ctx) or not ctx.render.fonts:
        return
    used = _font_names(ctx)
    norm = lambda s: re.sub(r"[\s\-_]", "", s).lower()  # noqa: E731
    for exp in rule.p("expected"):
        if ctx.uses_font(exp) and not any(norm(exp) in norm(u) for u in used):
            yield rule.finding(Location(scope="render", part="render.pdf"),
                               f"描画環境に「{exp}」がなく、代替書体で描画されました",
                               f"PDF 内の書体: {', '.join(sorted(set(used)))[:200]}",
                               "文字幅が変わるため、はみ出し等の視覚検査結果は参考値です。最終確認は書体を導入した環境(PowerPoint/Word)で行ってください",
                               severity="info")


@check("visual.pptx_page_count", "pptx", {})
def pptx_page_count(ctx, rule):
    """描画ページ数とスライド数(非表示を除く)が一致するか。"""
    if not _need(ctx):
        return
    m = ctx.pptx
    visible = [s for s in m.slides if s.root.get("show") not in ("0", "false")]
    n = len(ctx.render.pages) or len(ctx.render.text_pages)
    if n and n != len(visible):
        yield rule.finding(Location(scope="render", part="render.pdf"), f"描画ページ数 {n} がスライド数 {len(visible)} と一致しません",
                           f"表示対象スライド {len(visible)} 枚/PDF {n} 頁", "破損・非対応要素がないか確認してください", severity="warning")


@check("visual.pptx_overflow", "pptx", {"pixel_threshold": 60, "pad_ratio": 0.006, "min_pixels": 25})
def pptx_overflow(ctx, rule):
    """描画画像で、どの図形領域にも属さない位置に描かれた文字・図形(はみ出し)を検出する。"""
    if not _need(ctx) or not ctx.render.pages or Image is None:
        return
    from PIL import ImageDraw
    m = ctx.pptx
    visible = [s for s in m.slides if s.root.get("show") not in ("0", "false")]
    for page_no, (pinfo, png) in enumerate(zip(visible, ctx.render.pages), 1):
        im = Image.open(png).convert("RGB")
        W, H = im.size
        sx, sy = W / m.slide_w, H / m.slide_h
        bg = _bg_color(im)
        mask = _diff_mask(im, bg, rule.p("pixel_threshold"))
        allow = Image.new("L", (W, H), 0)
        dr = ImageDraw.Draw(allow)
        pad = int(max(W, H) * rule.p("pad_ratio")) + 1
        shapes = list(m.shapes(pinfo))
        lay = m.layouts.get(pinfo.layout_part or "")
        mas = m.masters.get(pinfo.master_part or "")
        for tpl in (lay, mas):
            if tpl is not None:
                shapes += [s for s in m.shapes(tpl) if not s.is_placeholder or s.ph_type in ("sldNum", "dt", "ftr")]
        for s in shapes:
            if not s.has_xfrm:
                continue
            dr.rectangle([s.x * sx - pad, s.y * sy - pad, (s.x + s.w) * sx + pad, (s.y + s.h) * sy + pad], fill=255)
        from PIL import ImageChops
        stray = ImageChops.subtract(mask, allow)
        bbox = stray.getbbox()
        if not bbox:
            continue
        count = sum(stray.histogram()[1:])
        if count < rule.p("min_pixels"):
            continue
        # 最も近い図形(はみ出し元の推定)
        bx0, by0, bx1, by1 = bbox[0] / sx, bbox[1] / sy, bbox[2] / sx, bbox[3] / sy
        cands = [s for s in m.shapes(pinfo) if s.has_xfrm and s.text.strip()]
        # はみ出し元の推定: 横方向の重なりが最大で、上端がはみ出し領域より上にある図形
        near = max(cands, key=lambda s: (max(0, min(s.x + s.w, bx1) - max(s.x, bx0)) * (1 if s.y <= by1 else 0.1),
                                          -_dist(s, (bx0 + bx1) / 2, (by0 + by1) / 2)), default=None)
        yield rule.finding(Location(part=pinfo.part, slide=pinfo.slide_no, page=page_no, scope="slide",
                                    shape=m.shape_label(near.el) if near is not None else ""),
                           "描画結果で、図形の枠外に文字・図形が描かれています(はみ出し・文字切れ)",
                           f"枠外画素 {count} px/範囲 x={bbox[0] / sx / 12700:.0f}～{bbox[2] / sx / 12700:.0f}pt, "
                           f"y={bbox[1] / sy / 12700:.0f}～{bbox[3] / sy / 12700:.0f}pt/描画 {W}×{H}px",
                           "文字量を減らす・図形を拡大する・スライドを分割してください(代替書体での描画の場合は実機で再確認)",
                           severity="warning")


def _dist(s, x, y):
    dx = max(s.x - x, 0, x - (s.x + s.w))
    dy = max(s.y - y, 0, y - (s.y + s.h))
    return dx * dx + dy * dy


@check("visual.blank_page", "docx", {"min_ink_ratio": 0.0005})
def blank_page(ctx, rule):
    """描画結果の白紙ページ(空段落・改ページの重複等が原因)を検出する。"""
    if not _need(ctx) or not ctx.render.pages or Image is None:
        return
    for i, png in enumerate(ctx.render.pages, 1):
        im = Image.open(png).convert("L")
        dark = sum(im.histogram()[:200])
        ratio = dark / (im.size[0] * im.size[1])
        if ratio < rule.p("min_ink_ratio"):
            yield rule.finding(Location(page=i, scope="render", part="render.pdf"), f"描画 {i} 頁が白紙です",
                               f"描画画素率 {ratio * 100:.3f}%(閾値 {rule.p('min_ink_ratio') * 100:.3f}%)",
                               "連続する改ページ・空段落・セクション区切りを確認してください", severity="warning")


@check("visual.docx_margin_overflow", "docx", {"pixel_threshold": 80, "tolerance_pt": 4.0})
def docx_margin_overflow(ctx, rule):
    """描画結果で、左右の余白(本文領域外)に描かれた要素(表・図のはみ出し)を検出する。"""
    if not _need(ctx) or not ctx.render.pages or Image is None:
        return
    m = ctx.docx
    sect = m.body.find("w:sectPr", NS) if m.body is not None else None
    if sect is None:
        return
    pgsz = sect.find("w:pgSz", NS)
    pgmar = sect.find("w:pgMar", NS)
    if pgsz is None or pgmar is None:
        return
    w_ = "{%s}" % NS["w"]
    pw = int(pgsz.get(w_ + "w")) / 20
    left = int(pgmar.get(w_ + "left", "1440")) / 20
    right = int(pgmar.get(w_ + "right", "1440")) / 20
    tol = rule.p("tolerance_pt")
    for i, png in enumerate(ctx.render.pages, 1):
        im = Image.open(png).convert("RGB")
        W, H = im.size
        k = W / pw
        mask = _diff_mask(im, (255, 255, 255), rule.p("pixel_threshold"))
        lband = mask.crop((0, 0, max(1, int((left - tol) * k)), H)).getbbox()
        rband = mask.crop((min(W - 1, int((pw - right + tol) * k)), 0, W, H)).getbbox()
        sides = [n for n, b in (("左", lband), ("右", rband)) if b]
        if sides:
            yield rule.finding(Location(page=i, scope="render", part="render.pdf"),
                               f"描画 {i} 頁で、本文領域の外({'・'.join(sides)}余白)に要素が描かれています",
                               f"用紙幅 {pw:g}pt/余白 左{left:g}pt 右{right:g}pt/許容 {tol:g}pt",
                               "表・図・長いURLやコードが本文幅を超えていないか確認し、幅を調整・折り返してください",
                               severity="warning")


@check("visual.xlsx_hash_display", "xlsx", {})
def xlsx_hash_display(ctx, rule):
    """描画(印刷)結果で、列幅不足による「####」表示を検出する。"""
    if not _need(ctx):
        return
    for i, txt in enumerate(ctx.render.text_pages, 1):
        hits = re.findall(r"(?<![#\w])#{3,}(?![#\w])", txt)
        if hits:
            yield rule.finding(Location(page=i, scope="render", part="render.pdf"),
                               f"描画 {i} 頁に列幅不足の「####」表示が {len(hits)} 箇所あります",
                               "PDF テキスト抽出で「###」以上の連続を検出", "列幅を広げるか、表示形式を見直してください",
                               severity="warning")


@check("visual.text_error_marks", "docx", {"patterns": [r"エラー[!!]\s*参照元が見つかりません", r"Error! Reference source not found",
                                                        r"エラー[!!]\s*ブックマークが", r"#REF!"]})
def text_error_marks(ctx, rule):
    """描画結果のテキストに、フィールド更新エラー等の表示が残っていないか。"""
    if not _need(ctx):
        return
    for i, txt in enumerate(ctx.render.text_pages, 1):
        for pat in rule.p("patterns"):
            if re.search(pat, txt):
                yield rule.finding(Location(page=i, scope="render", part="render.pdf"), f"描画 {i} 頁にエラー表示があります",
                                   f"パターン /{pat}/ に一致", "フィールドを更新(F9)し、参照先を修正してください", severity="error")
