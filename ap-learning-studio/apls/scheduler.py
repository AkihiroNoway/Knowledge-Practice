"""忘却対策の復習スケジューラ (SM-2 を簡略化した間隔反復)。純粋関数のみ。

rating: 0=忘れた, 1=あいまい, 2=できた, 3=余裕
- 忘れた : 連続成功回数を 0 に戻し、翌日に再出題。易しさ係数を下げる。
- あいまい: 間隔を 1.2 倍 (最低 1 日)。係数を少し下げる。
- できた : 1日 → 3日 → 前回間隔 × 係数。
- 余裕   : 「できた」の間隔 × 1.3。係数を上げる。
間隔の上限は MAX_INTERVAL 日。
"""
from datetime import date, timedelta

MIN_EASE = 1.3
MAX_EASE = 3.0
DEFAULT_EASE = 2.5
MAX_INTERVAL = 180


def next_state(state, rating, today):
    """state: dict(interval_days, ease, reps, lapses) → 新しい state と due_on を返す。"""
    if rating not in (0, 1, 2, 3):
        raise ValueError("rating は 0〜3 で指定してください")
    interval = int(state.get("interval_days") or 0)
    ease = float(state.get("ease") or DEFAULT_EASE)
    reps = int(state.get("reps") or 0)
    lapses = int(state.get("lapses") or 0)

    if rating == 0:
        reps = 0
        lapses += 1
        interval = 1
        ease -= 0.2
    elif rating == 1:
        interval = max(1, round(interval * 1.2))
        ease -= 0.15
        reps += 1
    else:
        if reps == 0:
            new_interval = 1
        elif reps == 1:
            new_interval = 3
        else:
            new_interval = max(interval + 1, round(interval * ease))
        if rating == 3:
            new_interval = max(new_interval + 1, round(new_interval * 1.3))
            ease += 0.15
        interval = new_interval
        reps += 1

    ease = min(MAX_EASE, max(MIN_EASE, round(ease, 2)))
    interval = min(MAX_INTERVAL, max(1, interval))
    if isinstance(today, str):
        today = date.fromisoformat(today)
    due = today + timedelta(days=interval)
    return {"interval_days": interval, "ease": ease, "reps": reps, "lapses": lapses,
            "due_on": due.isoformat()}


def rating_from_attempt(result, stage_after):
    """演習結果から復習評価を推定する。理解の再現性(段階)を重視する。"""
    if result == "incorrect" or stage_after <= 1:
        return 0
    if result == "partial" or stage_after == 2:
        return 1
    if stage_after >= 4:
        return 3
    return 2


def rating_from_understanding(prev_level, new_level):
    """理解度の自己評価から復習評価を推定する。"""
    if new_level <= 1:
        return 0
    if new_level == 2:
        return 1
    if new_level >= 4:
        return 3
    return 2 if new_level >= prev_level else 1
