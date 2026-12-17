"""品質チェック(ルールベース。外部 API 不使用)。

重大度
- error   : 承認(approved)へ進めない不備
- warning : レビューで確認すべき疑い
- info    : 改善の参考
"""
from __future__ import annotations

import re
from itertools import combinations

from . import textutil as tu

ERROR, WARNING, INFO = "error", "warning", "info"

CHECK_CATALOG = {
    "E001": (ERROR, "必須項目の未入力"),
    "E002": (ERROR, "正答が設定されていない"),
    "E003": (ERROR, "正答が複数ある(解答の一意性違反)"),
    "E004": (ERROR, "選択肢の重複(同一内容)"),
    "E005": (ERROR, "選択肢ラベルの重複"),
    "E006": (ERROR, "解説で示す正答と設定正答の不一致"),
    "E007": (ERROR, "オリジナル作問の宣言・作問根拠の未記入"),
    "E008": (ERROR, "同一問題の重複"),
    "W101": (WARNING, "選択肢が酷似している"),
    "W102": (WARNING, "誤答選択肢の解説が未入力"),
    "W103": (WARNING, "選択肢解説と正誤の矛盾の疑い"),
    "W104": (WARNING, "問題内の表記揺れ"),
    "W105": (WARNING, "類似問題の疑い"),
    "W106": (WARNING, "推定難易度が未設定"),
    "W107": (WARNING, "選択肢数が試験形式と異なる"),
    "I201": (INFO, "推奨表記と異なる表記"),
    "I202": (INFO, "全角英数字・半角カナの混在"),
    "I203": (INFO, "句読点の混在(、。と,.)"),
    "I204": (INFO, "正答選択肢だけが極端に長い"),
    "I205": (INFO, "「すべて」「いずれでもない」型の選択肢"),
    "I206": (INFO, "推定難易度と実測難易度の乖離"),
}

NEGATIVE_STEM = re.compile(r"(適切でない|誤っている|正しくない|該当しない|含まれない|不適切な|当てはまらない|でないもの)")
ANSWER_IN_EXPL = re.compile(
    r"(?:正解|正答|答え)\s*(?:は|:|：)\s*[「『(（]?\s*([ア-ンＡ-Ｚa-zA-Z0-9０-９])\s*[」』)）]?")
NEG_WORDS = ("誤り", "誤っ", "不適切", "正しくない", "適切でない", "該当しない")
POS_WORDS = ("正しい", "適切", "正解", "該当する")
CATCHALL = re.compile(r"(上記のすべて|すべて正しい|いずれも正しい|いずれでもない|上記以外|どれも)")


def _issue(code, q, message, field="", related=None):
    sev, title = CHECK_CATALOG[code]
    return {
        "severity": sev, "code": code, "title": title, "message": message, "field": field,
        "question_id": q.get("id"), "public_id": q.get("public_id", ""), "related": related or [],
    }


def _has_any(text: str, words) -> bool:
    return any(w in (text or "") for w in words)


def _rationale_polarity(text: str) -> int:
    """選択肢解説が「正しい」側(+1)か「誤り」側(-1)か。判定不能 0。

    否定語を先に判定し、否定語を除いた残りで肯定語を判定する(「正しくない」対策)。
    """
    t = text or ""
    neg = _has_any(t, NEG_WORDS)
    stripped = t
    for w in NEG_WORDS:
        stripped = stripped.replace(w, "")
    pos = _has_any(stripped, POS_WORDS)
    if neg and not pos:
        return -1
    if pos and not neg:
        return 1
    return 0


