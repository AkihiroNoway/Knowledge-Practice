"""検査ルール(YAML)の読み込み・検証・例外適用。

ルールは利用者が編集できる YAML で定義する。区分(category)は
required(必須)/ prohibited(禁止)/ recommended(推奨)の3種で、
例外(exception)は exceptions セクションで定義し、該当する検出を
「例外適用」として記録する(削除せず、根拠を残す)。
"""
from __future__ import annotations

import fnmatch
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

import yaml

from .model import CATEGORIES, SEVERITIES, Finding, Location

DEFAULT_SEVERITY = {"required": "error", "prohibited": "error", "recommended": "warning"}
VALID_TARGETS = ("pptx", "docx", "xlsx")

# check 名 → (関数, 既定パラメータ, 対象, 説明)
REGISTRY: dict[str, dict] = {}


def check(name: str, target: str, defaults: dict | None = None, doc: str = ""):
    def deco(fn: Callable):
        REGISTRY[name] = {"fn": fn, "defaults": defaults or {}, "target": target, "doc": doc or (fn.__doc__ or "").strip()}
        return fn
    return deco


class RuleError(Exception):
    pass


@dataclass
class Rule:
    id: str
    target: str
    check: str
    category: str
    severity: str
    title: str
    enabled: bool = True
    description: str = ""
    suggestion: str = ""
    params: dict = field(default_factory=dict)
    method: str = "structure"

    def p(self, key: str, default: Any = None) -> Any:
        if key in self.params:
            return self.params[key]
        d = REGISTRY.get(self.check, {}).get("defaults", {})
        return d.get(key, default)

    def finding(self, location: Location, message: str, evidence: str, suggestion: str | None = None,
                fixable: bool = False, severity: str | None = None) -> Finding:
        return Finding(rule_id=self.id, title=self.title, category=self.category,
                       severity=severity or self.severity, method=self.method, location=location,
                       message=message, evidence=evidence, suggestion=suggestion or self.suggestion,
                       fixable=fixable)


@dataclass
class ExceptionRule:
    id: str
    rules: list[str]
    reason: str
    files: list[str] = field(default_factory=lambda: ["*"])
    where: dict = field(default_factory=dict)

    def matches(self, f: Finding, file_name: str) -> bool:
        if not any(fnmatch.fnmatch(f.rule_id, pat) for pat in self.rules):
            return False
        if not any(fnmatch.fnmatch(file_name, pat) for pat in self.files):
            return False
        w = self.where or {}
        loc = f.location
        if "slide" in w:
            slides = w["slide"] if isinstance(w["slide"], list) else [w["slide"]]
            if loc.slide not in slides:
                return False
        if "paragraph" in w:
            paras = w["paragraph"] if isinstance(w["paragraph"], list) else [w["paragraph"]]
            if loc.paragraph not in paras:
                return False
        if "sheet" in w and loc.sheet != w["sheet"]:
            return False
        if "scope" in w and loc.scope != w["scope"]:
            return False
        for key, value in (("shape_regex", loc.shape), ("cell_regex", loc.cell), ("part_regex", loc.part),
                           ("text_regex", f.message + "\n" + f.evidence)):
            if key in w and not re.search(w[key], value or ""):
                return False
        return True


@dataclass
class RuleSet:
    name: str
    version: str
    description: str
    rules: list[Rule]
    exceptions: list[ExceptionRule]
    source: str = ""
    warnings: list[str] = field(default_factory=list)

    def for_target(self, target: str) -> list[Rule]:
        return [r for r in self.rules if r.target == target and r.enabled]

    def apply_exceptions(self, findings: list[Finding], file_name: str) -> None:
        for f in findings:
            for ex in self.exceptions:
                if ex.matches(f, file_name):
                    f.status = "excepted"
                    f.exception_id = ex.id
                    f.exception_reason = ex.reason
                    break


def _ensure_registry():
    # チェック関数を登録するためにモジュールを読み込む
    from .checks import docx_checks, pptx_checks, visual_checks, xlsx_checks  # noqa: F401


