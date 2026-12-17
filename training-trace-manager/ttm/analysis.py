"""トレーサビリティ解析: 対応表、整合性検出ルール、変更影響分析。

関連は上流→下流(constants の rank 昇順)に正規化して保存されている。
追跡は「rank が単調に増える(下流)/減る(上流)経路」に限定し、
兄弟要素を経由した見かけ上のつながり(誤検出)を防ぐ。
"""
from __future__ import annotations

from collections import deque

from . import constants as C

RANK = {t["code"]: t["rank"] for t in C.ITEM_TYPES}
LABEL = {t["code"]: t["label"] for t in C.ITEM_TYPES}


class Graph:
    def __init__(self, items: list[dict], links: list[dict]):
        self.items = {i["id"]: i for i in items if not i.get("deleted")}
        self.adj: dict[int, set[int]] = {i: set() for i in self.items}
        self.link_of: dict[frozenset, dict] = {}
        for l in links:
            s, t = l["source_id"], l["target_id"]
            if s in self.items and t in self.items:
                self.adj[s].add(t)
                self.adj[t].add(s)
                self.link_of[frozenset((s, t))] = l

    def of_type(self, *types: str) -> list[dict]:
        order = {c: n for n, c in enumerate(C.DISPLAY_ORDER)}
        return sorted((i for i in self.items.values() if i["type"] in types),
                      key=lambda i: (order[i["type"]], i["uid"]))

    def neighbors(self, item_id: int, types: set[str] | None = None) -> list[dict]:
        return [self.items[n] for n in sorted(self.adj.get(item_id, ()))
                if types is None or self.items[n]["type"] in types]

    def linked(self, a: int, b: int) -> bool:
        return b in self.adj.get(a, ())

    def trace(self, start: int, direction: str, via: set[str], targets: set[str]) -> dict[int, list[int]]:
        """start から下流(down)/上流(up)へ、via 型のみを経由して targets 型の項目を探す。

        戻り値: 到達項目ID -> 経路(項目IDの列, start と到達先を含む)
        """
        found: dict[int, list[int]] = {}
        seen = {start}
        q: deque[tuple[int, list[int]]] = deque([(start, [start])])
        while q:
            cur, path = q.popleft()
            r_cur = RANK[self.items[cur]["type"]]
            for n in sorted(self.adj.get(cur, ())):
                if n in seen:
                    continue
                t = self.items[n]["type"]
                r_n = RANK[t]
                ok = r_n > r_cur if direction == "down" else r_n < r_cur
                if t == self.items[cur]["type"]:
                    ok = True  # 同種の詳細化関連は横方向に辿ってよい
                if not ok:
                    continue
                if t in targets and n not in found:
                    found[n] = path + [n]
                if t in via:
                    seen.add(n)
                    q.append((n, path + [n]))
        return found

    def brief(self, item_id: int) -> dict:
        i = self.items[item_id]
        return {"id": i["id"], "uid": i["uid"], "type": i["type"], "title": i["title"],
                "status": i["status"], "progress": i["progress"], "minutes": i.get("minutes")}

    def path_uids(self, path: list[int]) -> list[str]:
        return [self.items[p]["uid"] for p in path]


# ------------------------------------------------------------------ 対応表
MATRIX_PRESETS = {
    "req_mat": {"title": "要求 × 教材", "rows": ["CR", "TR"], "cols": ["MAT"],
                "via": ["TR", "OBJ", "CUR"],
                "legend": "● 直接関連 / ○ 間接(研修要求・到達目標・カリキュラム項目を経由した下流トレース)"},
    "mat_ex": {"title": "教材 × 演習", "rows": ["MAT"], "cols": ["EX"], "via": [],
               "share": ["CUR", "OBJ"],
               "legend": "● 直接関連 / ○ 間接(同じカリキュラム項目または到達目標に紐づく)"},
    "ex_ev": {"title": "演習 × 評価", "rows": ["EX"], "cols": ["EV"], "via": [],
              "share": ["OBJ"],
              "legend": "● 直接関連 / ○ 間接(同じ到達目標に紐づく)"},
}


