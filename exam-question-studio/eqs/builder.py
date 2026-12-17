"""模擬試験の自動編成。

条件(conditions):
  exam_code           必須
  total               問題数(配分指定がない場合に使用)
  allocation_mode     auto | field | syllabus
  allocation          {キー: 問題数}  field モードは分野名、syllabus モードはシラバス項目ID
  difficulty_min/max  難易度の範囲(1〜5)
  difficulty_basis    estimated(推定) | measured_first(実測を優先し、不足時は推定)
  difficulty_mix      {"1":比率, ...} 目標とする難易度構成(省略可)
  statuses            採用するレビュー状態(既定: approved のみ)
  sample_mode         exclude(実データのみ) | only(サンプルのみ) | include(両方)
  exclude_used_days   直近 N 日以内に出題した問題を除外(0 で無効)
  exclude_mock_ids    指定模擬試験の問題を除外
  prefer_less_used    出題回数の少ない問題を優先
  seed                乱数シード(同条件・同シードで同じ結果)
  shuffle             出題順を混ぜる(既定: 分野順)
"""
from __future__ import annotations

import random
from datetime import datetime, timedelta

from . import stats


def _largest_remainder(total: int, weights: dict) -> dict:
    s = sum(weights.values())
    if total <= 0 or s <= 0:
        return {k: 0 for k in weights}
    raw = {k: total * w / s for k, w in weights.items()}
    base = {k: int(v) for k, v in raw.items()}
    rest = total - sum(base.values())
    for k in sorted(raw, key=lambda k: (raw[k] - base[k]), reverse=True)[:rest]:
        base[k] += 1
    return base


def _parse_date(s: str):
    try:
        return datetime.fromisoformat(s)
    except (TypeError, ValueError):
        return None


