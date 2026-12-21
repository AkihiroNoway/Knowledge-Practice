"""印刷頁番号(ノンブル)の解析。

考え方:
  PDF の物理ページ位置 i(0 始まり)と印刷頁番号 v の差 offset = v - i は、
  欠落・重複・順序入れ替えがなければ一定である。扉・白紙・図版ページのように
  ノンブルが印刷されていないページがあっても、物理ページは存在するので offset は変わらない。
  そこで
    1. 各ページの番号候補から、近傍ページと offset が一致する候補を採用する(多数決)
    2. 同じ offset が連続する区間(ラン)を作り、一定数以上続くものを「根拠のある区間」とする
    3. 根拠区間の offset の変化から欠落(offset 増加)・余分(offset 減少)を、
       根拠区間に挟まれた少数の外れページから順序不整合を判定する
"""
from __future__ import annotations

import re
import unicodedata
from collections import Counter

_ARABIC = re.compile(r"^[\-–—―ー~〜(（\[［〔<＜p.Pｐ]*\s*(\d{1,4})\s*[\-–—―ー~〜)）\]］〕>＞頁ページ.]*$")
_ROMAN = re.compile(r"^(?=[ivxlc]+$)(c{0,3})(xc|xl|l?x{0,3})(ix|iv|v?i{0,3})$")
_RVAL = {"i": 1, "v": 5, "x": 10, "l": 50, "c": 100}


def roman_to_int(s: str) -> int:
    total, prev = 0, 0
    for ch in reversed(s):
        v = _RVAL[ch]
        total = total - v if v < prev else total + v
        prev = max(prev, v)
    return total


def parse_token(token: str) -> tuple[int, str] | None:
    """語を頁番号として解釈できれば (値, 種類) を返す。"""
    t = unicodedata.normalize("NFKC", token).strip()
    if not t or len(t) > 12:
        return None
    m = _ARABIC.match(t)
    if m:
        v = int(m.group(1))
        if 0 < v < 5000:
            return v, "arabic"
        return None
    low = t.lower().strip("-–—()[]. ")
    if 1 <= len(low) <= 7 and _ROMAN.match(low):
        v = roman_to_int(low)
        if 0 < v < 200:
            return v, "roman"
    return None


def int_to_roman(v: int) -> str:
    out = ""
    for val, sym in ((100, "c"), (90, "xc"), (50, "l"), (40, "xl"), (10, "x"), (9, "ix"), (5, "v"), (4, "iv"), (1, "i")):
        while v >= val:
            out += sym
            v -= val
    return out


def _choose(pages: list[dict], kind: str, window: int = 12) -> list[dict | None]:
    n = len(pages)
    offs = [[(c["value"] - i, c) for c in p.get("pagenum_candidates", []) if c["kind"] == kind]
            for i, p in enumerate(pages)]
    chosen: list[dict | None] = [None] * n
    for i in range(n):
        if not offs[i]:
            continue
        votes: Counter = Counter()
        for j in range(max(0, i - window), min(n, i + window + 1)):
            if j == i:
                continue
            for o in {o for o, _ in offs[j]}:
                conf = max(c["conf"] for oo, c in offs[j] if oo == o)
                votes[o] += (conf / 100) / (1 + abs(i - j) * 0.15)
        scored = sorted(offs[i], key=lambda oc: (votes.get(oc[0], 0), oc[1]["conf"]), reverse=True)
        o, c = scored[0]
        support = votes.get(o, 0)
        if support < 0.8:
            # 近傍の支持がない → 近傍の多数派 offset に最も近い候補を採る(外れページの可能性)
            if votes:
                mode = votes.most_common(1)[0][0]
                o, c = min(offs[i], key=lambda oc: (abs(oc[0] - mode), -oc[1]["conf"]))
            if c["conf"] < 75:
                continue
        chosen[i] = {"index": i + 1, "value": c["value"], "kind": kind, "source": c["source"],
                     "conf": c["conf"], "offset": c["value"] - i, "support": round(support, 2)}
    return chosen


def _runs(chosen: list[dict | None]) -> list[dict]:
    runs: list[dict] = []
    for c in chosen:
        if c is None:
            continue
        if runs and runs[-1]["offset"] == c["offset"] and c["value"] > runs[-1]["end_value"]:
            r = runs[-1]
            r["end_index"], r["end_value"] = c["index"], c["value"]
            r["members"].append(c["index"])
        else:
            runs.append({"offset": c["offset"], "start_index": c["index"], "end_index": c["index"],
                         "start_value": c["value"], "end_value": c["value"], "members": [c["index"]]})
    return runs


