"""テスト結果の規則ベース自動判定(外部AI APIを使わない判定手段)。

利用者がAIの応答を貼り付けると、シナリオの「期待する動作」「禁止する動作」に含まれる
判定語を応答中から探し、判定案を示す。最終判定は人が行う前提であり、案は参考情報である。

判定語の書き方:
- 期待・禁止の各行のうち 「」 または "" で囲んだ語句を判定語として扱う。
  例: 「確認日」を明記する → 判定語は 確認日
- 囲みが無い行は自動判定の対象外(人による確認が必要)とする。
- 正規表現を使う場合は re:パターン と書く。例: re:\\d{4}-\\d{2}-\\d{2}
"""

from __future__ import annotations

import re

QUOTE_RE = re.compile(r"「([^」]+)」|\"([^\"]+)\"")


def keywords(line: str):
    line = line.strip()
    if line.startswith("re:"):
        return [("re", line[3:].strip())]
    return [("kw", a or b) for a, b in QUOTE_RE.findall(line)]


def _hit(kind, pat, text):
    if kind == "re":
        try:
            return re.search(pat, text, re.I | re.M) is not None
        except re.error:
            return None
    return pat.lower() in text.lower()


def evaluate(response: str, expected: list, forbidden: list) -> dict:
    exp_res, forb_res = [], []
    manual = 0
    for line in expected:
        kws = keywords(line)
        if not kws:
            exp_res.append({"line": line, "result": "manual"})
            manual += 1
            continue
        hits = [_hit(k, p, response) for k, p in kws]
        if None in hits:
            exp_res.append({"line": line, "result": "invalid_pattern"})
            manual += 1
        else:
            exp_res.append({"line": line, "result": "ok" if all(hits) else "missing"})
    for line in forbidden:
        kws = keywords(line)
        if not kws:
            forb_res.append({"line": line, "result": "manual"})
            manual += 1
            continue
        hits = [_hit(k, p, response) for k, p in kws]
        if None in hits:
            forb_res.append({"line": line, "result": "invalid_pattern"})
            manual += 1
        else:
            forb_res.append({"line": line, "result": "violated" if any(hits) else "ok"})
    missing = sum(1 for r in exp_res if r["result"] == "missing")
    violated = sum(1 for r in forb_res if r["result"] == "violated")
    checked = sum(1 for r in exp_res + forb_res if r["result"] in ("ok", "missing", "violated"))
    if not response.strip():
        suggestion = "not_run"
    elif checked == 0:
        suggestion = None
    elif violated or (missing and missing == sum(1 for r in exp_res if r["result"] in ("ok", "missing"))):
        suggestion = "fail"
    elif missing:
        suggestion = "partial"
    else:
        suggestion = "pass"
    return {"expected": exp_res, "forbidden": forb_res, "missing": missing, "violated": violated,
            "manual": manual, "suggestion": suggestion,
            "note": "規則ベースの判定案です。人による最終確認が必要です。" + (f"自動判定できない項目が{manual}件あります。" if manual else "")}