def build(repo, cond: dict) -> dict:
    errors = []
    exam = cond.get("exam_code")
    if not exam or not repo.db.one("SELECT 1 FROM exams WHERE code=?", (exam,)):
        errors.append("試験を選択してください。")
    mode = cond.get("allocation_mode") or "auto"
    if mode not in ("auto", "field", "syllabus"):
        errors.append("配分方式が不正です。")
    allocation = {str(k): int(v) for k, v in (cond.get("allocation") or {}).items() if str(v).strip() not in ("", "0")}
    if any(v < 0 for v in allocation.values()):
        errors.append("配分の問題数は0以上で指定してください。")
    try:
        total = int(cond.get("total") or 0)
    except (TypeError, ValueError):
        total = -1
    if mode == "auto" and not 1 <= total <= 300:
        errors.append("問題数は1〜300で指定してください。")
    if mode != "auto":
        total = sum(allocation.values())
        if not 1 <= total <= 300:
            errors.append("配分の合計問題数は1〜300にしてください。")
    try:
        dmin = int(cond.get("difficulty_min") or 1)
        dmax = int(cond.get("difficulty_max") or 5)
        if not (1 <= dmin <= dmax <= 5):
            raise ValueError
    except (TypeError, ValueError):
        errors.append("難易度範囲は 1 ≦ 下限 ≦ 上限 ≦ 5 で指定してください。")
        dmin, dmax = 1, 5
    try:
        tl = int(cond.get("time_limit_min") or 0)
        if tl and not 1 <= tl <= 600:
            raise ValueError
    except (TypeError, ValueError):
        errors.append("制限時間は1〜600分です。")
    if errors:
        return {"ok": False, "errors": errors}

    settings = repo.settings()
    seed = cond.get("seed")
    try:
        seed = int(seed)
    except (TypeError, ValueError):
        seed = random.randrange(1, 10 ** 6)
    rng = random.Random(seed)
    statuses = cond.get("statuses") or ["approved"]
    sample_mode = cond.get("sample_mode") or "exclude"
    basis = cond.get("difficulty_basis") or "estimated"

    syl = {s["id"]: s for s in repo.syllabus(exam)}
    qs = [q for q in repo.all_questions() if q["exam_code"] == exam]
    st = stats.compute_item_stats(repo.db, settings, [q["id"] for q in qs])
    last = repo.last_used()
    uses = repo.use_counts()

    excluded_mock_q = set()
    for mid in cond.get("exclude_mock_ids") or []:
        for r in repo.db.query("SELECT question_id FROM mock_exam_items WHERE mock_exam_id=?", (int(mid),)):
            excluded_mock_q.add(r["question_id"])
    days = int(cond.get("exclude_used_days") or 0)
    cutoff = datetime.now().astimezone() - timedelta(days=days) if days > 0 else None

    def level(q):
        s = st.get(q["id"]) or {}
        if basis == "measured_first" and s.get("measured_level"):
            return s["measured_level"]
        return q["estimated_difficulty"]

    pool, reasons = [], {"状態": 0, "サンプル区分": 0, "難易度": 0, "出題済み": 0, "シラバス未設定": 0}
    for q in qs:
        if q["review_status"] not in statuses:
            reasons["状態"] += 1
            continue
        if (sample_mode == "exclude" and q["is_sample"]) or (sample_mode == "only" and not q["is_sample"]):
            reasons["サンプル区分"] += 1
            continue
        lv = level(q)
        if lv is None or not dmin <= lv <= dmax:
            reasons["難易度"] += 1
            continue
        if q["id"] in excluded_mock_q:
            reasons["出題済み"] += 1
            continue
        if cutoff and last.get(q["id"]):
            lu = _parse_date(last[q["id"]])
            if lu and lu >= cutoff:
                reasons["出題済み"] += 1
                continue
        if q["syllabus_item_id"] not in syl:
            reasons["シラバス未設定"] += 1
            continue
        pool.append(q)

    # グループ分け
    def gkey(q):
        s = syl[q["syllabus_item_id"]]
        return s["field"] if mode == "field" else str(s["id"])

    groups: dict[str, list] = {}
    for q in pool:
        groups.setdefault(gkey(q), []).append(q)

    if mode == "auto":
        avail = {k: len(v) for k, v in groups.items()}
        # 各項目へ均等に配分し、在庫不足分は他へ再配分する
        quotas = {k: 0 for k in avail}
        remaining = min(total, sum(avail.values()))
        while remaining > 0:
            open_keys = [k for k in avail if quotas[k] < avail[k]]
            if not open_keys:
                break
            share = _largest_remainder(remaining, {k: 1 for k in open_keys})
            moved = 0
            for k in open_keys:
                add = min(share[k], avail[k] - quotas[k])
                quotas[k] += add
                moved += add
            remaining -= moved
            if moved == 0:
                break
    else:
        quotas = dict(allocation)

    mix = {int(k): float(v) for k, v in (cond.get("difficulty_mix") or {}).items() if float(v or 0) > 0}

    selected, group_report = [], []
    for key, want in quotas.items():
        cands = list(groups.get(key, []))
        rng.shuffle(cands)
        if cond.get("prefer_less_used", True):
            cands.sort(key=lambda q: uses.get(q["id"], 0))
        picked = []
        if mix and want > 0:
            targets = _largest_remainder(want, {lv: w for lv, w in mix.items() if dmin <= lv <= dmax} or {0: 1})
            for lv, n in targets.items():
                for q in cands:
                    if n <= 0:
                        break
                    if q not in picked and level(q) == lv:
                        picked.append(q)
                        n -= 1
            if len(picked) < want:  # 目標難易度が不足する場合は近い難易度で補う
                avg_target = sum(lv * w for lv, w in mix.items()) / sum(mix.values())
                rest = sorted([q for q in cands if q not in picked], key=lambda q: abs(level(q) - avg_target))
                picked += rest[: want - len(picked)]
        else:
            picked = cands[:want]
        selected += picked
        if mode == "syllabus":
            s = syl.get(int(key)) if key.isdigit() else None
            label = f"{s['code']} {s['title']}" if s else key
        elif mode == "field":
            label = key
        else:
            s = syl[int(key)]
            label = f"{s['code']} {s['title']}"
        group_report.append({"key": key, "label": label, "requested": want, "available": len(groups.get(key, [])),
                             "selected": len(picked)})

    warnings = []
    for g in group_report:
        if g["selected"] < g["requested"]:
            warnings.append(f"「{g['label']}」: 要求 {g['requested']} 問に対し条件を満たす問題が {g['available']} 問のため "
                            f"{g['selected']} 問のみ採用。")
    if mode == "auto" and len(selected) < total:
        warnings.append(f"条件を満たす問題が {len(pool)} 問しかないため、{total} 問に対し {len(selected)} 問を編成しました。")
    if mix and selected:
        dist = {lv: sum(1 for q in selected if level(q) == lv) for lv in range(1, 6)}
        tgt = _largest_remainder(len(selected), mix)
        diff = [f"難易度{lv}: 目標{tgt.get(lv, 0)} / 実際{dist[lv]}" for lv in range(1, 6)
                if tgt.get(lv, 0) != dist[lv]]
        if diff:
            warnings.append("難易度構成が目標と一致しません(" + "、".join(diff) + ")。")

    order = list(selected)
    if cond.get("shuffle"):
        rng.shuffle(order)
    else:
        sort_syl = {s["id"]: (s["sort_order"], s["id"]) for s in syl.values()}
        order.sort(key=lambda q: (sort_syl.get(q["syllabus_item_id"], (999, 0)), q["public_id"]))

    sec = repo.db.one("SELECT * FROM exam_sections WHERE exam_code=? ORDER BY id LIMIT 1", (exam,))
    default_tl = round(sec["time_limit_min"] * len(order) / sec["question_count"]) if sec and order else 60
    tl = int(cond.get("time_limit_min") or max(1, default_tl))

    dist_level = {str(lv): sum(1 for q in order if level(q) == lv) for lv in range(1, 6)}
    dist_field = {}
    for q in order:
        f = syl[q["syllabus_item_id"]]["field"]
        dist_field[f] = dist_field.get(f, 0) + 1
    levels = [level(q) for q in order if level(q)]
    report = {
        "seed": seed, "pool_size": len(pool), "excluded": reasons, "groups": group_report, "warnings": warnings,
        "difficulty_distribution": dist_level, "field_distribution": dist_field,
        "mean_difficulty": round(sum(levels) / len(levels), 2) if levels else None,
        "difficulty_basis": basis, "time_limit_min": tl, "requested_total": total, "selected_total": len(order),
        "minutes_per_question": round(tl / len(order), 2) if order else None,
    }
    return {
        "ok": True, "question_ids": [q["id"] for q in order], "report": report, "time_limit_min": tl,
        "questions": [{"id": q["id"], "public_id": q["public_id"], "syllabus": f"{syl[q['syllabus_item_id']]['code']} "
                       f"{syl[q['syllabus_item_id']]['title']}", "level": level(q),
                       "estimated_difficulty": q["estimated_difficulty"], "stem_preview": q["stem"][:80],
                       "use_count": uses.get(q["id"], 0), "is_sample": q["is_sample"]} for q in order],
        "conditions": {**cond, "seed": seed},
    }
