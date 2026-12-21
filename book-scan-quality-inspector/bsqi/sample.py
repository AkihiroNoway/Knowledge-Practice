"""動作確認用の「スキャン風」サンプル PDF を生成する(既知の不備を意図的に含む)。

構成(A5、300dpi の画像ページ + 透明テキスト層 = OCR 済み PDF を模擬)
  扉 / 白紙(扉裏) / 目次 i, ii / 本文 p.1〜p.40(章扉・章末白紙を含む)
仕込む不備は INJECTED に列挙し、テストで検出できるかを確認する。
"""
from __future__ import annotations

import random
from pathlib import Path

import cv2
import numpy as np
import pymupdf

A5 = (148 * 72 / 25.4, 210 * 72 / 25.4)
FONT_CANDIDATES = [
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc",
    "C:/Windows/Fonts/meiryo.ttc",
    "/System/Library/Fonts/ヒラギノ角ゴシック W3.ttc",
]
WORDS = ("情報 技術 構造 原理 設計 検証 教育 研修 演習 手順 品質 管理 分析 計測 改善 実装 仕様 要件 評価 記録 "
         "書籍 頁 画像 解像度 文字 認識 余白 傾き 順序 欠落 重複 確認 判定 基準 方法 結果 考察 応用 理解 再現").split()

INJECTED = {
    "duplicate_of_p8": "p.8 を 2 回スキャン(連続重複)",
    "missing_p20": "p.20 を欠落",
    "swap_p24_p25": "p.24 と p.25 を入れ替え",
    "moved_p35": "p.35 を目次の後ろに誤挿入",
    "upside_down_p30": "p.30 を天地逆(テキスト層なし)",
    "landscape_p33": "p.33 を横向き(/Rotate 90)",
    "size_p16": "p.16 のページサイズを 152×214mm",
    "skew_p18": "p.18 を 3° 傾ける",
    "black_p22": "p.22 の端に黒い影",
    "lowdpi_p28": "p.28 を 150dpi",
    "no_ocr_p10": "p.10 のテキスト層なし",
    "low_ocr_p14": "p.14 のテキスト層を 1 行のみ",
}


def _font() -> str | None:
    for f in FONT_CANDIDATES:
        if Path(f).exists():
            return f
    return None


def _para(rng: random.Random, n: int) -> str:
    return "".join(rng.choice(WORDS) + rng.choice(["の", "を", "に", "と", "は", "が", "、", "。"]) for _ in range(n))


def _page_spec(kind: str, value: str | None, rng: random.Random) -> dict:
    lines = []
    if kind == "body":
        lines = [_para(rng, 9) for _ in range(rng.randint(18, 22))]
    elif kind == "toc":
        lines = ["目次"] + [f"第{k}章 {rng.choice(WORDS)}{rng.choice(WORDS)} ・・・・・ {k * 12 - 11}" for k in range(1, 8)]
    elif kind == "title":
        lines = ["書籍スキャン品質検査", "サンプル図書"]
    elif kind == "chapter":
        lines = [f"第{rng.randint(1, 3)}章", f"{rng.choice(WORDS)}と{rng.choice(WORDS)}"]
    return {"kind": kind, "lines": lines, "num": value}


def _draw_vector(spec: dict, size: tuple[float, float], font: str | None, with_num: bool = True) -> pymupdf.Document:
    d = pymupdf.open()
    p = d.new_page(width=size[0], height=size[1])
    kw = {"fontfile": font, "fontname": "jp"} if font else {"fontname": "japan"}
    W, H = size
    if spec["kind"] == "body":
        y = 62
        for line in spec["lines"]:
            p.insert_text((48, y), line, fontsize=9.5, **kw)
            y += 21
    elif spec["kind"] == "toc":
        y = 80
        for k, line in enumerate(spec["lines"]):
            p.insert_text((50, y), line, fontsize=14 if k == 0 else 10, **kw)
            y += 30
    elif spec["kind"] in ("title", "chapter"):
        y = H * 0.38
        for k, line in enumerate(spec["lines"]):
            p.insert_text((W * 0.22, y), line, fontsize=22 if k == 0 else 15, **kw)
            y += 40
    if spec["num"] and with_num:
        p.insert_text((W / 2 - 6, H - 28), spec["num"], fontsize=9, fontname="helv")
    return d


