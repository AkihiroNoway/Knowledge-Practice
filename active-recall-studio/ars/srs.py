"""間隔反復(SM-2を簡略化)と習熟度の計算."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

MIN_EASE = 1.3
MAX_EASE = 3.0
MASTERY_ALPHA = 0.5


def initial_state() -> dict:
    return {
        "ease": 2.5,
        "interval_days": 0.0,
        "reps": 0,
        "lapses": 0,
        "mastery": 0.0,
        "last_score": None,
        "due_at": None,
        "last_attempt_at": None,
    }


def next_state(state: dict | None, score: int, now: datetime | None = None) -> dict:
    """自己評価(0-3)から次回の復習時期と習熟度を求める."""
    if score not in (0, 1, 2, 3):
        raise ValueError("score must be 0..3")
    now = now or datetime.now(timezone.utc)
    s = dict(initial_state() if state is None else state)
    ease = float(s["ease"])
    interval = float(s["interval_days"])
    reps = int(s["reps"])
    if score == 0:
        s["lapses"] = int(s["lapses"]) + 1
        reps = 0
        interval = 0.0  # 当日中に再挑戦
        ease -= 0.2
    elif score == 1:
        reps = 0
        interval = 1.0
        ease -= 0.15
    elif score == 2:
        reps += 1
        interval = 1.0 if reps == 1 else (3.0 if reps == 2 else round(max(interval, 1.0) * ease, 1))
    else:
        reps += 1
        interval = 3.0 if reps == 1 else (7.0 if reps == 2 else round(max(interval, 1.0) * ease * 1.3, 1))
        ease += 0.1
    ease = max(MIN_EASE, min(MAX_EASE, ease))
    interval = min(interval, 365.0)
    prev_mastery = float(s["mastery"]) if s["last_score"] is not None else None
    m = score / 3
    s["mastery"] = round(m if prev_mastery is None else prev_mastery * (1 - MASTERY_ALPHA) + m * MASTERY_ALPHA, 3)
    s["ease"] = round(ease, 2)
    s["interval_days"] = interval
    s["reps"] = reps
    s["last_score"] = score
    due = now + (timedelta(minutes=10) if interval == 0 else timedelta(days=interval))
    s["due_at"] = due.replace(microsecond=0).isoformat()
    s["last_attempt_at"] = now.replace(microsecond=0).isoformat()
    return s
