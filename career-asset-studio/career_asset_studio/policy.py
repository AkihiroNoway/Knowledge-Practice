"""公開範囲の制御。

すべての出力は View を通してデータを読む。View が読者(audience)に応じて
項目・フィールドを除外するため、生成処理の側で公開可否を判断する必要がない。

判定の優先順位:
1. confidential(勤務先・顧客の機密)= True の項目は public / application から常に除外
2. visibility による除外(public は "public" のみ、application は "public" と "application")
3. private_only フィールド(登録番号・評価者氏名・非公開メモ等)は private 以外で除去
4. 勤務先名の置換(disclose_org = False のとき公開用表記へ)
5. 評価の原文引用は、本人の同意(consent_to_publish)がない限り private 以外で除去
6. 伏せ字語(profile.redact_terms)を private 以外で「[非開示]」に置換(render 時)
"""

from __future__ import annotations

import copy
import re

from .schema import COLLECTIONS, PROFILE_FIELDS
from .store import Store, collection_of

REDACTED = "[非開示]"
ORDER = {"public": 0, "application": 1, "private": 2}


def is_allowed(item: dict, audience: str) -> bool:
    if audience == "private":
        return True
    if item.get("confidential"):
        return False
    vis = item.get("visibility") or "private"  # 未設定は安全側に倒す
    return ORDER.get(vis, 2) <= ORDER[audience]


def _strip_fields(item: dict, collection: str, audience: str) -> dict:
    out = copy.deepcopy(item)
    if audience == "private":
        return out
    for f in COLLECTIONS[collection]["fields"]:
        if f.get("private_only"):
            out.pop(f["name"], None)
    if collection == "positions" and not item.get("disclose_org"):
        out["organization"] = item.get("organization_public") or "(勤務先名非開示)"
    if collection == "evaluations" and not item.get("consent_to_publish"):
        out.pop("quote", None)
    return out


class View:
    """読者に応じて絞り込んだ読み取り専用のデータ視点。"""

    def __init__(self, store: Store, audience: str):
        if audience not in ORDER:
            raise ValueError(f"未知の読者区分: {audience}")
        self.store = store
        self.audience = audience
        self._items = {}
        self.excluded = []  # (collection, item) 除外された項目。漏えい検査に使う
        for col in COLLECTIONS:
            kept = []
            for it in store.items(col):
                if is_allowed(it, audience):
                    kept.append(_strip_fields(it, col, audience))
                else:
                    self.excluded.append((col, it))
            self._items[col] = kept
        self._index = {it["id"]: it for col in self._items.values() for it in col}
        prof = copy.deepcopy(store.data.get("profile", {}))
        if audience != "private":
            for f in PROFILE_FIELDS:
                if f.get("private_only"):
                    prof.pop(f["name"], None)
        self.profile = prof

    def items(self, collection: str) -> list[dict]:
        return self._items[collection]

    def get(self, item_id: str) -> dict | None:
        return self._index.get(item_id)

    def related(self, item_id: str, collection: str | None = None) -> list[dict]:
        out = []
        for rid in self.store.linked_ids(item_id):
            it = self._index.get(rid)
            if it is None:
                continue
            if collection and collection_of(rid) != collection:
                continue
            out.append(it)
        return out

    def display_name(self) -> str:
        p = self.store.data.get("profile", {})
        if self.audience == "private":
            return p.get("name") or p.get("name_public") or ""
        return p.get("name_public") or ""

    # ---------------- 伏せ字と漏えい検査 ----------------
    def redact_terms(self) -> list[str]:
        terms = self.store.data.get("profile", {}).get("redact_terms") or []
        return sorted({t.strip() for t in terms if t and t.strip()}, key=len, reverse=True)

    def redact(self, text: str) -> str:
        if self.audience == "private" or not text:
            return text
        for t in self.redact_terms():
            text = re.sub(re.escape(t), REDACTED, text, flags=re.IGNORECASE)
        return text

    def leak_check(self, rendered_text: str) -> list[str]:
        """出力に、除外したはずの語が残っていないか調べる。"""
        if self.audience == "private":
            return []
        problems = []
        low = rendered_text.lower()
        for t in self.redact_terms():
            if t.lower() in low:
                problems.append(f"伏せ字語「{t}」が出力に残っています")
        for col, it in self.excluded:
            if not it.get("confidential"):
                continue
            title = it.get(COLLECTIONS[col]["title_field"]) or ""
            if len(title) >= 4 and title.lower() in low:
                problems.append(
                    f"機密項目「{title}」({COLLECTIONS[col]['label']})の名称が、"
                    "他の項目の本文を通じて出力に含まれています"
                )
        for it in self.store.items("positions"):
            org = (it.get("organization") or "").strip()
            if not it.get("disclose_org") and len(org) >= 2 and org.lower() in low:
                problems.append(f"非開示の勤務先名「{org}」が出力に含まれています")
        return sorted(set(problems))
