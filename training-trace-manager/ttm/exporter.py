"""研修プロジェクトの Excel 出力。"""
from __future__ import annotations

from . import analysis as A
from . import constants as C
from .store import Store, now
from .xlsx import Workbook, col_letter

ACTION_LABELS = {"create": "作成", "update": "更新", "delete": "削除", "restore": "復元", "import": "取込",
                 **C.APPROVAL_ACTION_LABELS}
ENTITY_LABELS = {"item": "項目", "link": "関連", "project": "プロジェクト", "baseline": "ベースライン"}


def _fmt(v) -> str:
    if v is None:
        return ""
    if isinstance(v, dict):
        return "; ".join(f"{k}={x}" for k, x in v.items())
    if isinstance(v, bool):
        return "はい" if v else "いいえ"
    return str(v)


def _attrs_text(item: dict) -> str:
    fields = {f["key"]: f["label"] for f in C.TYPE_MAP[item["type"]]["fields"]}
    return "\n".join(f"{fields.get(k, k)}: {v}" for k, v in (item.get("attrs") or {}).items())


def build_workbook(store: Store, project_id: int) -> tuple[bytes, str]:
    project = store.get_project(project_id)
    items = store.list_items(project_id)
    links = store.list_links(project_id)
    g = A.Graph(items, links)
    result = A.analyze(items, links, project)
    wb = Workbook(title=f"{project['name']} トレーサビリティ")

    # 1. 概要
    sh = wb.add_sheet("概要")
    sh.set_widths([24, 70])
    sh.append([f"{project['name']} トレーサビリティ管理表"], "title")
    sh.blank()
    rows = [
        ("研修コード", project["code"]), ("研修名", project["name"]), ("顧客", project["customer"]),
        ("概要", project["description"]), ("研修時間(分)", project["total_minutes"]),
        ("日数", project["days"]),
        ("データ区分", "サンプルデータ(実データではありません)" if project["is_sample"] else "実データ"),
        ("出力日時", now()), ("出力元", f"{C.APP_NAME} v{C.APP_VERSION}"),
    ]
    for k, v in rows:
        sh.append([k, v], ["label", "warn" if (k == "データ区分" and project["is_sample"]) else "wrap"])
    sh.blank()
    sh.append(["種別", "件数"], "header")
    for t in C.DISPLAY_ORDER:
        sh.append([C.TYPE_MAP[t]["label"], sum(1 for i in items if i["type"] == t)], ["wrap", "number"])
    sh.append(["関連(リンク)", len(g.link_of)], ["wrap", "number"])
    sh.blank()
    sh.append(["検出ルール", "件数"], "header")
    for r in A.RULES:
        n = result["counts"][r["code"]]
        sh.append([f"[{r['severity']}] {r['title']}", n], ["wrap", "number"])
    tc = result["time"]
    sh.blank()
    sh.append(["時間集計", "分"], "header")
    sh.append(["研修時間(設定値)", tc["total_minutes"]], ["wrap", "number"])
    sh.append(["カリキュラム項目 合計", tc["curriculum_minutes"]], ["wrap", "number"])
    sh.append(["演習 合計", tc["exercise_minutes"]], ["wrap", "number"])

    # 2. 項目一覧
    sh = wb.add_sheet("項目一覧")
    head = ["ID", "種別", "タイトル", "説明", "承認状態", "対応状況", "優先度", "担当者", "時間(分)",
            "タグ", "追加属性", "関連先", "版", "承認者", "承認日時", "更新日時"]
    sh.append(head, "header")
    sh.set_widths([14, 14, 34, 50, 11, 10, 7, 12, 9, 16, 30, 30, 5, 12, 20, 20])
    for i in g.of_type(*C.DISPLAY_ORDER):
        rel = ", ".join(n["uid"] for n in g.neighbors(i["id"]))
        sh.append([i["uid"], C.TYPE_MAP[i["type"]]["label"], i["title"], i["description"], i["status"],
                   i["progress"], i["priority"], i["owner"], i["minutes"], i["tags"], _attrs_text(i), rel,
                   i["version"], i["approved_by"] or "", i["approved_at"] or "", i["updated_at"]],
                  ["wrap"] * 8 + ["number"] + ["wrap"] * 3 + ["number"] + ["wrap"] * 3)
    sh.freeze = (1, 1)
    sh.autofilter = f"A1:{col_letter(len(head) - 1)}{len(sh.rows)}"

    # 3. 関連一覧
    sh = wb.add_sheet("関連一覧")
    head = ["関連元ID", "関連元種別", "関連元タイトル", "関連種別", "関連先ID", "関連先種別", "関連先タイトル", "備考"]
    sh.append(head, "header")
    sh.set_widths([14, 14, 34, 10, 14, 14, 34, 24])
    for l in sorted(links, key=lambda x: (x["source_uid"], x["target_uid"])):
        s, t = g.items[l["source_id"]], g.items[l["target_id"]]
        sh.append([s["uid"], C.TYPE_MAP[s["type"]]["label"], s["title"], l["kind"],
                   t["uid"], C.TYPE_MAP[t["type"]]["label"], t["title"], l["note"]], "wrap")
    sh.freeze = (1, 0)
    sh.autofilter = f"A1:{col_letter(len(head) - 1)}{len(sh.rows)}"

    # 4-6. 対応表
    for key, name in (("req_mat", "対応表_要求×教材"), ("mat_ex", "対応表_教材×演習"), ("ex_ev", "対応表_演習×評価")):
        m = A.preset_matrix(g, key)
        sh = wb.add_sheet(name)
        sh.append([m["title"]], "title")
        sh.append([m["legend"] + " / 網掛け行: 対応なし"], "normal")
        head = ["ID", "タイトル", "対応数"] + [c["uid"] for c in m["cols"]]
        sh.append(head, "header")
        sh.append(["", "(列タイトル)", ""] + [c["title"] for c in m["cols"]], "subtle")
        for r in m["rows"]:
            cells = m["cells"][str(r["id"])]
            cov = m["row_coverage"][str(r["id"])]
            base = "warn" if cov == 0 else "wrap"
            vals = [r["uid"], r["title"], cov]
            styles = [base, base, "number"]
            for c in m["cols"]:
                cell = cells.get(str(c["id"]))
                vals.append("●" if cell and cell["mark"] == "direct" else ("○" if cell else ""))
                styles.append("mark")
            sh.append(vals, styles)
        sh.append(["", "列ごとの対応数", ""] + [m["col_coverage"][str(c["id"])] for c in m["cols"]],
                  ["subtle", "subtle", "subtle"] + ["number"] * len(m["cols"]))
        sh.set_widths([14, 36, 8] + [11] * len(m["cols"]))
        sh.freeze = (4, 3)

    # 7. 検出結果
    sh = wb.add_sheet("検出結果")
    head = ["No", "重要度", "検出ルール", "対象ID", "対象タイトル", "内容", "対処の目安"]
    sh.append(head, "header")
    sh.set_widths([5, 7, 28, 16, 30, 60, 40])
    for n, iss in enumerate(result["issues"], start=1):
        rule = A.RULE_MAP[iss["rule"]]
        first = iss["items"][0] if iss["items"] else {}
        sh.append([n, iss["severity"], rule["title"], first.get("uid", "(全体)"), first.get("title", ""),
                   iss["message"], rule["hint"]],
                  ["number", "warn" if iss["severity"] == "高" else "center", "wrap", "wrap", "wrap", "wrap", "wrap"])
    sh.freeze = (1, 0)
    sh.autofilter = f"A1:{col_letter(len(head) - 1)}{len(sh.rows)}"

    # 8. 変更影響
    sh = wb.add_sheet("変更影響")
    head = ["変更要求ID", "変更要求", "変更要求の状態", "影響項目ID", "種別", "タイトル", "関係", "深さ",
            "影響項目の承認状態", "再承認要否", "追跡経路"]
    sh.append(head, "header")
    sh.set_widths([14, 28, 12, 14, 14, 30, 7, 5, 12, 9, 48])
    for chg in g.of_type("CHG"):
        im = A.impact(g, chg["id"])
        st = f"{chg['status']} / {chg['progress']}"
        if not im["affected"]:
            sh.append([chg["uid"], chg["title"], st, "(影響先未設定)", "", "", "", "", "", "", ""], "wrap")
        for a in im["affected"]:
            sh.append([chg["uid"], chg["title"], st, a["uid"], C.TYPE_MAP[a["type"]]["label"], a["title"],
                       a["relation"], a["depth"], a["status"], "要" if a["needs_reapproval"] else "",
                       " → ".join(a["path"])],
                      ["wrap"] * 7 + ["number", "wrap", "center", "wrap"])
    sh.freeze = (1, 1)
    sh.autofilter = f"A1:{col_letter(len(head) - 1)}{len(sh.rows)}"

    # 9. 未承認・未対応
    sh = wb.add_sheet("未承認・未対応")
    head = ["区分", "ID", "種別", "タイトル", "承認状態", "対応状況", "担当者", "更新日時"]
    sh.append(head, "header")
    sh.set_widths([10, 14, 14, 36, 11, 10, 12, 20])
    for i in g.of_type(*C.DISPLAY_ORDER):
        if i["status"] in C.UNAPPROVED_STATUSES:
            sh.append(["未承認", i["uid"], C.TYPE_MAP[i["type"]]["label"], i["title"], i["status"], i["progress"],
                       i["owner"], i["updated_at"]], "wrap")
    for i in g.of_type("FB", "CHG"):
        if i["progress"] in C.OPEN_PROGRESSES and i["status"] != "廃止":
            sh.append(["未対応", i["uid"], C.TYPE_MAP[i["type"]]["label"], i["title"], i["status"], i["progress"],
                       i["owner"], i["updated_at"]], "wrap")
    sh.freeze = (1, 0)
    sh.autofilter = f"A1:{col_letter(len(head) - 1)}{len(sh.rows)}"

    # 10. 変更履歴
    sh = wb.add_sheet("変更履歴")
    head = ["No", "日時", "対象", "ID・名称", "操作", "実施者", "変更内容", "コメント"]
    sh.append(head, "header")
    sh.set_widths([7, 20, 10, 26, 10, 12, 60, 30])
    for h in store.list_history(project_id, limit=5000):
        diff = "\n".join(f"{d['label']}: {_fmt(d['before'])} → {_fmt(d['after'])}" for d in (h["diff"] or []))
        sh.append([h["id"], h["at"], ENTITY_LABELS.get(h["entity"], h["entity"]), h["uid"],
                   ACTION_LABELS.get(h["action"], h["action"]), h["actor"], diff, h["comment"]],
                  ["number"] + ["wrap"] * 7)
    sh.freeze = (1, 0)
    sh.autofilter = f"A1:{col_letter(len(head) - 1)}{len(sh.rows)}"

    stamp = now()[:16].replace(":", "").replace("-", "").replace("T", "_")
    prefix = "SAMPLE_" if project["is_sample"] else ""
    return wb.to_bytes(), f"{prefix}{project['code']}_traceability_{stamp}.xlsx"
