"""ページ単位の計測(並列実行)。

各ページを 1 回だけ描画し、そこから
  サイズ・向き / 埋め込み画像の実効解像度 / テキスト層 / 白紙度 / 余白 / 傾き /
  大きな黒い領域 / 類似判定用ハッシュ / 印刷頁番号(ノンブル)候補 / 天地(OSD)
を求める。判定(不備か否か)はここでは行わず rules.py に任せる。
"""
from __future__ import annotations

import hashlib
import os
import unicodedata
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import cv2
import numpy as np
import pymupdf

from . import ocr
from .config import Config
from .pagenum import parse_token

PT_PER_MM = 72 / 25.4

# ワーカープロセスごとに 1 回だけ文書を開く
_DOC: pymupdf.Document | None = None
_DOC_PATH: str | None = None


def sha256_file(path: str | os.PathLike) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _doc(path: str) -> pymupdf.Document:
    global _DOC, _DOC_PATH
    if _DOC is None or _DOC_PATH != path:
        _DOC = pymupdf.open(path)
        _DOC_PATH = path
    return _DOC


# ---------------------------------------------------------------- 画像特徴
def _ink_mask(gray: np.ndarray) -> np.ndarray:
    """背景(紙)より十分暗い画素を 1 とする。裏写り程度の薄い影は拾わない。"""
    g = cv2.medianBlur(gray, 3)
    bg = float(np.percentile(g, 95))
    thr = min(bg * 0.6, bg - 50)
    return (g < thr).astype(np.uint8)


