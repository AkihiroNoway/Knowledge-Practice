"""描画検査: LibreOffice で PDF 化 -> PNG 化 -> 機械検出 -> コンタクトシート。

機械的に検出する範囲(これ以外は目視が必要):
  PPTX: 文字が所属する図形の枠をはみ出している / どの図形の枠にも入らない文字(枠外へのあふれ)
        / 異なる図形の文字どうしの重なり / 頁外にかかる文字 / PDF頁数と枠数の不一致
  DOCX: 章見出しが頁の先頭にあるか(改ページの実効確認)/ 本文領域の外にかかる文字 / 頁数
注意: 描画は代替フォント(config/fonts.conf)で行うため、PowerPoint/Word 実機の字幅・改行位置とは一致しない。
"""
from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

from . import ooxml_audit as OA

HERE = Path(__file__).resolve().parent.parent
FONTS_CONF = HERE / "config" / "fonts.conf"
EMU_PER_PT = 12700


def soffice_available():
    return shutil.which("soffice") or shutil.which("libreoffice")


def to_pdf(src, outdir, timeout=240):
    """LibreOffice で PDF 化。独立したユーザープロファイルで実行し、他の起動と競合させない。"""
    exe = soffice_available()
    if not exe:
        raise RuntimeError("LibreOffice(soffice)が見つかりません")
    outdir = Path(outdir); outdir.mkdir(parents=True, exist_ok=True)
    env = dict(os.environ)
    if FONTS_CONF.exists():
        env["FONTCONFIG_FILE"] = str(FONTS_CONF)
    with tempfile.TemporaryDirectory() as prof:
        cmd = [exe, f"-env:UserInstallation=file://{prof}", "--headless", "--convert-to", "pdf",
               "--outdir", str(outdir), str(src)]
        r = subprocess.run(cmd, env=env, capture_output=True, text=True, timeout=timeout)
    pdf = outdir / (Path(src).stem + ".pdf")
    if not pdf.exists():
        raise RuntimeError(f"PDF化に失敗しました: {r.stdout} {r.stderr}")
    return pdf


def rasterize(pdf, outdir, dpi=110, prefix="page"):
    import pymupdf
    outdir = Path(outdir); outdir.mkdir(parents=True, exist_ok=True)
    paths = []
    with pymupdf.open(pdf) as doc:
        for i, page in enumerate(doc, 1):
            pm = page.get_pixmap(dpi=dpi)
            p = outdir / f"{prefix}_{i:03d}.png"
            pm.save(str(p))
            paths.append(p)
    return paths


def _font(size):
    for f in ("/usr/share/fonts/opentype/ipafont-gothic/ipagp.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"):
        if os.path.exists(f):
            return ImageFont.truetype(f, size)
    return ImageFont.load_default()


