"""入力検証と共通例外、日付ユーティリティ。"""
from datetime import date, datetime

_today_override = None


def today():
    """業務上の「今日」。テストでは set_today() で固定できる。"""
    return _today_override or date.today()


def set_today(d):
    global _today_override
    _today_override = date.fromisoformat(d) if isinstance(d, str) else d


def now_iso():
    return datetime.now().replace(microsecond=0).isoformat()


class AppError(Exception):
    status = 400

    def __init__(self, message, field=None):
        super().__init__(message)
        self.message = message
        self.field = field


class ValidationError(AppError):
    status = 400


class NotFound(AppError):
    status = 404


class Conflict(AppError):
    status = 409


def text(data, key, label, required=False, max_len=200, default=""):
    v = data.get(key, None)
    if v is None:
        v = ""
    if not isinstance(v, str):
        raise ValidationError(f"{label}は文字列で入力してください", key)
    v = v.strip()
    if required and not v:
        raise ValidationError(f"{label}を入力してください", key)
    if len(v) > max_len:
        raise ValidationError(f"{label}は{max_len}文字以内で入力してください(現在{len(v)}文字)", key)
    return v if v else default


def integer(data, key, label, required=False, min_value=None, max_value=None):
    v = data.get(key, None)
    if v is None or v == "":
        if required:
            raise ValidationError(f"{label}を入力してください", key)
        return None
    if isinstance(v, bool):
        raise ValidationError(f"{label}は整数で入力してください", key)
    if isinstance(v, str):
        v = v.strip()
        if not v.lstrip("-").isdigit():
            raise ValidationError(f"{label}は整数で入力してください", key)
        v = int(v)
    if isinstance(v, float):
        if not v.is_integer():
            raise ValidationError(f"{label}は整数で入力してください", key)
        v = int(v)
    if not isinstance(v, int):
        raise ValidationError(f"{label}は整数で入力してください", key)
    if min_value is not None and v < min_value:
        raise ValidationError(f"{label}は{min_value}以上で入力してください", key)
    if max_value is not None and v > max_value:
        raise ValidationError(f"{label}は{max_value}以下で入力してください", key)
    return v


def iso_date(data, key, label, required=False, default=None):
    v = data.get(key, None)
    if v in (None, ""):
        if required and default is None:
            raise ValidationError(f"{label}を入力してください", key)
        return default
    if not isinstance(v, str):
        raise ValidationError(f"{label}は YYYY-MM-DD 形式で入力してください", key)
    try:
        d = date.fromisoformat(v.strip())
    except ValueError:
        raise ValidationError(f"{label}は YYYY-MM-DD 形式の実在する日付で入力してください", key)
    if not (2000 <= d.year <= 2100):
        raise ValidationError(f"{label}は2000年〜2100年の範囲で入力してください", key)
    return d.isoformat()


def choice(data, key, label, options, required=False, default=None):
    v = data.get(key, None)
    if v in (None, ""):
        if required and default is None:
            raise ValidationError(f"{label}を選択してください", key)
        return default
    if v not in options:
        raise ValidationError(f"{label}の値が不正です: {v}", key)
    return v


def id_list(data, key, label):
    v = data.get(key, None)
    if v is None:
        return None
    if not isinstance(v, list):
        raise ValidationError(f"{label}は配列で指定してください", key)
    out = []
    for x in v:
        if isinstance(x, bool) or not isinstance(x, int):
            if isinstance(x, str) and x.isdigit():
                x = int(x)
            else:
                raise ValidationError(f"{label}にはIDを指定してください", key)
        if x not in out:
            out.append(x)
    return out
