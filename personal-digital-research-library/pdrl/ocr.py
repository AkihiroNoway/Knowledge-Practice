"""OCR処理 (任意機能)。

優先順位:
1. OCRmyPDF  : 原本を読み取り、データフォルダ内に「テキスト層付きの派生PDF」を新規作成する。
2. Tesseract + pypdfium2 : ページ画像を一時的に描画しテキストのみ取得して索引に格納する (PDFは作らない)。
どちらも無い場合は導入手順を案内する。いずれの方式でも原本ファイルは変更しない。
"""

from __future__ import annotations

import functools
import importlib.util
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Callable

from .textutil import normalize_text


class OcrUnavailable(RuntimeError):
    pass


def _tesseract_langs(tess: str) -> list[str]:
    try:
        out = subprocess.run([tess, "--list-langs"], capture_output=True, text=True, timeout=20)
        lines = (out.stdout or out.stderr).splitlines()
        return [l.strip() for l in lines[1:] if l.strip() and " " not in l.strip()]
    except Exception:
        return []


@functools.lru_cache(maxsize=1)
def _ocrmypdf_cmd() -> tuple[str, ...] | None:
    """実際に起動できる OCRmyPDF のコマンドを返す (同じPython環境のモジュールを優先)。"""
    cands: list[tuple[str, ...]] = []
    if importlib.util.find_spec("ocrmypdf") is not None:
        cands.append((sys.executable, "-m", "ocrmypdf"))
    exe = shutil.which("ocrmypdf")
    if exe:
        cands.append((exe,))
    for c in cands:
        try:
            r = subprocess.run([*c, "--version"], capture_output=True, text=True, timeout=60)
            if r.returncode == 0:
                return c
        except Exception:
            continue
    return None


def capabilities() -> dict:
    ocrmypdf = _ocrmypdf_cmd()
    tess = shutil.which("tesseract")
    try:
        import pypdfium2  # noqa: F401
        pdfium = True
    except Exception:
        pdfium = False
    langs = _tesseract_langs(tess) if tess else []
    if ocrmypdf and tess:
        mode = "ocrmypdf"
    elif tess and pdfium:
        mode = "tesseract"
    else:
        mode = None
    return {
        "available": mode is not None,
        "mode": mode,
        "ocrmypdf": bool(ocrmypdf),
        "tesseract": bool(tess),
        "pypdfium2": pdfium,
        "languages": langs,
        "japanese": "jpn" in langs,
        "help": (
            "OCRを利用するには Tesseract (日本語データ jpn を含む) と OCRmyPDF を導入してください。"
            "Windows: UB-Mannheim版Tesseractをインストールし 'pip install ocrmypdf'。"
            "macOS: 'brew install ocrmypdf tesseract-lang'。"
            "Ubuntu: 'sudo apt install ocrmypdf tesseract-ocr-jpn'。"
        ),
    }


def run_ocr(
    src: Path,
    out_dir: Path,
    out_name: str,
    language: str = "jpn+eng",
    progress: Callable[[int, int, str], None] | None = None,
    timeout: int = 60 * 60,
) -> tuple[Path | None, list[str] | None, str]:
    """OCRを実行し (派生PDFパス or None, ページテキスト or None, メッセージ) を返す。"""
    caps = capabilities()
    if not caps["available"]:
        raise OcrUnavailable(caps["help"])
    for lang in language.split("+"):
        if caps["languages"] and lang not in caps["languages"]:
            raise OcrUnavailable(f"Tesseractの言語データ '{lang}' が見つかりません。導入済み: {', '.join(caps['languages'])}")
    src = Path(src).resolve()
    out_dir = Path(out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    out = (out_dir / out_name).resolve()
    if out == src or out_dir not in out.parents:
        raise RuntimeError("出力先が不正です (原本の上書きは禁止)。")

    if caps["mode"] == "ocrmypdf":
        tmp = out.with_suffix(".tmp.pdf")
        cmd = [
            *_ocrmypdf_cmd(), "--skip-text", "-l", language, "--output-type", "pdf",
            "--optimize", "0", "--quiet", str(src), str(tmp),
        ]
        if progress:
            progress(0, 1, "OCRmyPDFを実行中")
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        # 終了コード 0=成功, 6=既にテキストあり (skip-text時は通常0)
        if r.returncode not in (0,) or not tmp.exists():
            if tmp.exists():
                tmp.unlink()
            raise RuntimeError(f"OCRmyPDFが失敗しました (コード {r.returncode}): {(r.stderr or '').strip()[-800:]}")
        os.replace(tmp, out)
        if progress:
            progress(1, 1, "完了")
        return out, None, f"OCRmyPDF ({language}) で派生PDFを作成しました"

    # Tesseract + pypdfium2 方式
    import pypdfium2 as pdfium

    texts: list[str] = []
    pdf = pdfium.PdfDocument(str(src))
    try:
        n = len(pdf)
        with tempfile.TemporaryDirectory() as td:
            for i in range(n):
                if progress:
                    progress(i, n, f"{i + 1}/{n} ページ")
                page = pdf[i]
                img = page.render(scale=300 / 72).to_pil()
                ip = Path(td) / f"p{i}.png"
                img.save(ip)
                r = subprocess.run(
                    [shutil.which("tesseract"), str(ip), "stdout", "-l", language],
                    capture_output=True, text=True, timeout=600,
                )
                texts.append(normalize_text(r.stdout or ""))
                ip.unlink(missing_ok=True)
    finally:
        pdf.close()
    if progress:
        progress(len(texts), len(texts), "完了")
    return None, texts, f"Tesseract ({language}) でテキストを抽出しました (派生PDFなし)"
