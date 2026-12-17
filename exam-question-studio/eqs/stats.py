"""実測統計(正答率・実測難易度・識別力・誤答肢分析)。

推定難易度(作問時に作問者が付与)と実測難易度(回答データから算出)は
別の値として保持し、混同しない。実測難易度は回答数が最小標本数に
満たない場合は算出しない(None)。
"""
from __future__ import annotations

import json
import math
from collections import defaultdict

LEVEL_LABELS = {1: "易", 2: "やや易", 3: "標準", 4: "やや難", 5: "難"}


def parse_thresholds(s: str) -> list[float]:
    try:
        vals = [float(x) for x in s.split(",")]
        if len(vals) == 4 and all(0 <= v <= 1 for v in vals) and vals == sorted(vals, reverse=True):
            return vals
    except (ValueError, AttributeError):
        pass
    return [0.85, 0.70, 0.50, 0.30]


def level_from_p(p: float, thresholds: list[float]) -> int:
    """正答率 p から実測難易度 1(易)〜5(難) を求める。"""
    for i, t in enumerate(thresholds):
        if p >= t:
            return i + 1
    return 5


def point_biserial(pairs: list[tuple[int, float]]) -> float | None:
    """(正誤0/1, 残り得点率) の組から点双列相関を求める。"""
    n = len(pairs)
    if n < 3:
        return None
    xs = [p[0] for p in pairs]
    ys = [p[1] for p in pairs]
    mx, my = sum(xs) / n, sum(ys) / n
    sx = math.sqrt(sum((x - mx) ** 2 for x in xs) / n)
    sy = math.sqrt(sum((y - my) ** 2 for y in ys) / n)
    if sx == 0 or sy == 0:
        return None
    cov = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / n
    return round(cov / (sx * sy), 3)


def compute_item_stats(db, settings: dict, question_ids: list[int] | None = None) -> dict[int, dict]:
    min_n = int(settings.get("min_sample_size", 10) or 10)
    th = parse_thresholds(settings.get("p_thresholds", ""))

    agg: dict[int, dict] = defaultdict(lambda: {"n": 0, "correct": 0, "choices": defaultdict(int),
                                                 "pairs": [], "n_app": 0, "n_import": 0})
    # アプリ内受験
    rows = db.query(
        "SELECT r.question_id, r.selected_label, r.is_correct, r.attempt_id, a.score, a.total "
        "FROM responses r JOIN attempts a ON a.id = r.attempt_id WHERE a.finished_at IS NOT NULL")
    for r in rows:
        a = agg[r["question_id"]]
        a["n"] += 1
        a["n_app"] += 1
        a["correct"] += r["is_correct"]
        a["choices"][r["selected_label"] or "(無回答)"] += 1
        if r["total"] and r["total"] > 1:
            rest = (r["score"] - r["is_correct"]) / (r["total"] - 1)
            a["pairs"].append((r["is_correct"], rest))
    # 外部実施の集計取込
    for r in db.query("SELECT question_id, n_total, n_correct, choice_counts_json FROM result_imports"):
        a = agg[r["question_id"]]
        a["n"] += r["n_total"]
        a["n_import"] += r["n_total"]
        a["correct"] += r["n_correct"]
        try:
            for k, v in json.loads(r["choice_counts_json"] or "{}").items():
                a["choices"][k] += int(v)
        except (ValueError, TypeError):
            pass

    out = {}
    ids = question_ids if question_ids is not None else list(agg.keys())
    for qid in ids:
        a = agg.get(qid)
        if not a or a["n"] == 0:
            out[qid] = {"n": 0, "correct": 0, "p": None, "measured_level": None, "sufficient": False,
                        "discrimination": None, "choice_counts": {}, "n_app": 0, "n_import": 0}
            continue
        p = a["correct"] / a["n"]
        sufficient = a["n"] >= min_n
        disc = point_biserial(a["pairs"]) if len(a["pairs"]) >= min_n else None
        out[qid] = {
            "n": a["n"], "correct": a["correct"], "p": round(p, 4),
            "measured_level": level_from_p(p, th) if sufficient else None,
            "sufficient": sufficient, "discrimination": disc,
            "choice_counts": dict(a["choices"]), "n_app": a["n_app"], "n_import": a["n_import"],
        }
    return out


def distractor_flags(choices: list[dict], choice_counts: dict, n: int, min_n: int) -> list[str]:
    """誤答肢分析: 選択率5%未満の誤答肢(機能していない)、正答より多く選ばれた誤答肢。"""
    if n < min_n:
        return []
    flags = []
    correct = [c["label"] for c in choices if c.get("is_correct")]
    c_cnt = choice_counts.get(correct[0], 0) if correct else 0
    for c in choices:
        if c.get("is_correct"):
            continue
        cnt = choice_counts.get(c["label"], 0)
        if cnt / n < 0.05:
            flags.append(f"誤答肢 {c['label']} の選択率が {cnt / n:.0%} で、誤答肢として機能していない可能性")
        if cnt > c_cnt:
            flags.append(f"誤答肢 {c['label']} が正答より多く選ばれています({cnt}件)。問題文・正答の妥当性を確認")
    return flags
