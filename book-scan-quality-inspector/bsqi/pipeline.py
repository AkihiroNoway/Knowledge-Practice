"""検査の全体手順: 計測 → 類似判定 → ノンブル解析 → 判定 → 報告書出力。"""
from __future__ import annotations

import datetime as _dt
import json
import time
from pathlib import Path

from . import __version__, ocr
from .analyze import analyze_document, orientation_check
from .config import Config
from .pagenum import analyze_pagenumbers
from .report import write_reports
from .rules import evaluate
from .similarity import find_similar


def inspect_pdf(pdf_path: str, out_dir: str, cfg: Config, expected_pages: int | None = None,
                progress=None) -> dict:
    t0 = time.time()
    out = Path(out_dir).resolve()
    out.mkdir(parents=True, exist_ok=True)
    tess = ocr.available(cfg.tesseract_cmd)
    if not tess:
        cfg.pagenum_ocr = False
        cfg.orient_check = False
    doc, pages = analyze_document(pdf_path, cfg, str(out / "pages"), progress)
    orient = orientation_check(pdf_path, pages, cfg) if cfg.orient_check else None
    sim = find_similar(pages, cfg)
    pn = analyze_pagenumbers(pages, cfg.anchor_min_run, cfg.roman_frontmatter)
    issues, stats = evaluate(doc, pages, pn, sim, cfg, expected_pages, orient)

    for p in pages:  # 報告書に不要な内部データを除去
        p.pop("_fine", None)
        p.pop("_dhash", None)
        p["text_excerpt"] = p.pop("text", "")[:300]
        i = p["index"] - 1
        a = pn["arabic"]["assigned"][i]
        p["pagenum"] = a["value"] if a else None
        p["pagenum_inferred"] = pn["arabic"]["inferred"][i]
        p["pagenum_status"] = pn["arabic"]["status"].get(str(p["index"]))
        if "roman" in pn and pn["roman"]["assigned"][i]:
            p["pagenum_roman"] = pn["roman"]["assigned"][i]["value"]

    result = {
        "schema": "bsqi-inspection/1",
        "tool_version": __version__,
        "inspected_at": _dt.datetime.now().astimezone().isoformat(timespec="seconds"),
        "elapsed_sec": round(time.time() - t0, 1),
        "tesseract": tess,
        "config": cfg.to_dict(),
        "document": doc,
        "stats": stats,
        "issues": issues,
        "pagenum": {k: {kk: vv for kk, vv in v.items() if kk != "assigned"} for k, v in pn.items()},
        "similar_pairs": sim,
        "orientation_check": orient,
        "pages": pages,
    }
    (out / "inspection.json").write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding="utf-8")
    write_reports(result, out)
    return result
