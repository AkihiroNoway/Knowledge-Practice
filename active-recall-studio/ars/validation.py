"""入力検証. 問題データを正規化し、エラーを日本語で返す."""

from __future__ import annotations

import math
import re
from typing import Any

from .qtypes import QTYPE_CODES, normalize_qtype

LIMITS = {
    "domain_name": 50,
    "domain_description": 500,
    "title": 200,
    "prompt": 10000,
    "model_answer": 20000,
    "related": 10000,
    "figure_text": 10000,
    "figure_image_bytes": 2 * 1024 * 1024,
    "concept": 100,
    "list_items": 50,
    "list_item_len": 500,
    "tags": 30,
    "tag_len": 50,
    "unit": 30,
    "source": 500,
    "answer": 20000,
    "explanation": 10000,
    "reflection": 5000,
}

IMAGE_RE = re.compile(r"^data:image/(png|jpeg|gif|webp|svg\+xml);base64,[A-Za-z0-9+/=\s]+$")

# 取込時に受け付ける列名(日本語・英語)
FIELD_ALIASES = {
    "domain": ["domain", "分野"],
    "qtype": ["qtype", "type", "形式", "問題形式"],
    "title": ["title", "タイトル", "題名"],
    "prompt": ["prompt", "question", "問題", "問題文"],
    "figure_text": ["figure_text", "figure", "図"],
    "figure_image": ["figure_image", "図画像"],
    "model_answer": ["model_answer", "answer", "模範解答"],
    "key_points": ["key_points", "重要な要素", "重要要素"],
    "misconceptions": ["misconceptions", "誤解しやすい点", "誤解"],
    "related": ["related", "関連知識"],
    "concept": ["concept", "概念"],
    "prerequisites": ["prerequisites", "前提知識", "前提"],
    "tags": ["tags", "タグ"],
    "difficulty": ["difficulty", "難易度"],
    "answer_value": ["answer_value", "数値解答", "正解値"],
    "tolerance": ["tolerance", "許容誤差"],
    "unit": ["unit", "単位"],
    "source": ["source", "出典"],
}

ALIAS_TO_FIELD = {a.lower(): f for f, aliases in FIELD_ALIASES.items() for a in aliases}


class ValidationError(Exception):
    def __init__(self, errors: list[str]):
        super().__init__("; ".join(errors))
        self.errors = errors


def canonical_keys(raw: dict) -> dict:
    """別名の列名を正式名に変換する. 未知の列は無視する."""
    out: dict[str, Any] = {}
    for k, v in raw.items():
        if k is None:
            continue
        f = ALIAS_TO_FIELD.get(str(k).strip().lower())
        if f and f not in out:
            out[f] = v
    return out


def _text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, float) and math.isnan(value):
        return ""
    return str(value).replace("\r\n", "\n").replace("\r", "\n").strip()


def to_list(value: Any, sep_pattern: str = r"[|\n]") -> list[str]:
    """リスト値を正規化する. 文字列は | または改行で分割する."""
    if value is None:
        return []
    if isinstance(value, (list, tuple)):
        items = [_text(v) for v in value]
    else:
        items = [_text(v) for v in re.split(sep_pattern, _text(value))]
    return [i for i in items if i]


def to_tags(value: Any) -> list[str]:
    items = to_list(value, r"[|,、，\n]")
    seen: list[str] = []
    for t in items:
        if t not in seen:
            seen.append(t)
    return seen


def _num(value: Any, name: str, errors: list[str]) -> float | None:
    if value is None or _text(value) == "":
        return None
    try:
        s = _text(value).replace(",", "")
        n = float(s)
    except (TypeError, ValueError):
        errors.append(f"{name}は数値で入力してください(入力値: {_text(value)[:30]})。")
        return None
    if not math.isfinite(n):
        errors.append(f"{name}に有限の数値を入力してください。")
        return None
    return n


def _check_len(value: str, key: str, label: str, errors: list[str], required: bool = False) -> None:
    if required and not value:
        errors.append(f"{label}は必須です。")
    elif len(value) > LIMITS[key]:
        errors.append(f"{label}は{LIMITS[key]}文字以内で入力してください(現在{len(value)}文字)。")


def _check_list(items: list[str], label: str, errors: list[str], max_items: int, max_len: int) -> None:
    if len(items) > max_items:
        errors.append(f"{label}は{max_items}件以内にしてください(現在{len(items)}件)。")
    for i in items:
        if len(i) > max_len:
            errors.append(f"{label}の各項目は{max_len}文字以内にしてください。")
            break


def validate_domain_name(name: Any) -> str:
    n = _text(name)
    errors: list[str] = []
    _check_len(n, "domain_name", "分野名", errors, required=True)
    if errors:
        raise ValidationError(errors)
    return n