def parse_ruleset(text: str, source: str = "") -> RuleSet:
    """YAML テキストからルールセットを作る。不正があれば RuleError(全エラーを列挙)。"""
    _ensure_registry()
    try:
        data = yaml.safe_load(text)
    except yaml.YAMLError as e:
        raise RuleError(f"YAML構文エラー: {e}") from e
    if not isinstance(data, dict):
        raise RuleError("ルールファイルの最上位はマッピング(meta / rules / exceptions)である必要があります")
    errors: list[str] = []
    warnings: list[str] = []
    meta = data.get("meta") or {}
    if not isinstance(meta, dict):
        errors.append("meta はマッピングで指定してください")
        meta = {}
    raw_rules = data.get("rules") or []
    if not isinstance(raw_rules, list):
        raise RuleError("rules はリストで指定してください")
    rules: list[Rule] = []
    seen: set[str] = set()
    for i, rr in enumerate(raw_rules, 1):
        where = f"rules[{i}]"
        if not isinstance(rr, dict):
            errors.append(f"{where}: マッピングで指定してください")
            continue
        rid = str(rr.get("id", "")).strip()
        if not rid:
            errors.append(f"{where}: id は必須です")
            continue
        where = f"{where}({rid})"
        if rid in seen:
            errors.append(f"{where}: id が重複しています")
        seen.add(rid)
        chk = rr.get("check")
        if chk not in REGISTRY:
            errors.append(f"{where}: 未知の check '{chk}'。利用可能: {', '.join(sorted(REGISTRY))}")
            continue
        target = rr.get("target") or REGISTRY[chk]["target"]
        if target not in VALID_TARGETS or target != REGISTRY[chk]["target"]:
            errors.append(f"{where}: target '{target}' は check '{chk}' の対象({REGISTRY[chk]['target']})と一致しません")
        cat = rr.get("category")
        if cat not in ("required", "prohibited", "recommended"):
            errors.append(f"{where}: category は required / prohibited / recommended のいずれかです(例外は exceptions に定義)")
            continue
        sev = rr.get("severity") or DEFAULT_SEVERITY[cat]
        if sev not in SEVERITIES:
            errors.append(f"{where}: severity は error / warning / info のいずれかです")
        params = rr.get("params") or {}
        if not isinstance(params, dict):
            errors.append(f"{where}: params はマッピングで指定してください")
            params = {}
        defaults = REGISTRY[chk]["defaults"]
        for k, v in params.items():
            if k not in defaults:
                warnings.append(f"{where}: 未使用のパラメータ '{k}'(check '{chk}' では参照されません)")
            elif defaults[k] is not None and not _type_ok(defaults[k], v):
                errors.append(f"{where}: パラメータ '{k}' の型が不正です(期待: {type(defaults[k]).__name__}, 値: {v!r})")
        enabled = rr.get("enabled", True)
        if not isinstance(enabled, bool):
            errors.append(f"{where}: enabled は true / false で指定してください")
            enabled = True
        rules.append(Rule(
            id=rid, target=target, check=chk, category=cat, severity=sev,
            title=str(rr.get("title") or rid), enabled=enabled,
            description=str(rr.get("description") or ""), suggestion=str(rr.get("suggestion") or ""),
            params=params, method="visual" if chk.startswith("visual.") else "structure"))
    exceptions: list[ExceptionRule] = []
    raw_ex = data.get("exceptions") or []
    if not isinstance(raw_ex, list):
        errors.append("exceptions はリストで指定してください")
        raw_ex = []
    ex_seen: set[str] = set()
    for i, ex in enumerate(raw_ex, 1):
        where = f"exceptions[{i}]"
        if not isinstance(ex, dict):
            errors.append(f"{where}: マッピングで指定してください")
            continue
        eid = str(ex.get("id", "")).strip()
        if not eid:
            errors.append(f"{where}: id は必須です")
            continue
        if eid in ex_seen:
            errors.append(f"{where}({eid}): id が重複しています")
        ex_seen.add(eid)
        rl = ex.get("rules")
        if isinstance(rl, str):
            rl = [rl]
        if not rl or not isinstance(rl, list):
            errors.append(f"{where}({eid}): rules(対象ルールID、ワイルドカード可)は必須です")
            continue
        if not str(ex.get("reason") or "").strip():
            errors.append(f"{where}({eid}): reason(例外とする理由)は必須です")
        for pat in rl:
            if not any(fnmatch.fnmatch(r.id, pat) for r in rules):
                warnings.append(f"{where}({eid}): ルール '{pat}' に一致するルールがありません")
        w = ex.get("where") or {}
        for key in ("shape_regex", "cell_regex", "part_regex", "text_regex"):
            if key in w:
                try:
                    re.compile(w[key])
                except re.error as e:
                    errors.append(f"{where}({eid}): {key} の正規表現が不正です: {e}")
        files = ex.get("files") or ["*"]
        if isinstance(files, str):
            files = [files]
        exceptions.append(ExceptionRule(id=eid, rules=[str(x) for x in rl], reason=str(ex.get("reason") or ""),
                                        files=files, where=w))
    if errors:
        raise RuleError("ルール定義にエラーがあります:\n- " + "\n- ".join(errors))
    return RuleSet(name=str(meta.get("name") or "無名ルールセット"), version=str(meta.get("version") or "0"),
                   description=str(meta.get("description") or ""), rules=rules, exceptions=exceptions,
                   source=source, warnings=warnings)


def _type_ok(default: Any, value: Any) -> bool:
    if isinstance(default, bool):
        return isinstance(value, bool)
    if isinstance(default, (int, float)):
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    if isinstance(default, str):
        return isinstance(value, str)
    if isinstance(default, list):
        return isinstance(value, list)
    if isinstance(default, dict):
        return isinstance(value, dict)
    return True


def load_ruleset(path: str | Path) -> RuleSet:
    p = Path(path)
    return parse_ruleset(p.read_text(encoding="utf-8"), source=str(p))


def default_rules_path() -> Path:
    return Path(__file__).resolve().parent.parent / "rules" / "default.yaml"


def describe_checks() -> list[dict]:
    _ensure_registry()
    return [{"check": k, "target": v["target"], "defaults": v["defaults"], "doc": v["doc"]}
            for k, v in sorted(REGISTRY.items())]


CATEGORY_LABELS = CATEGORIES
