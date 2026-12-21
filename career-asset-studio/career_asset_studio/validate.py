"""データ検証。整合性・根拠の不足・誇張表現・公開リスクを検出する。

検出結果は自動修正せず、本人が判断できるよう理由と対処を示す。
"""

from __future__ import annotations

import re
from datetime import date

from .schema import (COLLECTIONS, EVIDENCE_COLLECTIONS, EXAGGERATION_TERMS,
                     SKILL_COLLECTIONS)
from .store import Store, collection_of

ERROR, WARNING, INFO = "error", "warning", "info"
SEVERITY_LABEL = {ERROR: "要修正", WARNING: "要確認", INFO: "参考"}

_DATE_RE = re.compile(r"^\d{4}(-\d{2}(-\d{2})?)?$")


def _finding(sev, item_id, collection, message, hint=""):
    return {"severity": sev, "item_id": item_id, "collection": collection,
            "message": message, "hint": hint}


def date_key(s) -> str:
    """'2024', '2024-05', '2024-05-01' を比較可能な文字列にする。"""
    if not s:
        return ""
    s = str(s)
    if len(s) == 4:
        return s + "-00-00"
    if len(s) == 7:
        return s + "-00"
    return s


def text_fields(item: dict, collection: str):
    for f in COLLECTIONS[collection]["fields"]:
        if f.get("private_only"):
            continue
        v = item.get(f["name"])
        if f["type"] in ("text", "textarea") and isinstance(v, str):
            yield f["label"], v
        elif f["type"] == "list" and isinstance(v, list):
            for x in v:
                if isinstance(x, str):
                    yield f["label"], x


def find_exaggerations(text: str) -> list[str]:
    return [t for t in EXAGGERATION_TERMS if t.lower() in (text or "").lower()]


def evidence_for_skill(store: Store, skill_id: str) -> list[dict]:
    """スキルに直接関連付けられた根拠項目。"""
    out = []
    for rid in store.linked_ids(skill_id):
        if collection_of(rid) in EVIDENCE_COLLECTIONS:
            it = store.get(rid)
            if it:
                out.append(it)
    return out


