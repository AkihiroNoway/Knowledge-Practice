"""CLI と Web UI が共有する業務処理(検査の保存・修正プレビュー・修正適用)。"""
from __future__ import annotations

import json
import shutil
from datetime import datetime
from pathlib import Path

from .engine import inspect
from .fixer import apply_fixes, build_plan
from .ooxml import detect_kind
from .report import write_reports
from .rules import RuleSet
from .storage import Storage


def is_sample_name(name: str) -> bool:
    return Path(name).name.upper().startswith("SAMPLE_")


def run_and_store(st: Storage, src: Path, display_name: str, ruleset: RuleSet, ruleset_name: str,
                  visual: bool = True, is_sample: bool | None = None) -> dict:
    """原本の控えを保存して検査し、全形式のレポートを作成する。原本(src)は変更しない。"""
    rid, d = st.new_result_dir()
    safe = Path(display_name).name or "input"
    copy = d / "original" / safe
    shutil.copy2(src, copy)
    res = inspect(copy, ruleset, visual=visual, render_dir=d / "render", display_name=safe)
    res.is_sample = is_sample_name(safe) if is_sample is None else is_sample
    data = res.to_dict()
    data["id"] = rid
    write_reports(data, d / "reports", stem=Path(safe).stem + "_検査レポート", image_dir=d / "render")
    st.save_result(rid, data, {"id": rid, "source_name": safe, "ruleset": ruleset_name, "visual": visual,
                               "created": datetime.now().isoformat(timespec="seconds"), "fixed": []})
    return data


def report_path(st: Storage, rid: str, fmt: str) -> Path:
    d = st.result_dir(rid) / "reports"
    hits = list(d.glob(f"*.{fmt}"))
    if not hits:
        raise FileNotFoundError(fmt)
    return hits[0]


def fix_preview(st: Storage, rid: str, ruleset: RuleSet) -> dict:
    src = st.original_file(rid)
    if not detect_kind(src.name):
        raise ValueError("修正対象外のファイルです")
    plan = build_plan(src, ruleset)
    return {"id": rid, "file_name": src.name, "count": len(plan), "actions": [a.to_dict() for a in plan]}


def fix_apply(st: Storage, rid: str, ids: list[str], ruleset: RuleSet, visual: bool = False) -> dict:
    """承認済みの修正のみを別ファイルに出力し、修正後ファイルを再検査する。"""
    if not ids:
        raise ValueError("承認された修正がありません(修正項目を選択してください)")
    src = st.original_file(rid)
    d = st.result_dir(rid)
    out_dir = d / "fixed"
    res = apply_fixes(src, ids, out_dir=out_dir, ruleset=ruleset)
    after = inspect(res["output"], ruleset, visual=visual, render_dir=out_dir / ("render_" + Path(res["output"]).stem))
    before = st.load_result(rid)["summary"]
    res["before"] = before
    res["after"] = after.summary()
    res["output_name"] = Path(res["output"]).name
    res["created"] = datetime.now().isoformat(timespec="seconds")
    meta = st.load_meta(rid)
    meta.setdefault("fixed", []).append({k: res[k] for k in ("output_name", "applied_count", "before", "after", "created")})
    (d / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")
    after_data = after.to_dict()
    write_reports(after_data, out_dir / "reports", stem=Path(res["output"]).stem + "_検査レポート")
    return res
