"""描画(レンダリング)。LibreOffice で PDF 化し、pdftoppm でページ画像を得る。

原本は一時ディレクトリへコピーしてから変換する(原本の隣にロックファイル等を作らない)。
互換レンダラーによる描画であり、PowerPoint/Word/Excel 本体での表示を保証するものではない。
"""
from __future__ import annotations

import os
import re
import shutil
import subprocess
import tempfile
import time
from dataclasses import dataclass, field
from pathlib import Path


def find_soffice() -> str | None:
    for name in ("soffice", "libreoffice"):
        p = shutil.which(name)
        if p:
            return p
    for cand in (r"C:\Program Files\LibreOffice\program\soffice.exe",
                 r"C:\Program Files (x86)\LibreOffice\program\soffice.exe",
                 "/Applications/LibreOffice.app/Contents/MacOS/soffice"):
        if os.path.exists(cand):
            return cand
    return None


@dataclass
class RenderResult:
    status: str                      # done / skipped / failed
    reason: str = ""
    renderer: str = ""
    pdf: Path | None = None
    pages: list[Path] = field(default_factory=list)  # PNG
    dpi: int = 0
    page_sizes: list[tuple[int, int]] = field(default_factory=list)
    fonts: list[dict] = field(default_factory=list)
    text_pages: list[str] = field(default_factory=list)
    seconds: float = 0.0

    def to_dict(self, rel_to: Path | None = None) -> dict:
        def rp(p):
            if p is None:
                return None
            try:
                return str(p.relative_to(rel_to)) if rel_to else str(p)
            except ValueError:
                return str(p)
        return {"status": self.status, "reason": self.reason, "renderer": self.renderer,
                "pdf": rp(self.pdf), "pages": [rp(p) for p in self.pages], "page_count": len(self.text_pages) or len(self.pages),
                "dpi": self.dpi, "fonts": self.fonts, "seconds": round(self.seconds, 1)}


def render(src: Path, out_dir: Path, dpi: int = 60, timeout: int = 180) -> RenderResult:
    t0 = time.time()
    soffice = find_soffice()
    if not soffice:
        return RenderResult("skipped", "LibreOffice(soffice)が見つからないため描画検査を実施していません")
    out_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="dqi_render_") as tmp:
        tmp = Path(tmp)
        work = tmp / ("input" + src.suffix.lower())
        shutil.copy2(src, work)
        profile = tmp / "profile"
        cmd = [soffice, f"-env:UserInstallation={profile.as_uri()}", "--headless", "--norestore",
               "--convert-to", "pdf", "--outdir", str(tmp), str(work)]
        try:
            proc = subprocess.run(cmd, capture_output=True, timeout=timeout, text=True)
        except subprocess.TimeoutExpired:
            return RenderResult("failed", f"LibreOffice の変換が {timeout} 秒でタイムアウトしました", seconds=time.time() - t0)
        pdf_tmp = tmp / "input.pdf"
        if not pdf_tmp.exists():
            return RenderResult("failed", "PDF 変換に失敗しました: " + (proc.stderr or proc.stdout)[-300:], seconds=time.time() - t0)
        pdf = out_dir / "render.pdf"
        shutil.copy2(pdf_tmp, pdf)
    version = ""
    try:
        v = subprocess.run([soffice, "--version"], capture_output=True, text=True, timeout=60)
        version = v.stdout.strip().splitlines()[0] if v.stdout.strip() else ""
    except Exception:  # noqa: BLE001
        pass
    res = RenderResult("done", renderer=version or "LibreOffice", pdf=pdf, dpi=dpi)
    if shutil.which("pdftoppm"):
        subprocess.run(["pdftoppm", "-r", str(dpi), "-png", str(pdf), str(out_dir / "page")],
                       capture_output=True, timeout=timeout)
        pages = sorted(out_dir.glob("page-*.png"), key=lambda p: int(re.findall(r"(\d+)", p.stem)[-1]))
        res.pages = pages
    else:
        res.reason = "pdftoppm(poppler)がないためページ画像を生成していません(画像を使う検査は未実施)"
    if shutil.which("pdftotext"):
        try:
            txt = subprocess.run(["pdftotext", "-layout", str(pdf), "-"], capture_output=True, timeout=timeout).stdout
            res.text_pages = txt.decode("utf-8", "replace").split("\f")
            if res.text_pages and not res.text_pages[-1].strip():
                res.text_pages = res.text_pages[:-1]
        except Exception:  # noqa: BLE001
            pass
    if shutil.which("pdffonts"):
        try:
            out = subprocess.run(["pdffonts", str(pdf)], capture_output=True, timeout=60).stdout.decode("utf-8", "replace")
            for line in out.splitlines()[2:]:
                parts = line.split()
                if parts:
                    name = parts[0].split("+", 1)[-1]
                    res.fonts.append({"name": name, "raw": line.strip()})
        except Exception:  # noqa: BLE001
            pass
    res.seconds = time.time() - t0
    return res