def check_question(q: dict, settings: dict | None = None, expected_choices: int | None = None,
                   measured_level: int | None = None) -> list[dict]:
    """1問の品質チェック。"""
    settings = settings or {}
    issues: list[dict] = []
    choices = q.get("choices") or []

    # E001 必須項目
    required = [("stem", "問題文"), ("explanation", "解説"), ("learning_objective", "学習目標")]
    for key, name in required:
        if not (q.get(key) or "").strip():
            issues.append(_issue("E001", q, f"{name}が未入力です。", key))
    if not q.get("syllabus_item_id"):
        issues.append(_issue("E001", q, "出題分野・シラバス項目が未選択です。", "syllabus_item_id"))
    if len(choices) < 2:
        issues.append(_issue("E001", q, "選択肢が2つ未満です。", "choices"))
    for i, c in enumerate(choices):
        if not (c.get("text") or "").strip():
            issues.append(_issue("E001", q, f"選択肢 {c.get('label') or i + 1} の本文が空です。", "choices"))

    # E002/E003 一意性
    correct = [c for c in choices if c.get("is_correct")]
    if choices and not correct:
        issues.append(_issue("E002", q, "正答の選択肢が指定されていません。", "choices"))
    elif len(correct) > 1:
        labels = "、".join(c.get("label", "?") for c in correct)
        issues.append(_issue("E003", q, f"正答が複数指定されています({labels})。単一正答形式では1つにしてください。", "choices"))

    # E005 ラベル重複
    labels = [(c.get("label") or "").strip() for c in choices]
    dup_labels = {l for l in labels if l and labels.count(l) > 1}
    if dup_labels:
        issues.append(_issue("E005", q, f"選択肢ラベルが重複しています: {'、'.join(sorted(dup_labels))}", "choices"))

    # E004/W101 選択肢重複・酷似
    th = float(settings.get("similar_choice_threshold", 0.85))
    for a, b in combinations(range(len(choices)), 2):
        ta, tb = choices[a].get("text") or "", choices[b].get("text") or ""
        if not ta.strip() or not tb.strip():
            continue
        la, lb = choices[a].get("label", a + 1), choices[b].get("label", b + 1)
        if tu.normalize(ta) == tu.normalize(tb):
            issues.append(_issue("E004", q, f"選択肢 {la} と {lb} が同一内容です(空白・全半角・句読点の差を除く)。", "choices"))
        else:
            r = tu.ratio(ta, tb)
            if r >= th and min(len(tu.normalize(ta)), len(tu.normalize(tb))) >= 12:
                issues.append(_issue("W101", q, f"選択肢 {la} と {lb} の類似度が {r:.2f} です。識別できる差か確認してください。", "choices"))

    # W102 誤答解説
    for c in choices:
        if not c.get("is_correct") and not (c.get("rationale") or "").strip():
            issues.append(_issue("W102", q, f"誤答選択肢 {c.get('label')} の解説が未入力です。", "choices"))

    # E006 解説中の正答表記
    if len(correct) == 1:
        clabel = tu.normalize(correct[0].get("label") or "")
        for m in ANSWER_IN_EXPL.finditer(q.get("explanation") or ""):
            said = tu.normalize(m.group(1))
            known = {tu.normalize(l) for l in labels if l}
            if said in known and said != clabel:
                issues.append(_issue("E006", q,
                                     f"解説に「{m.group(0).strip()}」とありますが、設定正答は {correct[0].get('label')} です。",
                                     "explanation"))

    # W103 選択肢解説の極性
    negative_stem = bool(NEGATIVE_STEM.search(q.get("stem") or ""))
    for c in choices:
        pol = _rationale_polarity(c.get("rationale") or "")
        if pol == 0:
            continue
        # 肯定形の問い: 正答=正しい記述、誤答=誤った記述。否定形の問いはその逆。
        statement_true = c.get("is_correct") != negative_stem
        if (statement_true and pol < 0) or (not statement_true and pol > 0):
            kind = "正答" if c.get("is_correct") else "誤答"
            form = "否定形" if negative_stem else "肯定形"
            issues.append(_issue("W103", q,
                                 f"選択肢 {c.get('label')}({kind})の解説の記述が、{form}の問いにおける正誤と逆の可能性があります。",
                                 "choices"))

    # E007 オリジナリティ
    if not q.get("originality_declared"):
        issues.append(_issue("E007", q, "「公開された出題範囲に基づくオリジナル問題である」旨の宣言がありません。", "originality_declared"))
    if not (q.get("originality_basis") or "").strip():
        issues.append(_issue("E007", q, "作問根拠(参照した出題範囲・公式資料など)が未記入です。", "originality_basis"))

    # W106 推定難易度
    if not q.get("estimated_difficulty"):
        issues.append(_issue("W106", q, "作問時の推定難易度(1〜5)を設定してください。", "estimated_difficulty"))

    # W107 選択肢数
    if expected_choices and choices and len(choices) != expected_choices and q.get("exam_code") != "FE":
        issues.append(_issue("W107", q, f"選択肢数が {len(choices)} です(試験形式の既定は {expected_choices})。", "choices"))

    # 表記
    issues.extend(_style_issues(q, settings))

    # I204 長さ偏り
    if len(correct) == 1 and len(choices) >= 3:
        lens = [len(tu.normalize(c.get("text") or "")) for c in choices]
        cl = len(tu.normalize(correct[0].get("text") or ""))
        others = [l for c, l in zip(choices, lens) if not c.get("is_correct")]
        if others and cl > max(others) and cl >= 1.5 * (sum(others) / len(others)) and cl >= 15:
            issues.append(_issue("I204", q, "正答選択肢だけが他より著しく長く、手掛かりになる可能性があります。", "choices"))

    # I205
    for c in choices:
        if CATCHALL.search(c.get("text") or ""):
            issues.append(_issue("I205", q, f"選択肢 {c.get('label')} は全肯定・全否定型です。意図的か確認してください。", "choices"))

    # I206 難易度乖離
    est = q.get("estimated_difficulty")
    if est and measured_level and abs(int(est) - int(measured_level)) >= 2:
        issues.append(_issue("I206", q, f"推定難易度 {est} に対し実測難易度 {measured_level} です。推定の見直しを検討してください。",
                             "estimated_difficulty"))
    return issues