def _black_regions(gray: np.ndarray, cfg: Config) -> tuple[list[dict], np.ndarray]:
    """大きく塗りつぶされた暗部(影・指・背景・黒ベタ)を検出。除外用マスクも返す。"""
    h, w = gray.shape
    dark = (gray < 70).astype(np.uint8)
    dark = cv2.morphologyEx(dark, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
    n, labels, stats, _ = cv2.connectedComponentsWithStats(dark, connectivity=8)
    regions, exclude = [], np.zeros_like(dark)
    total = h * w
    for i in range(1, n):
        x, y, bw, bh, area = stats[i]
        if area < cfg.black_area_ratio * total:
            continue
        solidity = area / float(bw * bh)
        if solidity < cfg.black_solidity:
            continue
        touches = x <= 1 or y <= 1 or x + bw >= w - 1 or y + bh >= h - 1
        regions.append({
            "bbox": [round(x / w, 4), round(y / h, 4), round((x + bw) / w, 4), round((y + bh) / h, 4)],
            "area_ratio": round(area / total, 4),
            "touches_edge": bool(touches),
        })
        if touches:
            exclude[labels == i] = 1
    return regions, exclude


def _margins(ink: np.ndarray) -> dict | None:
    h, w = ink.shape
    rows = ink.sum(axis=1)
    cols = ink.sum(axis=0)
    rmin = max(2, int(w * 0.002))
    cmin = max(2, int(h * 0.002))
    ry = np.where(rows >= rmin)[0]
    cx = np.where(cols >= cmin)[0]
    if len(ry) == 0 or len(cx) == 0:
        return None
    return {
        "left": round(cx[0] / w, 4), "right": round(1 - (cx[-1] + 1) / w, 4),
        "top": round(ry[0] / h, 4), "bottom": round(1 - (ry[-1] + 1) / h, 4),
    }


def _profile_score(ink: np.ndarray, angle: float) -> float:
    h, w = ink.shape
    m = cv2.getRotationMatrix2D((w / 2, h / 2), angle, 1.0)
    r = cv2.warpAffine(ink, m, (w, h), flags=cv2.INTER_NEAREST, borderValue=0)
    return float(max(np.var(r.sum(axis=1)), np.var(r.sum(axis=0))))


def _skew(ink: np.ndarray, search: float) -> tuple[float, float]:
    """投影プロファイル法で傾き角(度、反時計回りを正)と信頼度を推定。

    横書きは行方向、縦書きは列方向の投影分散が整列時に最大になることを利用する。
    """
    h, w = ink.shape
    scale = 700 / max(h, w)
    if scale < 1:
        ink = cv2.resize(ink, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
        ink = (ink > 0).astype(np.uint8)
    coarse = np.arange(-search, search + 1e-9, 0.5)
    scores = np.array([_profile_score(ink, a) for a in coarse])
    best = float(coarse[int(np.argmax(scores))])
    fine = np.arange(best - 0.5, best + 0.5 + 1e-9, 0.1)
    fscores = np.array([_profile_score(ink, a) for a in fine])
    best = float(fine[int(np.argmax(fscores))])
    base = float(np.median(scores)) or 1.0
    conf = float(fscores.max() / base)
    # 回転させて整列した角度 = 傾きの逆。表示上の傾きとして符号を反転
    return round(-best, 2), round(conf, 2)


def _dhash(gray: np.ndarray) -> str:
    small = cv2.resize(gray, (17, 16), interpolation=cv2.INTER_AREA).astype(np.int16)
    bits = (small[:, 1:] > small[:, :-1]).flatten()
    return np.packbits(bits).tobytes().hex()


def _fine_sig(ink: np.ndarray) -> bytes:
    """内容の外接矩形に合わせて正規化した 64x64 の濃度パターン(位置ずれに強い)。"""
    ys, xs = np.where(ink > 0)
    if len(xs) < 20:
        return bytes(64 * 64)
    crop = ink[ys.min():ys.max() + 1, xs.min():xs.max() + 1].astype(np.float32)
    sig = cv2.resize(crop, (64, 64), interpolation=cv2.INTER_AREA)
    return np.clip(sig * 255, 0, 255).astype(np.uint8).tobytes()


# ---------------------------------------------------------------- テキスト層
def _text_info(page: pymupdf.Page, band: float) -> tuple[str, list[dict]]:
    text = page.get_text("text") or ""
    cands = []
    W, H = page.rect.width, page.rect.height
    mat = page.rotation_matrix
    for w in page.get_text("words"):
        r = pymupdf.Rect(w[:4]) * mat  # 回転後(表示上)の座標
        cy = (r.y0 + r.y1) / 2
        pos = "top" if cy < H * band else "bottom" if cy > H * (1 - band) else None
        if pos is None:
            continue
        parsed = parse_token(w[4])
        if parsed is None:
            continue
        value, kind = parsed
        cands.append({"value": value, "kind": kind, "conf": 90.0, "source": "text", "pos": pos,
                      "x": round(((r.x0 + r.x1) / 2) / W, 3), "raw": w[4]})
    return text, cands


def _ocr_pagenum(gray150: np.ndarray, cfg: Config) -> list[dict]:
    h, w = gray150.shape
    bh = int(h * cfg.pagenum_band_ratio)
    out = []
    for pos, band in (("top", gray150[:bh]), ("bottom", gray150[h - bh:])):
        big = cv2.resize(band, None, fx=2, fy=2, interpolation=cv2.INTER_CUBIC)
        for wd in ocr.ocr_words(big, cmd=cfg.tesseract_cmd, lang="eng", psm=11,
                                whitelist="0123456789", dpi=cfg.render_dpi * 2):
            if wd["conf"] < cfg.pagenum_min_conf:
                continue
            parsed = parse_token(wd["text"])
            if parsed is None or parsed[1] != "arabic":
                continue
            cx = (wd["left"] + wd["width"] / 2) / big.shape[1]
            out.append({"value": parsed[0], "kind": "arabic", "conf": wd["conf"], "source": "ocr",
                        "pos": pos, "x": round(cx, 3), "raw": wd["text"]})
    return out


# ---------------------------------------------------------------- 1 ページ
def analyze_page(args: tuple) -> dict:
    path, pno, cfg_dict, asset_dir = args
    cfg = Config().update(cfg_dict)
    doc = _doc(path)
    page = doc[pno]
    rect = page.rect
    m: dict = {
        "index": pno + 1,
        "width_pt": round(rect.width, 2), "height_pt": round(rect.height, 2),
        "width_mm": round(rect.width / PT_PER_MM, 1), "height_mm": round(rect.height / PT_PER_MM, 1),
        "rotation_attr": page.rotation,
        "orientation": "landscape" if rect.width > rect.height * 1.02 else
                       "portrait" if rect.height > rect.width * 1.02 else "square",
    }

    # 埋め込み画像の実効解像度(表示寸法あたりの画素数)
    best = None
    for info in page.get_image_info():
        bb = pymupdf.Rect(info["bbox"])
        if bb.is_empty or bb.width < 5 or bb.height < 5:
            continue
        area = bb.width * bb.height
        dx = info["width"] / (bb.width / 72)
        dy = info["height"] / (bb.height / 72)
        if info.get("transform") and abs(info["transform"][1]) > abs(info["transform"][0]):
            dx, dy = info["height"] / (bb.width / 72), info["width"] / (bb.height / 72)
        if best is None or area > best[0]:
            best = (area, dx, dy, info["width"], info["height"])
    m["image_count"] = len(page.get_images())
    if best:
        m["dpi"] = round(min(best[1], best[2]), 1)
        m["dpi_xy"] = [round(best[1], 1), round(best[2], 1)]
        m["image_px"] = [best[3], best[4]]
        m["image_coverage"] = round(best[0] / (rect.width * rect.height), 3)
    else:
        m["dpi"] = None

    # テキスト層
    text, cands = _text_info(page, cfg.pagenum_band_ratio)
    norm = unicodedata.normalize("NFKC", text)
    chars = len("".join(norm.split()))
    m["text_chars"] = chars
    m["text"] = norm[:6000]

    # 描画(1 回)
    pix = page.get_pixmap(dpi=cfg.render_dpi, colorspace=pymupdf.csRGB, alpha=False)
    rgb = np.frombuffer(pix.samples, np.uint8).reshape(pix.h, pix.w, 3)
    bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
    gray150 = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    s = cfg.analysis_dpi / cfg.render_dpi
    gray = cv2.resize(gray150, (max(1, int(pix.w * s)), max(1, int(pix.h * s))), interpolation=cv2.INTER_AREA)

    # 画像の保存(サムネイル・拡大表示)
    Path(asset_dir).mkdir(parents=True, exist_ok=True)
    ps = min(1.0, cfg.preview_long_px / max(pix.w, pix.h))
    prev = cv2.resize(bgr, (int(pix.w * ps), int(pix.h * ps)), interpolation=cv2.INTER_AREA) if ps < 1 else bgr
    cv2.imwrite(str(Path(asset_dir) / f"p{pno + 1:04d}.jpg"), prev, [cv2.IMWRITE_JPEG_QUALITY, 78])
    ts = cfg.thumb_px / pix.w
    th = cv2.resize(bgr, (cfg.thumb_px, max(1, int(pix.h * ts))), interpolation=cv2.INTER_AREA)
    cv2.imwrite(str(Path(asset_dir) / f"t{pno + 1:04d}.jpg"), th, [cv2.IMWRITE_JPEG_QUALITY, 75])

    # 黒領域 → 白紙度・余白
    regions, exclude = _black_regions(gray, cfg)
    m["black_regions"] = regions
    ink = _ink_mask(gray)
    ink[exclude > 0] = 0
    m["ink_ratio"] = round(float(ink.mean()), 5)
    m["is_blank"] = bool(m["ink_ratio"] < cfg.blank_ink_ratio and chars <= cfg.blank_max_chars)
    m["margins"] = None if m["is_blank"] else _margins(ink)

    # 傾き
    if m["ink_ratio"] > 0.004:
        m["skew_deg"], m["skew_conf"] = _skew(ink, cfg.skew_search_deg)
    else:
        m["skew_deg"], m["skew_conf"] = None, None

    m["_dhash"] = _dhash(gray)
    m["_fine"] = _fine_sig(ink)

    # 頁番号候補
    if not cands and cfg.pagenum_ocr and not m["is_blank"] and ocr.available(cfg.tesseract_cmd):
        cands = _ocr_pagenum(gray150, cfg)
    m["pagenum_candidates"] = cands
    return m


def _orient_task(args: tuple) -> tuple[int, dict]:
    path, pno, cfg_dict, lang = args
    cfg = Config().update(cfg_dict)
    page = _doc(path)[pno]
    pix = page.get_pixmap(dpi=cfg.render_dpi, colorspace=pymupdf.csGRAY, alpha=False)
    g = np.frombuffer(pix.samples, np.uint8).reshape(pix.h, pix.w)
    return pno, ocr.orientation_scores(g, cfg.tesseract_cmd, lang, cfg.render_dpi)


def orientation_check(pdf_path: str, pages: list[dict], cfg: Config) -> dict:
    """天地・向きの判定。疑わしいページと、基準となる正常ページの両方で OCR スコアを比べる。

    縦書きの本などで「正常ページでも 0° が最良にならない」場合に備え、基準ページの最良角度を
    その本の正立角度(baseline)とし、それとの差で判定する。
    """
    langs = ocr.languages(cfg.tesseract_cmd)
    lang = cfg.orient_lang if all(x in langs for x in cfg.orient_lang.split("+")) else "eng"
    content = [p for p in pages if not p["is_blank"]]
    if not content:
        return {"lang": lang, "baseline": None, "checked": []}
    med = sorted(p["text_chars"] for p in content)[len(content) // 2]
    major_orient = max(("portrait", "landscape"), key=lambda o: sum(p["orientation"] == o for p in pages))
    major_rot = max({p["rotation_attr"] for p in pages}, key=lambda r: sum(p["rotation_attr"] == r for p in pages))
    sus = [p["index"] for p in content
           if p["text_chars"] < max(cfg.low_ocr_min_chars, cfg.low_ocr_ratio * med) and p["ink_ratio"] > 0.01
           or (p["orientation"] not in (major_orient, "square"))
           or p["rotation_attr"] != major_rot][:cfg.orient_check_max]
    normal = [p["index"] for p in content if p["text_chars"] >= med and p["index"] not in sus]
    refs = [normal[int(k * (len(normal) - 1) / 2)] for k in range(3)] if len(normal) >= 3 else normal
    todo = sorted(set(sus) | set(refs))
    if not sus:
        return {"lang": lang, "baseline": None, "checked": []}
    path = str(Path(pdf_path).resolve())
    tasks = [(path, i - 1, cfg.to_dict(), lang) for i in todo]
    res = {}
    with ProcessPoolExecutor(max_workers=min(cfg.resolved_workers(), len(tasks))) as ex:
        for pno, sc in ex.map(_orient_task, tasks):
            res[pno + 1] = sc
    best = {i: max(sc, key=sc.get) for i, sc in res.items()}
    ref_best = [best[i] for i in refs if res[i][best[i]] >= 20]
    baseline = max(set(ref_best), key=ref_best.count) if ref_best else 0
    for i in todo:
        pages[i - 1]["orient_scores"] = res[i]
        pages[i - 1]["orient_best"] = best[i]
    return {"lang": lang, "baseline": baseline, "references": refs, "checked": todo}


def analyze_document(pdf_path: str, cfg: Config, asset_dir: str, progress=None) -> tuple[dict, list[dict]]:
    path = str(Path(pdf_path).resolve())
    doc = pymupdf.open(path)
    info = {
        "path": path,
        "file_name": Path(path).name,
        "file_size": os.path.getsize(path),
        "sha256": sha256_file(path),
        "page_count": doc.page_count,
        "metadata": {k: v for k, v in (doc.metadata or {}).items() if v},
        "toc_entries": len(doc.get_toc()),
        "encrypted": doc.is_encrypted,
    }
    n = doc.page_count
    doc.close()
    tasks = [(path, i, cfg.to_dict(), asset_dir) for i in range(n)]
    pages: list[dict] = [None] * n  # type: ignore
    workers = min(cfg.resolved_workers(), max(1, n))
    if workers == 1:
        for i, t in enumerate(tasks):
            pages[i] = analyze_page(t)
            if progress:
                progress(i + 1, n)
    else:
        with ProcessPoolExecutor(max_workers=workers) as ex:
            for i, res in enumerate(ex.map(analyze_page, tasks, chunksize=4)):
                pages[i] = res
                if progress:
                    progress(i + 1, n)
    return info, pages