def _fmt(v: int, kind: str) -> str:
    return int_to_roman(v) if kind == "roman" else str(v)


def analyze_series(pages: list[dict], kind: str = "arabic", min_run: int = 3) -> dict:
    n = len(pages)
    chosen = _choose(pages, kind)
    runs = _runs(chosen)
    for r in runs:
        r["stable"] = len(r["members"]) >= min_run
    stable = [r for r in runs if r["stable"]]
    status: dict[int, str] = {}
    findings: list[dict] = []
    inferred: list[int | None] = [None] * n
    by_index = {c["index"]: c for c in chosen if c}
    consistent_value_at: dict[int, int] = {}
    for r in stable:
        for idx in r["members"]:
            status[idx] = "consistent"
            consistent_value_at[by_index[idx]["value"]] = idx

    def stable_before(idx):
        prev = [r for r in stable if r["end_index"] < idx]
        return prev[-1] if prev else None

    def stable_after(idx):
        nxt = [r for r in stable if r["start_index"] > idx]
        return nxt[0] if nxt else None

    def key_for(v, fallback):
        if v - 1 in consistent_value_at:
            return consistent_value_at[v - 1] + 0.5
        if v + 1 in consistent_value_at:
            return consistent_value_at[v + 1] - 0.5
        return fallback

    def order_finding(c, key, expected):
        strong = c["conf"] >= 80 or c["support"] >= 0.8
        v = c["value"]
        exp = f"この位置は p.{_fmt(expected, kind)} のはずです。" if expected else "この位置の番号と連続しません。"
        return {
            "type": "order", "severity": "confirmed" if strong else "review", "pages": [c["index"]],
            "title": "ページ順序の不整合",
            "detail": f"PDF {c['index']} ページは p.{_fmt(v, kind)} ですが、前後のノンブルから{exp}"
                      f"PDF {int(key + 0.5)} ページ付近(p.{_fmt(v - 1, kind)} の直後)へ移動が必要とみられます。",
            "suggestion": {"action": "move", "page": c["index"], "key": key},
        }

    # 1) 外れページ(根拠区間の外にある採用番号)
    loose = []
    for c in chosen:
        if c is None or c["index"] in status:
            continue
        a, b = stable_before(c["index"]), stable_after(c["index"])
        v = c["value"]
        if a and b and a["offset"] == b["offset"]:
            elsewhere = consistent_value_at.get(v)
            if elsewhere is not None:
                status[c["index"]] = "conflict"
                findings.append({
                    "type": "pagenum_conflict", "severity": "review", "pages": [c["index"], elsewhere],
                    "title": "ノンブルの重複または誤読",
                    "detail": f"PDF {c['index']} ページで p.{_fmt(v, kind)} を検出しましたが、同じ番号が PDF {elsewhere} ページにもあります。"
                              f"重複スキャンか OCR の誤読の可能性があります(この位置の想定は p.{_fmt(c['index'] - 1 + a['offset'], kind)})。",
                })
                continue
            status[c["index"]] = "misplaced"
            findings.append(order_finding(c, key_for(v, (v - a["offset"]) + 0.5), c["index"] - 1 + a["offset"]))
        else:
            loose.append(c)

    # 2) 根拠区間どうしの offset 変化
    gaps = []
    for a, b in zip(stable, stable[1:]):
        delta = b["offset"] - a["offset"]
        if delta:
            gaps.append({"a": a, "b": b, "delta": delta, "lo": a["end_value"] + 1, "hi": b["start_value"] - 1,
                         "found": 0, "absorbed": 0})

    # 3) 突き合わせ: 「ここでは余分」かつ「別の場所で不足」している番号 → 移動(順序不整合)
    for c in loose:
        v = c["value"]
        home = next((g for g in gaps if g["delta"] > 0 and g["lo"] <= v <= g["hi"]
                     and v not in consistent_value_at), None)
        here = next((g for g in gaps if g["delta"] < 0 and g["a"]["end_index"] < c["index"] < g["b"]["start_index"]), None)
        outside = not stable or c["index"] < stable[0]["start_index"] or c["index"] > stable[-1]["end_index"]
        if home is not None and (here is not None or outside):
            status[c["index"]] = "misplaced"
            home["found"] += 1
            if here is not None:
                here["absorbed"] += 1
            findings.append(order_finding(c, key_for(v, home["a"]["end_index"] + 0.5), None))
        else:
            status[c["index"]] = "unexplained"
            ref = stable_before(c["index"]) or stable_after(c["index"])
            near = f"(近傍の想定 p.{_fmt(c['index'] - 1 + ref['offset'], kind)})" if ref else ""
            findings.append({
                "type": "pagenum_irregular", "severity": "review", "pages": [c["index"]],
                "title": "ノンブルが前後と連続しない",
                "detail": f"PDF {c['index']} ページで p.{_fmt(v, kind)} を検出しましたが、前後と連続しません{near}。"
                          "誤読・順序不整合・欠落のいずれかの可能性があります。",
            })
    for c in chosen:
        if c and status.get(c["index"]) == "misplaced" and c not in loose:
            g = next((g for g in gaps if g["delta"] > 0 and g["lo"] <= c["value"] <= g["hi"]), None)
            if g:
                g["found"] += 1

    # 4) 欠落・過剰の判定
    for g in gaps:
        a, b = g["a"], g["b"]
        between = range(a["end_index"] + 1, b["start_index"])
        messy = any(status.get(i) in ("unexplained", "conflict") for i in between)
        if g["delta"] > 0:
            cnt = g["delta"] - g["found"]
            if cnt <= 0:
                continue
            lo, hi = g["lo"], g["hi"]
            findings.append({
                "type": "missing", "severity": "review" if messy else "confirmed",
                "pages": [a["end_index"], b["start_index"]],
                "title": f"ページ欠落({cnt} ページ)",
                "detail": f"PDF {a['end_index']} ページ(p.{_fmt(a['end_value'], kind)})と PDF {b['start_index']} ページ"
                          f"(p.{_fmt(b['start_value'], kind)})の間で、p.{_fmt(lo, kind)}〜p.{_fmt(hi, kind)} のうち {cnt} ページ分が不足しています。"
                          "白紙ページを意図的に省いた場合は除外してください。",
                "suggestion": {"action": "rescan", "after_page": a["end_index"], "count": cnt, "values": [lo, hi]},
            })
        else:
            cnt = -g["delta"] - g["absorbed"]
            if cnt <= 0:
                continue
            if b["start_value"] <= a["end_value"] and cnt > 4:
                findings.append({
                    "type": "restart", "severity": "review", "pages": [a["end_index"], b["start_index"]],
                    "title": "ノンブルの再開または大きな順序逆転",
                    "detail": f"PDF {a['end_index']} ページ(p.{_fmt(a['end_value'], kind)})の後、PDF {b['start_index']} ページで "
                              f"p.{_fmt(b['start_value'], kind)} に戻っています。付録・部ごとの番号付けか、大きな並べ替え誤りかを確認してください。",
                })
            else:
                findings.append({
                    "type": "extra", "severity": "review",
                    "pages": list(range(a["end_index"], b["start_index"] + 1)),
                    "title": f"ページ過剰({cnt} ページ)",
                    "detail": f"PDF {a['end_index']}〜{b['start_index']} ページの間に、ノンブルから想定されるより {cnt} ページ多く含まれています。"
                              "重複スキャン・別の本のページ混入・ノンブルのない挿入ページ(図版・付録)の可能性があります。",
                })

    # 推定番号(ノンブルのないページを含む)
    for i in range(1, n + 1):
        a, b = stable_before(i + 0.5), stable_after(i - 0.5)
        inside = next((r for r in stable if r["start_index"] <= i <= r["end_index"]), None)
        ref = inside or (a if (a and b and a["offset"] == b["offset"]) else None)
        if ref is None and a and not b:
            ref = a
        if ref is None and b and not a:
            ref = b
        if ref is not None:
            v = i - 1 + ref["offset"]
            if v >= 1:
                inferred[i - 1] = v

    for r in runs:
        r.pop("members", None)
    return {
        "kind": kind,
        "detected": sum(1 for c in chosen if c),
        "assigned": chosen,
        "status": {str(k): v for k, v in status.items()},
        "runs": runs,
        "inferred": inferred,
        "findings": findings,
    }


def analyze_pagenumbers(pages: list[dict], min_run: int = 3, roman: bool = True) -> dict:
    arabic = analyze_series(pages, "arabic", min_run)
    result = {"arabic": arabic}
    if roman:
        rom = analyze_series(pages, "roman", max(2, min_run - 1))
        if rom["detected"]:
            result["roman"] = rom
    return result