def _all_text_fields(q: dict) -> list[tuple[str, str]]:
    fields = [("stem", q.get("stem") or ""), ("explanation", q.get("explanation") or ""),
              ("learning_objective", q.get("learning_objective") or ""), ("prerequisites", q.get("prerequisites") or "")]
    for c in q.get("choices") or []:
        fields.append(("choices", c.get("text") or ""))
        fields.append(("choices", c.get("rationale") or ""))
    return fields


def _style_issues(q: dict, settings: dict) -> list[dict]:
    out = []
    rules = tu.parse_style_rules(settings.get("style_rules", ""))
    texts = _all_text_fields(q)
    whole = "\n".join(t for _, t in texts)
    for pref, variants in rules:
        found = [v for v in variants if tu.find_variant(whole, pref, v)]
        if not found:
            continue
        # 推奨表記が揺れ表記の一部(サーバ ⊂ サーバー)のとき、揺れ部分を除いて推奨表記の出現を確認
        pref_used = pref in _remove_all(whole, found)
        if pref_used:
            out.append(_issue("W104", q, f"「{pref}」と「{'」「'.join(found)}」が混在しています。", "style"))
        else:
            out.append(_issue("I201", q, f"「{'」「'.join(found)}」は推奨表記「{pref}」と異なります。", "style"))
    code_free = re.sub(r"```.*?```", "", whole, flags=re.S)
    fw = sorted(set(tu.FULLWIDTH_ALNUM.findall(code_free)))
    hk = sorted(set(tu.HALFWIDTH_KANA.findall(code_free)))
    if fw or hk:
        sample = "".join((fw + hk)[:8])
        out.append(_issue("I202", q, f"全角英数字または半角カナが含まれます: {sample}", "style"))
    jp_punct = re.search(r"[、。]", code_free)
    en_punct = re.search(r"[，．]", code_free)
    if jp_punct and en_punct:
        out.append(_issue("I203", q, "「、。」と「，．」が混在しています。", "style"))
    return out


def _remove_all(text: str, words: list[str]) -> str:
    for w in sorted(words, key=len, reverse=True):
        text = text.replace(w, "\0")
    return text


def check_bank(questions: list[dict], settings: dict | None = None) -> list[dict]:
    """問題間のチェック(同一問題・類似問題)。"""
    settings = settings or {}
    th = float(settings.get("similar_stem_threshold", 0.70))
    issues = []
    prepared = []
    for q in questions:
        stem_n = tu.normalize(q.get("stem") or "")
        choice_key = tuple(sorted(tu.normalize(c.get("text") or "") for c in q.get("choices") or []))
        prepared.append((q, stem_n, choice_key, tu.ngrams(q.get("stem") or "")))
    for (qa, sa, ca, ga), (qb, sb, cb, gb) in combinations(prepared, 2):
        if not sa or not sb:
            continue
        if sa == sb and ca == cb:
            msg = f"{qa['public_id']} と {qb['public_id']} は問題文・選択肢が同一です。"
            issues.append(_issue("E008", qb, msg, "stem", [qa["public_id"]]))
            continue
        # 長さが大きく異なるものは早期除外
        if min(len(sa), len(sb)) / max(len(sa), len(sb)) < th * 0.6:
            continue
        j = tu.jaccard(ga, gb)
        if j >= th:
            same_choices = " 選択肢も同一です。" if ca == cb else ""
            msg = f"{qa['public_id']} と問題文の類似度 {j:.2f}。{same_choices}".strip()
            issues.append(_issue("W105", qb, msg, "stem", [qa["public_id"]]))
    return issues


def summarize(issues: list[dict]) -> dict:
    s = {ERROR: 0, WARNING: 0, INFO: 0}
    for i in issues:
        s[i["severity"]] += 1
    return s