def matrix(g: Graph, rows: list[str], cols: list[str], via: list[str] | None = None,
           share: list[str] | None = None) -> dict:
    """対応表を作る。セルの値: 'direct' / 'indirect' / None"""
    row_items = g.of_type(*rows)
    col_items = g.of_type(*cols)
    col_ids = {c["id"] for c in col_items}
    via_set = set(via or [])
    share_set = set(share or [])
    cells: dict[int, dict[int, dict]] = {}
    for r in row_items:
        rc: dict[int, dict] = {}
        for c in g.neighbors(r["id"]):
            if c["id"] in col_ids:
                rc[c["id"]] = {"mark": "direct", "path": [r["uid"], c["uid"]]}
        if via_set:
            r_rank = RANK[r["type"]]
            c_rank = min(RANK[t] for t in cols)
            direction = "down" if c_rank >= r_rank else "up"
            for cid, path in g.trace(r["id"], direction, via_set, set(cols)).items():
                if cid in col_ids and cid not in rc:
                    rc[cid] = {"mark": "indirect", "path": g.path_uids(path)}
        if share_set:
            for mid in g.neighbors(r["id"], share_set):
                for c in g.neighbors(mid["id"]):
                    if c["id"] in col_ids and c["id"] not in rc:
                        rc[c["id"]] = {"mark": "indirect", "path": [r["uid"], mid["uid"], c["uid"]]}
        cells[r["id"]] = rc
    row_cov = {r["id"]: len(cells[r["id"]]) for r in row_items}
    col_cov = {c["id"]: sum(1 for r in row_items if c["id"] in cells[r["id"]]) for c in col_items}
    return {
        "rows": [g.brief(r["id"]) for r in row_items],
        "cols": [g.brief(c["id"]) for c in col_items],
        "cells": {str(r): {str(c): v for c, v in rc.items()} for r, rc in cells.items()},
        "row_coverage": {str(k): v for k, v in row_cov.items()},
        "col_coverage": {str(k): v for k, v in col_cov.items()},
        "uncovered_rows": sum(1 for v in row_cov.values() if v == 0),
        "uncovered_cols": sum(1 for v in col_cov.values() if v == 0),
    }


def preset_matrix(g: Graph, key: str) -> dict:
    p = MATRIX_PRESETS[key]
    m = matrix(g, p["rows"], p["cols"], p.get("via"), p.get("share"))
    m.update({"key": key, "title": p["title"], "legend": p["legend"]})
    return m


# ------------------------------------------------------------------ 検出ルール
RULES = [
    {"code": "OBJ_NO_MAT", "title": "対応教材のない到達目標", "severity": "高",
     "hint": "到達目標に教材・スライドを直接、またはカリキュラム項目経由で関連付けてください。"},
    {"code": "OBJ_NO_EV", "title": "評価されない到達目標", "severity": "高",
     "hint": "評価項目を到達目標に直接、または到達目標に紐づく演習経由で関連付けてください。"},
    {"code": "MAT_NO_REQ", "title": "要求との関係が不明な教材", "severity": "中",
     "hint": "教材をカリキュラム項目・到達目標に関連付け、研修要求/顧客要求まで追跡できるようにしてください。"},
    {"code": "TIME", "title": "演習時間と研修時間の不整合", "severity": "高",
     "hint": "カリキュラム項目の時間、演習時間、研修全体の時間を見直してください。"},
    {"code": "CHG_IMPACT", "title": "変更要求の影響範囲", "severity": "中",
     "hint": "影響を受ける項目を確認し、必要に応じて改訂・再承認してください。"},
    {"code": "UNAPPROVED", "title": "未承認事項", "severity": "中",
     "hint": "レビュー・承認を行ってください。"},
    {"code": "UNRESOLVED", "title": "未対応事項(フィードバック・変更要求)", "severity": "中",
     "hint": "対応状況を更新してください。"},
    {"code": "TR_NO_CR", "title": "顧客要求に紐づかない研修要求", "severity": "低",
     "hint": "研修要求の根拠となる顧客要求を関連付けてください。"},
    {"code": "ORPHAN", "title": "関連が1件もない項目", "severity": "低",
     "hint": "トレーサビリティ確保のため関連付けを確認してください。"},
]
RULE_MAP = {r["code"]: r for r in RULES}


def _issue(rule: str, items: list[dict], message: str, detail: dict | None = None) -> dict:
    return {"rule": rule, "severity": RULE_MAP[rule]["severity"], "items": items,
            "message": message, "detail": detail or {}}