def normalize_question(raw: dict, *, require_domain: bool = True) -> tuple[dict, list[str], list[str]]:
    """問題データを正規化する. (正規化済みデータ, エラー, 警告) を返す."""
    data = canonical_keys(raw)
    errors: list[str] = []
    warnings: list[str] = []
    q: dict[str, Any] = {}

    q["domain"] = _text(data.get("domain"))
    if "domain_id" in raw and raw.get("domain_id") not in (None, ""):
        try:
            q["domain_id"] = int(raw["domain_id"])
        except (TypeError, ValueError):
            errors.append("分野IDが不正です。")
    if require_domain and not q["domain"] and "domain_id" not in q:
        errors.append("分野は必須です。")
    elif q["domain"]:
        _check_len(q["domain"], "domain_name", "分野名", errors)

    raw_type = data.get("qtype")
    qtype = normalize_qtype(raw_type)
    if not qtype:
        if _text(raw_type):
            errors.append(f"形式「{_text(raw_type)}」は不明です。次のいずれかを指定してください: " + ", ".join(QTYPE_CODES) + " または日本語の形式名。")
        else:
            errors.append("形式は必須です。")
    q["qtype"] = qtype or ""

    for key, label, req in [
        ("title", "タイトル", True),
        ("prompt", "問題文", True),
        ("model_answer", "模範解答", True),
        ("related", "関連知識", False),
        ("figure_text", "図(テキスト)", False),
        ("concept", "概念", False),
        ("unit", "単位", False),
        ("source", "出典", False),
    ]:
        q[key] = _text(data.get(key))
        _check_len(q[key], key, label, errors, required=req)

    img = _text(data.get("figure_image"))
    if img:
        if not IMAGE_RE.match(img):
            errors.append("図画像は data:image/(png|jpeg|gif|webp|svg+xml);base64,... 形式で指定してください。")
        elif len(img) * 3 / 4 > LIMITS["figure_image_bytes"]:
            errors.append("図画像は2MB以内にしてください。")
    q["figure_image"] = img

    q["key_points"] = to_list(data.get("key_points"))
    q["misconceptions"] = to_list(data.get("misconceptions"))
    q["prerequisites"] = to_list(data.get("prerequisites"), r"[|,、，\n]")
    q["tags"] = to_tags(data.get("tags"))
    _check_list(q["key_points"], "重要な要素", errors, LIMITS["list_items"], LIMITS["list_item_len"])
    _check_list(q["misconceptions"], "誤解しやすい点", errors, LIMITS["list_items"], LIMITS["list_item_len"])
    _check_list(q["prerequisites"], "前提知識", errors, LIMITS["list_items"], LIMITS["concept"])
    _check_list(q["tags"], "タグ", errors, LIMITS["tags"], LIMITS["tag_len"])

    diff_raw = data.get("difficulty")
    if diff_raw is None or _text(diff_raw) == "":
        q["difficulty"] = 2
    else:
        d = _num(diff_raw, "難易度", errors)
        if d is not None:
            if d != int(d) or not 1 <= d <= 5:
                errors.append("難易度は1から5の整数で指定してください。")
            q["difficulty"] = int(d) if d == int(d) else 2
        else:
            q["difficulty"] = 2

    q["answer_value"] = _num(data.get("answer_value"), "数値解答", errors)
    tol = _num(data.get("tolerance"), "許容誤差", errors)
    if tol is not None and tol < 0:
        errors.append("許容誤差は0以上で指定してください。")
    q["tolerance"] = tol

    if qtype == "calculation" and q["answer_value"] is None:
        warnings.append("計算問題に数値解答が未設定のため、数値の自動照合は行われません。")
    if qtype == "diagram" and not q["figure_text"] and not q["figure_image"]:
        warnings.append("図の説明問題に図が設定されていません。")
    if not q["key_points"]:
        warnings.append("重要な要素が未設定です。自己照合と簡易照合が使えません。")
    return q, errors, warnings


def validate_attempt(raw: dict) -> dict:
    errors: list[str] = []
    out: dict[str, Any] = {}
    try:
        out["question_id"] = int(raw.get("question_id"))
    except (TypeError, ValueError):
        errors.append("問題IDが不正です。")
    out["answer"] = _text(raw.get("answer"))
    out["explanation"] = _text(raw.get("explanation"))
    _check_len(out["answer"], "answer", "解答", errors)
    _check_len(out["explanation"], "explanation", "説明", errors)
    if not out["answer"] and not out["explanation"]:
        errors.append("解答または説明を入力してください。思い出せない場合は「わからない」と書いて提出できます。")
    dur = raw.get("duration_sec")
    if dur in (None, ""):
        out["duration_sec"] = None
    else:
        try:
            d = int(dur)
            out["duration_sec"] = max(0, min(d, 24 * 3600))
        except (TypeError, ValueError):
            out["duration_sec"] = None
    if errors:
        raise ValidationError(errors)
    return out


def validate_self_eval(raw: dict, n_points: int) -> dict:
    errors: list[str] = []
    out: dict[str, Any] = {}
    s = raw.get("self_score")
    if isinstance(s, bool) or not isinstance(s, (int, str)) or str(s).strip() not in {"0", "1", "2", "3"}:
        errors.append("自己評価は0から3のいずれかを選んでください。")
    else:
        out["self_score"] = int(str(s).strip())
    cps = raw.get("checked_points") or []
    if not isinstance(cps, list):
        errors.append("想起できた要素の指定が不正です。")
        cps = []
    clean = []
    for c in cps:
        try:
            ci = int(c)
        except (TypeError, ValueError):
            errors.append("想起できた要素の指定が不正です。")
            break
        if not 0 <= ci < n_points:
            errors.append("想起できた要素の番号が範囲外です。")
            break
        if ci not in clean:
            clean.append(ci)
    out["checked_points"] = sorted(clean)
    conf = raw.get("confidence")
    if conf in (None, ""):
        out["confidence"] = None
    elif str(conf) in {"1", "2", "3"}:
        out["confidence"] = int(conf)
    else:
        errors.append("確信度は1から3で指定してください。")
    out["reflection"] = _text(raw.get("reflection"))
    _check_len(out["reflection"], "reflection", "振り返り", errors)
    if errors:
        raise ValidationError(errors)
    return out