def _to_scan(d: pymupdf.Document, dpi: int, rng: random.Random, skew: float = 0, black: bool = False,
             upside_down: bool = False) -> bytes:
    pix = d[0].get_pixmap(dpi=dpi, colorspace=pymupdf.csGRAY)
    img = np.frombuffer(pix.samples, np.uint8).reshape(pix.h, pix.w).copy()
    img = (img.astype(np.int16) * 0.93 + 8).clip(0, 255).astype(np.uint8)  # 紙色
    noise = np.frombuffer(rng.randbytes(img.size), np.uint8).reshape(img.shape) % 9
    img = np.clip(img.astype(np.int16) - noise, 0, 255).astype(np.uint8)
    if skew:
        h, w = img.shape
        m = cv2.getRotationMatrix2D((w / 2, h / 2), skew, 1.0)
        img = cv2.warpAffine(img, m, (w, h), borderValue=245)
    if black:
        h, w = img.shape
        cv2.ellipse(img, (w - 10, int(h * 0.55)), (int(w * 0.12), int(h * 0.12)), 0, 0, 360, 20, -1)
    if upside_down:
        img = cv2.rotate(img, cv2.ROTATE_180)
    ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 70])
    return buf.tobytes()


def _make_page(out: pymupdf.Document, spec: dict, rng: random.Random, font: str | None, *,
               size=A5, dpi=300, skew=0.0, black=False, upside_down=False, text_layer="full",
               num_in_text=True, rotate_attr=0) -> None:
    vec = _draw_vector(spec, size, font)
    jpg = _to_scan(vec, dpi, rng, skew, black, upside_down)
    p = out.new_page(width=size[0], height=size[1])
    p.insert_image(p.rect, stream=jpg)
    if text_layer != "none":
        kw = {"fontfile": font, "fontname": "jp"} if font else {"fontname": "japan"}
        src = vec[0]
        for b in src.get_text("dict")["blocks"]:
            for ln in b.get("lines", []):
                for sp in ln["spans"]:
                    t = sp["text"]
                    is_num = spec["num"] and t.strip() == spec["num"]
                    if is_num and not num_in_text:
                        continue
                    p.insert_text(sp["origin"], t, fontsize=sp["size"], render_mode=3, **kw)
            if text_layer == "one_line":
                break
    if rotate_attr:
        p.set_rotation(rotate_attr)


def generate(path: str, seed: int = 7) -> dict:
    rng = random.Random(seed)
    font = _font()
    roman = ["i", "ii"]
    front = [_page_spec("title", None, rng), {"kind": "blank", "lines": [], "num": None},
             _page_spec("toc", roman[0], rng), _page_spec("toc", roman[1], rng)]
    body = {}
    for v in range(1, 41):
        if v in (1, 13, 27):
            body[v] = _page_spec("chapter", None, rng)     # 章扉(ノンブルなし)
        elif v in (12, 26):
            body[v] = {"kind": "blank", "lines": [], "num": None}  # 章末白紙
        else:
            body[v] = _page_spec("body", str(v), rng)

    # 物理ページ順を組み立て(不備の注入)
    order: list[tuple[str, object]] = [("f", 0), ("f", 1), ("f", 2), ("f", 3), ("b", 35)]
    for v in range(1, 41):
        if v in (20, 35):
            continue
        if v == 24:
            order += [("b", 25), ("b", 24)]
            continue
        if v == 25:
            continue
        order.append(("b", v))
        if v == 8:
            order.append(("dup", 8))

    doc = pymupdf.open()
    for kind, v in order:
        spec = front[v] if kind == "f" else body[v]
        opts = {}
        if kind == "b" or kind == "dup":
            if v == 30:
                opts.update(upside_down=True, text_layer="none")
            if v == 33:
                opts.update(rotate_attr=90)
            if v == 16:
                opts.update(size=(152 * 72 / 25.4, 214 * 72 / 25.4))
            if v == 18:
                opts.update(skew=3.0)
            if v == 22:
                opts.update(black=True)
            if v == 28:
                opts.update(dpi=150)
            if v == 10:
                opts.update(text_layer="none")
            if v == 14:
                opts.update(text_layer="one_line")
            if isinstance(v, int) and v >= 21:
                opts.update(num_in_text=False)   # 後半はノンブルをテキスト層に入れず Tesseract で読ませる
        _make_page(doc, spec, rng, font, **opts)  # 重複ページも同じ内容・別ノイズで再スキャンを模擬
    doc.set_metadata({"title": "BSQI サンプル図書", "creator": "bsqi sample"})
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    doc.save(path, garbage=3, deflate=True)
    return {"path": str(path), "pages": doc.page_count, "order": [f"{k}:{v}" for k, v in order], "injected": INJECTED}
