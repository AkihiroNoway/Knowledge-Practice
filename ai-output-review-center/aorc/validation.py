"""入力検証ヘルパー。すべての書き込みAPIはここを通す。"""

from datetime import datetime

from .errors import ValidationError

LIMIT_SHORT = 200
LIMIT_MEDIUM = 2000
LIMIT_LONG = 20000
LIMIT_PROMPT = 200_000
LIMIT_CONTENT = 2_000_000


def require_dict(data):
    if not isinstance(data, dict):
        raise ValidationError("リクエスト本文はJSONオブジェクトである必要があります")
    return data


def text(data, key, label, required=False, max_len=LIMIT_MEDIUM, default="", strip=True):
    value = data.get(key, None)
    if value is None:
        value = default
    if not isinstance(value, str):
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            value = str(value)
        else:
            raise ValidationError(f"{label}は文字列で指定してください", {"field": key})
    if strip:
        value = value.strip()
    if required and not value:
        raise ValidationError(f"{label}は必須です", {"field": key})
    if len(value) > max_len:
        raise ValidationError(f"{label}は{max_len}文字以内で入力してください(現在{len(value)}文字)", {"field": key})
    if "\x00" in value:
        raise ValidationError(f"{label}に使用できない文字が含まれています", {"field": key})
    return value


def enum(data, key, label, enum_def, default=None, required=False):
    allowed = [k for k, _ in enum_def]
    value = data.get(key, None)
    if value is None or value == "":
        if required and default is None:
            raise ValidationError(f"{label}は必須です", {"field": key})
        value = default
        if value is None:
            return None
    if value not in allowed:
        raise ValidationError(f"{label}の値が不正です: {value}", {"field": key, "allowed": allowed})
    return value


def integer(data, key, label, required=False, min_value=None, max_value=None, default=None):
    value = data.get(key, None)
    if value is None or value == "":
        if required:
            raise ValidationError(f"{label}は必須です", {"field": key})
        return default
    if isinstance(value, bool):
        raise ValidationError(f"{label}は整数で指定してください", {"field": key})
    try:
        if isinstance(value, float) and not value.is_integer():
            raise ValueError
        value = int(value)
    except (TypeError, ValueError):
        raise ValidationError(f"{label}は整数で指定してください", {"field": key})
    if min_value is not None and value < min_value:
        raise ValidationError(f"{label}は{min_value}以上で指定してください", {"field": key})
    if max_value is not None and value > max_value:
        raise ValidationError(f"{label}は{max_value}以下で指定してください", {"field": key})
    return value


def boolean(data, key, default=False):
    value = data.get(key, default)
    if isinstance(value, bool):
        return value
    if value in (0, 1):
        return bool(value)
    if isinstance(value, str) and value.lower() in ("true", "false", "1", "0"):
        return value.lower() in ("true", "1")
    raise ValidationError(f"{key}は真偽値で指定してください", {"field": key})


def datetime_text(data, key, label):
    """空文字、または ISO 8601 形式(YYYY-MM-DDTHH:MM[:SS][+09:00])を受け付ける。"""
    value = text(data, key, label, max_len=40)
    if not value:
        return ""
    try:
        datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise ValidationError(f"{label}は日時形式(例: 2026-12-17T10:30)で入力してください", {"field": key})
    return value


def id_list(data, key, label):
    value = data.get(key, None)
    if value is None:
        return None
    if not isinstance(value, list):
        raise ValidationError(f"{label}は配列で指定してください", {"field": key})
    result = []
    for v in value:
        if isinstance(v, bool):
            raise ValidationError(f"{label}に不正な値が含まれています", {"field": key})
        try:
            result.append(int(v))
        except (TypeError, ValueError):
            raise ValidationError(f"{label}に不正な値が含まれています", {"field": key})
    return list(dict.fromkeys(result))


def normalize_tags(value):
    """カンマ・読点・空白区切りのタグ文字列を正規化する。"""
    if not value:
        return ""
    for sep in ["、", "，", ";", "\n"]:
        value = value.replace(sep, ",")
    tags = [t.strip() for t in value.split(",")]
    tags = [t for t in tags if t]
    return ", ".join(dict.fromkeys(tags))
