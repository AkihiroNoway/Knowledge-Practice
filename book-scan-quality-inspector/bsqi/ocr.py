"""Tesseract の薄いラッパー(外部コマンドを subprocess で呼ぶ。pytesseract 不要)。"""
from __future__ import annotations

import shutil
import subprocess

import os

import cv2
import numpy as np


def available(cmd: str = "tesseract") -> bool:
    return shutil.which(cmd) is not None


# 並列プロセスから呼ぶため、Tesseract 内部の OpenMP 多重スレッドを止める(過剰並列で数十倍遅くなる)
_ENV = dict(os.environ, OMP_THREAD_LIMIT="1")


def _png(img: np.ndarray) -> bytes:
    ok, buf = cv2.imencode(".png", img)
    if not ok:
        raise RuntimeError("PNG エンコードに失敗")
    return buf.tobytes()


def ocr_words(img: np.ndarray, cmd: str = "tesseract", lang: str = "eng", psm: int = 11,
              whitelist: str | None = None, dpi: int = 300, timeout: int = 60) -> list[dict]:
    """画像から単語と信頼度・位置を返す(TSV 出力を解析)。"""
    args = [cmd, "stdin", "stdout", "-l", lang, "--psm", str(psm), "--dpi", str(dpi)]
    if whitelist:
        args += ["-c", f"tessedit_char_whitelist={whitelist}"]
    args += ["tsv"]
    try:
        r = subprocess.run(args, input=_png(img), capture_output=True, timeout=timeout, env=_ENV)
    except (OSError, subprocess.TimeoutExpired):
        return []
    if r.returncode != 0:
        return []
    words = []
    lines = r.stdout.decode("utf-8", "replace").splitlines()
    for line in lines[1:]:
        cols = line.split("\t")
        if len(cols) < 12 or not cols[11].strip():
            continue
        try:
            conf = float(cols[10])
        except ValueError:
            continue
        words.append({
            "text": cols[11].strip(), "conf": conf,
            "left": int(cols[6]), "top": int(cols[7]), "width": int(cols[8]), "height": int(cols[9]),
        })
    return words


def languages(cmd: str = "tesseract") -> set[str]:
    try:
        r = subprocess.run([cmd, "--list-langs"], capture_output=True, timeout=30, env=_ENV)
    except (OSError, subprocess.TimeoutExpired):
        return set()
    out = (r.stdout + r.stderr).decode("utf-8", "replace").splitlines()
    return {line.strip() for line in out[1:] if line.strip() and " " not in line.strip()}


_ROTATIONS = {0: None, 90: cv2.ROTATE_90_CLOCKWISE, 180: cv2.ROTATE_180, 270: cv2.ROTATE_90_COUNTERCLOCKWISE}


def orientation_scores(gray: np.ndarray, cmd: str = "tesseract", lang: str = "jpn", dpi: int = 150) -> dict[int, float]:
    """画像を 0/90/180/270° 時計回りに回して OCR し、認識スコア(信頼度×文字数)を返す。

    正立した向きで最もスコアが高くなる。キーは「正立させるために必要な時計回り回転角」。
    """
    h, w = gray.shape
    if h >= w:
        crop = gray[int(h * 0.18):int(h * 0.62), int(w * 0.08):int(w * 0.92)]
    else:
        crop = gray[int(h * 0.08):int(h * 0.92), int(w * 0.18):int(w * 0.62)]
    scores = {}
    for ang, code in _ROTATIONS.items():
        im = crop if code is None else cv2.rotate(crop, code)
        words = ocr_words(im, cmd=cmd, lang=lang, psm=6, dpi=dpi)
        scores[ang] = round(sum(wd["conf"] * len(wd["text"]) for wd in words if wd["conf"] >= 50) / 100, 1)
    return scores