def impact(g: Graph, item_id: int, max_depth: int = 10) -> dict:
    """項目の変更影響範囲(下流トレース)。変更要求の場合は直接関連先を起点とする。"""
    if item_id not in g.items:
        return {"origin": None, "direct": [], "affected": [], "summary": {}}
    origin = g.items[item_id]
    if origin["type"] in ("CHG", "FB"):
        starts = [n["id"] for n in g.neighbors(item_id) if n["type"] not in ("CHG", "FB")]
    else:
        starts = [item_id]
    affected: dict[int, dict] = {}
    q: deque[tuple[int, int, list[int]]] = deque()
    for s in starts:
        p = [item_id, s] if s != item_id else [item_id]
        if s != item_id:
            affected[s] = {"depth": 1, "path": p, "relation": "直接"}
        q.append((s, 1 if s != item_id else 0, p))
    while q:
        cur, depth, path = q.popleft()
        if depth >= max_depth:
            continue
        r_cur = RANK[g.items[cur]["type"]]
        for n in sorted(g.adj.get(cur, ())):
            t = g.items[n]["type"]
            if n == item_id or t in ("CHG", "FB") or n in affected:
                continue
            if RANK[t] > r_cur or (t == g.items[cur]["type"]):
                affected[n] = {"depth": depth + 1, "path": path + [n], "relation": "波及"}
                q.append((n, depth + 1, path + [n]))
    # 上流の文脈(変更対象が満たしている要求)も参考として示す
    upstream: dict[int, list[int]] = {}
    for s in starts:
        for uid, p in g.trace(s, "up", {"TR", "OBJ", "CUR", "MAT", "EX"}, {"CR", "TR"}).items():
            upstream.setdefault(uid, p)
    rows = []
    for n, info in sorted(affected.items(), key=lambda kv: (kv[1]["depth"], C.DISPLAY_ORDER.index(g.items[kv[0]]["type"]), g.items[kv[0]]["uid"])):
        b = g.brief(n)
        b.update({"depth": info["depth"], "relation": info["relation"], "path": g.path_uids(info["path"]),
                  "needs_reapproval": g.items[n]["status"] == "承認済"})
        rows.append(b)
    by_type: dict[str, int] = {}
    for r in rows:
        by_type[r["type"]] = by_type.get(r["type"], 0) + 1
    return {
        "origin": g.brief(item_id),
        "affected": rows,
        "upstream": [g.brief(u) | {"path": g.path_uids(p)} for u, p in upstream.items()],
        "summary": {"total": len(rows), "by_type": by_type,
                    "approved_affected": sum(1 for r in rows if r["needs_reapproval"]),
                    "minutes_affected": sum((r["minutes"] or 0) for r in rows if r["type"] in ("CUR",))},
    }


def time_check(g: Graph, project: dict) -> dict:
    curs = g.of_type("CUR")
    exs = g.of_type("EX")
    total = project.get("total_minutes")
    cur_sum = sum(c.get("minutes") or 0 for c in curs)
    ex_sum = sum(e.get("minutes") or 0 for e in exs)
    per_cur = []
    for c in curs:
        linked_ex = g.neighbors(c["id"], {"EX"})
        exm = sum(e.get("minutes") or 0 for e in linked_ex)
        per_cur.append({**g.brief(c["id"]), "exercise_minutes": exm, "exercises": [e["uid"] for e in linked_ex],
                        "over": c.get("minutes") is not None and exm > (c.get("minutes") or 0)})
    return {"total_minutes": total, "curriculum_minutes": cur_sum, "exercise_minutes": ex_sum,
            "per_curriculum": per_cur,
            "exercise_ratio": round(ex_sum / total, 3) if total else None}