def contact_sheet(pngs, out, cols=3, thumb_w=520, flagged=None, title=""):
    """全頁の一覧画像。検出のあった頁は赤枠(QA用の表示であり成果物ではない)。"""
    flagged = flagged or {}
    ims = [Image.open(p).convert("RGB") for p in pngs]
    if not ims:
        return None
    w0, h0 = ims[0].size
    th = int(thumb_w * h0 / w0)
    pad, lab = 16, 26
    rows = (len(ims) + cols - 1) // cols
    top = 44 if title else 0
    sheet = Image.new("RGB", (cols * (thumb_w + pad) + pad, top + rows * (th + lab + pad) + pad), "#FFFFFF")
    d = ImageDraw.Draw(sheet)
    if title:
        d.text((pad, 10), title, fill="#17365D", font=_font(22))
    for i, im in enumerate(ims):
        x = pad + (i % cols) * (thumb_w + pad)
        y = top + pad + (i // cols) * (th + lab + pad)
        sheet.paste(im.resize((thumb_w, th)), (x, y + lab))
        n = flagged.get(i + 1, 0)
        color = "#C00000" if n else "#7F7F7F"
        d.rectangle([x - 1, y + lab - 1, x + thumb_w, y + lab + th], outline=color, width=3 if n else 1)
        d.text((x, y + 2), f"p.{i + 1}" + (f"  検出 {n}件" if n else ""), fill=color, font=_font(18))
    sheet.save(out)
    return out


# ------------------------------------------------------------------ PPTX
def slide_text_boxes(pptx):
    """表示されるスライドごとの、文字を持つ図形の絶対座標(EMU)。
    非表示スライド(show="0")は PDF に出力されないので除外し、レイアウト・マスター上で描画される図形も含める。
    戻り値: [(スライド番号, [box...]), ...]"""
    pkg = OA.Package(pptx)
    a = OA.Auditor(pkg)
    a.structure()
    res = []

    def collect(part, boxes, layout_level=False):
        tree = pkg.xml(part).find("p:cSld/p:spTree", OA.NS)
        for el, chain in OA.iter_shapes(tree):
            if OA.etree.QName(el).localname not in ("sp", "graphicFrame"):
                continue
            if layout_level and OA.placeholder_key(el) is not None:
                continue   # レイアウト・マスターのプレースホルダーは描画されない
            txt = OA.shape_text(el).strip()
            b = OA.abs_box(el, chain)
            if b is None and OA.placeholder_key(el) is not None:
                # 位置を持たないプレースホルダーはレイアウト/マスターの位置を継承する
                for _, ph in a.find_inherited_ph(part, OA.placeholder_key(el)):
                    b = OA.xfrm_box(ph)
                    if b:
                        break
            is_frame = OA.etree.QName(el).localname == "graphicFrame"   # グラフ・SmartArt は文字が別パーツにある
            if (txt or is_frame) and b:
                boxes.append(dict(name=OA.shape_name(el), box=b, text=txt[:30], full=txt))

    for no, s in enumerate(a.slides, 1):
        root = pkg.xml(s)
        if root.get("show", "1") in ("0", "false"):
            continue
        boxes = []
        collect(s, boxes)
        lay, mas, _ = a.chain[s]
        if root.get("showMasterSp", "1") != "0":
            if lay:
                collect(lay, boxes, True)
            if mas and pkg.xml(lay).get("showMasterSp", "1") != "0":
                collect(mas, boxes, True)
        res.append((no, boxes))
    return res, (a.slide_w, a.slide_h)


def _inter(a, b):
    ix = min(a[2], b[2]) - max(a[0], b[0])
    iy = min(a[3], b[3]) - max(a[1], b[1])
    return max(ix, 0) * max(iy, 0)


def check_pptx_render(pptx, pdf, tol=3.0):
    import pymupdf
    boxes_per_slide, (sw, sh) = slide_text_boxes(pptx)
    findings = []
    with pymupdf.open(pdf) as doc:
        if doc.page_count != len(boxes_per_slide):
            findings.append(dict(page=None, kind="頁数不一致", detail=f"PDF {doc.page_count}頁 / 表示スライド {len(boxes_per_slide)}枚"))
        for pno, page in enumerate(doc, 1):
            if pno > len(boxes_per_slide):
                break
            pw, ph = page.rect.width, page.rect.height
            scale = pw / (sw / EMU_PER_PT)
            boxes = []
            slide_no, slide_boxes = boxes_per_slide[pno - 1]
            for b in slide_boxes:
                x, y, w, h = [v / EMU_PER_PT * scale for v in b["box"]]
                boxes.append(dict(b, r=(x, y, x + w, y + h)))
            words = [w for w in page.get_text("words") if w[4].strip()]
            owner = []
            for w in words:
                cx, cy = (w[0] + w[2]) / 2, (w[1] + w[3]) / 2
                cands = [b for b in boxes if b["r"][0] - tol <= cx <= b["r"][2] + tol and b["r"][1] - tol <= cy <= b["r"][3] + tol]
                # 文字列が一致する図形を優先し、次に小さい図形を優先(重なった枠の帰属を誤らないため)
                wt = w[4].strip()
                cands.sort(key=lambda b: (0 if wt and wt in b["full"].replace(" ", "") + b["full"] else 1,
                                          (b["r"][2] - b["r"][0]) * (b["r"][3] - b["r"][1])))
                own = cands[0] if cands else None
                owner.append(own)
                if w[0] < -0.5 or w[1] < -0.5 or w[2] > pw + 0.5 or w[3] > ph + 0.5:
                    findings.append(dict(page=pno, kind="頁外", detail=f"「{w[4][:20]}」が頁の外にかかる"))
                if own is None:
                    findings.append(dict(page=pno, kind="はみ出し", detail=f"「{w[4][:20]}」がどの図形の枠にも収まっていない(枠外へのあふれ)"))
                    continue
                r = own["r"]
                over = max(r[0] - w[0], w[2] - r[2], r[1] - w[1], w[3] - r[3])
                if over > tol:
                    findings.append(dict(page=pno, kind="はみ出し",
                                         detail=f"{own['name']} の文字「{w[4][:20]}」が枠を {over:.1f}pt 超える"))
            for i in range(len(words)):
                for j in range(i + 1, len(words)):
                    if owner[i] is owner[j]:
                        continue
                    a, b = words[i][:4], words[j][:4]
                    inter = _inter(a, b)
                    if inter <= 0:
                        continue
                    small = min((a[2] - a[0]) * (a[3] - a[1]), (b[2] - b[0]) * (b[3] - b[1])) or 1
                    if inter / small > 0.15:
                        findings.append(dict(page=pno, kind="重なり",
                                             detail=f"「{words[i][4][:15]}」と「{words[j][4][:15]}」が重なる"))
            for f in findings:
                if f.get("page") == pno:
                    f["slide"] = slide_no
    return findings


# ------------------------------------------------------------------ DOCX
def check_docx_render(pdf, chapter_titles, margin_pt=(62.0, 56.0)):
    """chapter_titles: 章見出しの文字列。各章見出しが頁の最初の文字列であることを確認する。"""
    import pymupdf
    findings = []
    chapter_pages = {}
    seen = {}
    with pymupdf.open(pdf) as doc:
        pages = doc.page_count
        for pno, page in enumerate(doc, 1):
            pw, ph = page.rect.width, page.rect.height
            blocks = [b for b in page.get_text("blocks") if b[4].strip()]
            body = [b for b in blocks if b[1] < ph - 50]   # フッター(頁番号)を除外
            body.sort(key=lambda b: (b[1], b[0]))
            first = body[0][4].strip().replace("\n", "").replace(" ", "") if body else ""
            page_text = "".join(b[4] for b in body).replace(" ", "").replace("\n", "")
            for t in chapter_titles:
                key = t.replace(" ", "")
                if key in page_text:
                    seen.setdefault(t, []).append(pno)
                    if first.startswith(key[:12]) and t not in chapter_pages:
                        chapter_pages[t] = pno
            for w in page.get_text("words"):
                if w[2] > pw - margin_pt[0] + 6 or w[0] < margin_pt[0] - 6:
                    findings.append(dict(page=pno, kind="余白はみ出し", detail=f"「{w[4][:20]}」が左右の本文領域外"))
                    break
    for t in chapter_titles:
        if t not in chapter_pages:
            where = seen.get(t)
            findings.append(dict(page=where[-1] if where else None, kind="改ページ",
                                 detail=f"章見出し「{t}」が頁の先頭にない" if where else f"章見出し「{t}」がPDF内に見つからない"))
    return findings, pages, chapter_pages


def run_render(src, outdir, kind, chapter_titles=None, title=""):
    outdir = Path(outdir)
    pdf = to_pdf(src, outdir)
    pngs = rasterize(pdf, outdir / f"png_{kind}", prefix=kind)
    if kind == "pptx":
        findings = check_pptx_render(src, pdf)
        pages = len(pngs)
        extra = {}
    else:
        findings, pages, chapter_pages = check_docx_render(pdf, chapter_titles or [])
        extra = dict(chapter_pages=chapter_pages)
    flagged = {}
    for f in findings:
        if f.get("page"):
            flagged[f["page"]] = flagged.get(f["page"], 0) + 1
    sheet = contact_sheet(pngs, outdir / f"{Path(src).stem}_一覧.png", cols=3 if kind == "pptx" else 4,
                          thumb_w=520 if kind == "pptx" else 360, flagged=flagged, title=title)
    return dict(pdf=str(pdf), pages=pages, pngs=[str(p) for p in pngs], contact_sheet=str(sheet),
                findings=findings, **extra)
