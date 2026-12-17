"""APIを使わない簡易照合(参考値).

重要な要素ごとに、文字バイグラムの一致率で「解答に含まれていそうか」を判定する。
言い換えや同義語は判定できないため、最終判断は学習者の自己評価で行う。
"""

from __future__ import annotations

import re
import unicodedata

COVER_THRESHOLD = 0.6
NUM_RE = re.compile(r"[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?")
ANSWER_LINE_RE = re.compile(r"(?:答え|解答|answer)\s*[:=：]\s*([^\n]+)", re.IGNORECASE)


def normalize(text: str) -> str:
    t = unicodedata.normalize("NFKC", text or "").lower()
    return re.sub(r"[\s\u3000、。,.・:;：；!?！？()\[\]「」『』（）{}\"'`*_#>|-]+", "", t)


def bigrams(text: str) -> set[str]:
    if len(text) < 2:
        return {text} if text else set()
    return {text[i : i + 2] for i in range(len(text) - 1)}


def point_coverage(point: str, answer: str) -> float:
    p = normalize(point)
    a = normalize(answer)
    if not p:
        return 0.0
    if p in a:
        return 1.0
    pb = bigrams(p)
    if not pb:
        return 0.0
    return len(pb & bigrams(a)) / len(pb)


def extract_numbers(text: str) -> list[float]:
    t = unicodedata.normalize("NFKC", text or "")
    t = re.sub(r"(?<=\d),(?=\d{3}\b)", "", t)
    out = []
    for m in NUM_RE.findall(t):
        try:
            out.append(float(m))
        except ValueError:
            pass
    return out


def check_numeric(answer: str, value: float, tolerance: float | None) -> dict:
    tol = tolerance if tolerance is not None else max(abs(value) * 0.01, 1e-9)
    candidates: list[float] = []
    m = ANSWER_LINE_RE.findall(unicodedata.normalize("NFKC", answer or ""))
    if m:
        candidates = extract_numbers(m[-1])
    if not candidates:
        nums = extract_numbers(answer)
        candidates = nums[-1:] if nums else []
    matched = None
    for c in candidates:
        if abs(c - value) <= tol + 1e-12:
            matched = c
            break
    return {
        "expected": value,
        "tolerance": tol,
        "found": candidates[0] if candidates else None,
        "match": matched is not None,
    }


def auto_evaluate(question: dict, answer: str, explanation: str = "") -> dict:
    text = f"{answer}\n{explanation}"
    points = []
    for p in question.get("key_points") or []:
        r = point_coverage(p, text)
        points.append({"point": p, "ratio": round(r, 2), "covered": r >= COVER_THRESHOLD})
    covered = sum(1 for p in points if p["covered"])
    result = {
        "method": "bigram",
        "points": points,
        "coverage": round(covered / len(points), 2) if points else None,
        "numeric": None,
        "note": "文字の一致に基づく参考値です。言い換えや同義語は判定できません。",
    }
    if question.get("qtype") == "calculation" and question.get("answer_value") is not None:
        result["numeric"] = check_numeric(answer, float(question["answer_value"]), question.get("tolerance"))
    return result