def validate(store: Store) -> list[dict]:
    out: list[dict] = []
    today = date.today().isoformat()
    ids = set()

    for col, spec in COLLECTIONS.items():
        for it in store.items(col):
            iid = it.get("id", "")
            if iid in ids:
                out.append(_finding(ERROR, iid, col, "IDが重複しています"))
            ids.add(iid)
            # 必須項目
            for f in spec["fields"]:
                v = it.get(f["name"])
                if f["required"] and (v is None or v == "" or v == []):
                    out.append(_finding(ERROR, iid, col, f"必須項目「{f['label']}」が未入力です"))
                if f["type"] == "date" and v and not _DATE_RE.match(str(v)):
                    out.append(_finding(ERROR, iid, col,
                                        f"「{f['label']}」の日付形式が不正です: {v}",
                                        "YYYY、YYYY-MM、YYYY-MM-DD のいずれかで入力してください。"))
                if f["type"] == "enum" and v and v not in f["options"]:
                    out.append(_finding(ERROR, iid, col,
                                        f"「{f['label']}」の値が選択肢にありません: {v}"))
            # 期間の前後
            s, e = it.get("start"), it.get("end")
            if s and e and date_key(e) < date_key(s):
                out.append(_finding(ERROR, iid, col, "終了が開始より前になっています"))
            # 誇張表現
            for label, text in text_fields(it, col):
                hits = find_exaggerations(text)
                if hits:
                    out.append(_finding(
                        WARNING, iid, col,
                        f"「{label}」に誇張と受け取られやすい表現があります: {'、'.join(hits)}",
                        "比較対象・数値・出典で言い換えるか、事実の記述に置き換えてください。"))
            # 機密と公開の矛盾
            if it.get("confidential") and it.get("visibility") == "public":
                out.append(_finding(INFO, iid, col,
                                    "公開可否は「公開可」ですが機密フラグが立っているため、"
                                    "公開用・応募用の出力からは除外されます"))
            if col != "jobs" and not it.get("visibility"):
                out.append(_finding(WARNING, iid, col,
                                    "公開可否が未設定のため「非公開」として扱われます"))

    # 関連付け
    for ln in store.items("links"):
        for x in (ln.get("a"), ln.get("b")):
            if not x or store.get(x) is None:
                out.append(_finding(ERROR, ln.get("id"), "links",
                                    f"関連付け先 {x} が存在しません"))

    # 実績・改善事例: 根拠と数値の条件
    for col in ("achievements", "improvements"):
        for it in store.items(col):
            iid = it["id"]
            prov = it.get("provability")
            if prov in ("A", "B", "C") and not it.get("evidence"):
                out.append(_finding(WARNING, iid, col,
                                    f"証明可能性を{prov}としていますが根拠資料が未記入です",
                                    "根拠資料の名称・所在を1行ずつ記入してください。"))
            if prov == "D":
                out.append(_finding(INFO, iid, col,
                                    "本人記録のみの実績は、応募用・公開用の出力では既定で除外されます",
                                    "根拠を集めて証明可能性を上げるか、面接で口頭説明する材料として使います。"))
            has_num = bool(it.get("metric_value")) or (col == "improvements" and it.get("after"))
            if has_num and not it.get("measurement"):
                out.append(_finding(WARNING, iid, col, "数値の測定方法・出典が未記入です",
                                    "例: 研修後アンケート(n=48)/ 作業ログの月次集計"))
            if col == "achievements" and it.get("metric_value") and not it.get("metric_unit"):
                out.append(_finding(WARNING, iid, col, "数値の単位が未記入です"))
            if col == "achievements" and it.get("metric_value") and not it.get("baseline"):
                out.append(_finding(INFO, iid, col, "比較の基準が未記入です",
                                    "改善率や比較を述べる場合は、基準値と時期を記入してください。"))
            if not any(collection_of(r) in SKILL_COLLECTIONS for r in store.linked_ids(iid)):
                out.append(_finding(INFO, iid, col, "どのスキル・知識の根拠かが関連付けられていません"))

    # スキル水準と根拠の釣り合い
    for col in SKILL_COLLECTIONS:
        for it in store.items(col):
            iid = it["id"]
            lv = int(it.get("level") or 0)
            ev = evidence_for_skill(store, iid)
            if lv >= 3 and not ev:
                out.append(_finding(WARNING, iid, col,
                                    f"水準{lv}としていますが、根拠となる実績・成果物・資格等が関連付けられていません",
                                    "根拠を関連付けるか、水準を見直してください。"))
            if lv >= 4:
                strong = [e for e in ev if e.get("provability") in ("A", "B")
                          or collection_of(e["id"]) in ("certifications", "deliverables")]
                if not strong:
                    out.append(_finding(INFO, iid, col,
                                        f"水準{lv}を第三者に示せる根拠(証明可能性A/B、資格、成果物)がありません"))
            tl = it.get("target_level")
            if tl and int(tl) < lv:
                out.append(_finding(INFO, iid, col, "目標水準が現在の水準より低くなっています"))

    # 制作物の権利
    for it in store.items("deliverables"):
        if it.get("rights") in ("employer", "client", "unknown") and it.get("visibility") == "public" \
                and not it.get("confidential"):
            out.append(_finding(WARNING, it["id"], "deliverables",
                                "権利が本人以外(または不明)の制作物が「公開可」になっています",
                                "勤務先・顧客の許諾を確認し、確認済みであれば非公開メモに記録してください。"))
        if it.get("public_url") and it.get("visibility") != "public":
            out.append(_finding(INFO, it["id"], "deliverables",
                                "公開URLがありますが公開可否が「公開可」ではありません"))

    # 第三者評価の引用同意
    for it in store.items("evaluations"):
        if it.get("quote") and it.get("visibility") in ("public", "application") \
                and not it.get("consent_to_publish"):
            out.append(_finding(INFO, it["id"], "evaluations",
                                "引用の同意が未確認のため、公開用・応募用の出力では原文を引用しません"))

    # 資格
    for it in store.items("certifications"):
        if it.get("status") == "acquired" and not it.get("acquired"):
            out.append(_finding(WARNING, it["id"], "certifications", "取得済みですが取得日が未入力です"))
        if it.get("acquired") and date_key(it["acquired"]) > today:
            out.append(_finding(WARNING, it["id"], "certifications", "取得日が未来の日付です"))
        if it.get("expires") and date_key(it["expires"]) < today and it.get("status") == "acquired":
            out.append(_finding(WARNING, it["id"], "certifications",
                                "有効期限を過ぎています。状態を「失効」にするか更新日を入力してください"))

    # プロジェクトの所属
    for it in store.items("projects"):
        if not any(collection_of(r) == "positions" for r in store.linked_ids(it["id"])):
            out.append(_finding(INFO, it["id"], "projects",
                                "どの職務経歴に属するかが関連付けられていません(職務経歴書で「その他」に分類されます)"))

    if not store.data.get("profile", {}).get("name"):
        out.append(_finding(WARNING, "profile", "profile", "プロフィールの氏名が未入力です"))

    order = {ERROR: 0, WARNING: 1, INFO: 2}
    out.sort(key=lambda f: (order[f["severity"]], f["collection"], f["item_id"] or ""))
    return out
