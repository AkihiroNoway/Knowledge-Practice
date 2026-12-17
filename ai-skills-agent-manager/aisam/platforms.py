"""プラットフォーム仕様(設定ファイル)の読み込みと妥当性確認。

仕様はコードに埋め込まず config/platforms/*.json に分離する。
各ルールは根拠(sources の id)と確認状態(verified / unverified)を持つ。
unverified のルールに違反しても「エラー」にはせず「未確認」として報告する。
"""

from __future__ import annotations

import json
import os
import re
from datetime import date

ENTRY_BY_KIND = {
    "skill": "SKILL.md",
    "agent": "AGENT.md",
    "instruction": "INSTRUCTIONS.md",
    "prompt": "PROMPT.md",
}
KIND_LABELS = {"skill": "スキル", "agent": "エージェント", "instruction": "カスタム指示", "prompt": "プロンプト"}

RULE_TYPES = {
    "required_file", "fm_present", "fm_required", "fm_recommended", "fm_max_length", "fm_pattern",
    "fm_forbidden_words", "fm_no_xml", "fm_matches_package_name", "fm_value_not_contains", "fm_any_of",
    "fm_enum_or_free", "body_max_lines", "body_max_chars", "reference_depth", "no_windows_paths",
    "single_file_only", "max_files",
}


def default_config_dir() -> str:
    return os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "config", "platforms")


def validate_profile(p: dict) -> list:
    """設定ファイルの不備を列挙する(根拠のないルールを検出する)。"""
    errs = []
    for key in ("id", "label", "kinds", "spec_checked_on", "sources", "rules", "export"):
        if key not in p:
            errs.append(f"必須項目 {key} がありません。")
    if errs:
        return errs
    if not re.fullmatch(r"[a-z0-9-]+", p["id"]):
        errs.append("id は小文字英数字とハイフンのみです。")
    try:
        date.fromisoformat(p["spec_checked_on"])
    except ValueError:
        errs.append("spec_checked_on は YYYY-MM-DD 形式です。")
    src_ids = set()
    for s in p["sources"]:
        if not s.get("id") or not s.get("url") or not s.get("checked_on"):
            errs.append("sources の各項目には id, url, checked_on が必要です。")
        src_ids.add(s.get("id"))
    for r in p["rules"]:
        rid = r.get("id", "?")
        if r.get("type") not in RULE_TYPES:
            errs.append(f"ルール {rid}: 未知の type {r.get('type')}")
        if r.get("source") not in src_ids:
            errs.append(f"ルール {rid}: 根拠 source '{r.get('source')}' が sources にありません。")
        if r.get("status") not in ("verified", "unverified"):
            errs.append(f"ルール {rid}: status は verified / unverified のいずれかです。")
        if r.get("severity") not in ("error", "warning", "info"):
            errs.append(f"ルール {rid}: severity が不正です。")
    for k in p["kinds"]:
        if k not in ENTRY_BY_KIND:
            errs.append(f"未知の種別 {k}")
    return errs


def load_profiles(config_dir: str | None = None) -> dict:
    config_dir = config_dir or default_config_dir()
    profiles = {}
    for fn in sorted(os.listdir(config_dir)):
        if not fn.endswith(".json"):
            continue
        with open(os.path.join(config_dir, fn), encoding="utf-8") as f:
            p = json.load(f)
        p["_config_errors"] = validate_profile(p)
        p["_file"] = fn
        profiles[p["id"]] = p
    return profiles


def entry_file_for(profile: dict, kind: str) -> str:
    e = profile.get("entry_file", "*")
    return ENTRY_BY_KIND.get(kind, "SKILL.md") if e == "*" else e


def staleness_days(profile: dict, today: date | None = None) -> int:
    today = today or date.today()
    return (today - date.fromisoformat(profile["spec_checked_on"])).days