def run_rules(g: Graph, project: dict) -> list[dict]:
    issues: list[dict] = []
    b = g.brief

    for o in g.of_type("OBJ"):
        if not g.trace(o["id"], "down", {"CUR"}, {"MAT"}):
            issues.append(_issue("OBJ_NO_MAT", [b(o["id"])], f"{o['uid']}「{o['title']}」に対応する教材がありません。"))
    for o in g.of_type("OBJ"):
        if not g.trace(o["id"], "down", {"EX"}, {"EV"}):
            issues.append(_issue("OBJ_NO_EV", [b(o["id"])], f"{o['uid']}「{o['title']}」を評価する評価項目がありません。"))
    for m in g.of_type("MAT"):
        if not g.trace(m["id"], "up", {"CUR", "OBJ", "TR"}, {"TR", "CR"}):
            issues.append(_issue("MAT_NO_REQ", [b(m["id"])],
                                 f"{m['uid']}「{m['title']}」から研修要求・顧客要求へ追跡できません。"))

    # 時間整合
    tc = time_check(g, project)
    total = tc["total_minutes"]
    for pc in tc["per_curriculum"]:
        if pc["minutes"] is None:
            issues.append(_issue("TIME", [{k: pc[k] for k in ("id", "uid", "type", "title", "status", "progress", "minutes")}],
                                 f"{pc['uid']}「{pc['title']}」の時間が未設定です。"))
        elif pc["over"]:
            issues.append(_issue("TIME", [{k: pc[k] for k in ("id", "uid", "type", "title", "status", "progress", "minutes")}],
                                 f"{pc['uid']}「{pc['title']}」の演習時間合計 {pc['exercise_minutes']}分 が"
                                 f"カリキュラム項目の時間 {pc['minutes']}分 を超えています。",
                                 {"exercise_minutes": pc["exercise_minutes"], "curriculum_minutes": pc["minutes"]}))
    for e in g.of_type("EX"):
        if e.get("minutes") is None:
            issues.append(_issue("TIME", [b(e["id"])], f"{e['uid']}「{e['title']}」の演習時間が未設定です。"))
        if not g.neighbors(e["id"], {"CUR"}):
            issues.append(_issue("TIME", [b(e["id"])],
                                 f"{e['uid']}「{e['title']}」がカリキュラム項目に割り当てられていないため、時間配分を確認できません。"))
    if total is None:
        issues.append(_issue("TIME", [], "研修全体の時間(分)が未設定です。プロジェクト設定で入力してください。"))
    else:
        if tc["curriculum_minutes"] != total:
            diff = tc["curriculum_minutes"] - total
            issues.append(_issue("TIME", [], f"カリキュラム項目の合計 {tc['curriculum_minutes']}分 が研修時間 {total}分 と"
                                 f"一致しません(差 {diff:+d}分)。",
                                 {"curriculum_minutes": tc["curriculum_minutes"], "total_minutes": total}))
        if tc["exercise_minutes"] > total:
            issues.append(_issue("TIME", [], f"演習時間の合計 {tc['exercise_minutes']}分 が研修時間 {total}分 を超えています。",
                                 {"exercise_minutes": tc["exercise_minutes"], "total_minutes": total}))

    # 変更要求の影響
    for chg in g.of_type("CHG"):
        if chg["progress"] in ("対応済", "対象外") or chg["status"] == "廃止":
            continue
        im = impact(g, chg["id"])
        msg = (f"{chg['uid']}「{chg['title']}」の影響: {im['summary']['total']}件"
               f"(うち承認済 {im['summary']['approved_affected']}件は再承認が必要)")
        if not im["affected"]:
            msg = f"{chg['uid']}「{chg['title']}」の影響先が関連付けられていません。影響範囲を特定してください。"
        issues.append(_issue("CHG_IMPACT", [b(chg["id"])] + im["affected"], msg, {"summary": im["summary"]}))

    for i in g.of_type(*C.DISPLAY_ORDER):
        if i["status"] in C.UNAPPROVED_STATUSES:
            issues.append(_issue("UNAPPROVED", [b(i["id"])], f"{i['uid']}「{i['title']}」は{i['status']}です。"))
    for i in g.of_type("FB", "CHG"):
        if i["progress"] in C.OPEN_PROGRESSES and i["status"] != "廃止":
            issues.append(_issue("UNRESOLVED", [b(i["id"])], f"{i['uid']}「{i['title']}」は{i['progress']}です。"))
    for t in g.of_type("TR"):
        if not g.neighbors(t["id"], {"CR"}):
            issues.append(_issue("TR_NO_CR", [b(t["id"])], f"{t['uid']}「{t['title']}」の根拠となる顧客要求がありません。"))
    for i in g.of_type(*C.DISPLAY_ORDER):
        if not g.adj.get(i["id"]):
            issues.append(_issue("ORPHAN", [b(i["id"])], f"{i['uid']}「{i['title']}」に関連がありません。"))
    return issues


def analyze(items: list[dict], links: list[dict], project: dict) -> dict:
    g = Graph(items, links)
    issues = run_rules(g, project)
    counts = {r["code"]: 0 for r in RULES}
    for i in issues:
        counts[i["rule"]] += 1
    return {"rules": RULES, "issues": issues, "counts": counts, "time": time_check(g, project)}


def dashboard(items: list[dict], links: list[dict], project: dict) -> dict:
    g = Graph(items, links)
    live = list(g.items.values())
    by_type = {t: sum(1 for i in live if i["type"] == t) for t in C.DISPLAY_ORDER}
    by_status = {s: sum(1 for i in live if i["status"] == s) for s in C.STATUSES}
    a = analyze(items, links, project)
    cov = {}
    for key in MATRIX_PRESETS:
        m = preset_matrix(g, key)
        n = len(m["rows"])
        cov[key] = {"title": m["title"], "rows": n, "covered": n - m["uncovered_rows"],
                    "rate": round((n - m["uncovered_rows"]) / n, 3) if n else None}
    return {"by_type": by_type, "by_status": by_status, "links": len(g.link_of),
            "issue_counts": a["counts"], "time": a["time"], "coverage": cov}
