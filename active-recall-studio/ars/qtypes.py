"""問題形式の定義(表示名・解答ガイド・自己説明の問い)."""

from __future__ import annotations

QTYPES: list[dict] = [
    {
        "code": "definition",
        "label": "用語の定義",
        "guide": "用語を自分の言葉で定義してください。何であり、何でないか(範囲・境界)も示してください。",
        "explain": "その定義で、似た用語とどう区別できますか。",
    },
    {
        "code": "principle",
        "label": "原理の説明",
        "guide": "なぜそうなるのか、仕組みと因果関係を順を追って説明してください。",
        "explain": "その原理が成り立つ条件、成り立たない条件は何ですか。",
    },
    {
        "code": "example",
        "label": "具体例の提示",
        "guide": "具体例を挙げ、その例がなぜ該当するのかを説明してください。",
        "explain": "該当しない例(反例)を1つ挙げると、どのような違いがありますか。",
    },
    {
        "code": "comparison",
        "label": "類似概念の比較",
        "guide": "共通点と相違点を、観点(目的・仕組み・用途など)ごとに整理してください。",
        "explain": "どのような場面で、どちらを選ぶべきですか。",
    },
    {
        "code": "diagram",
        "label": "図の説明",
        "guide": "図の構成要素、要素間の関係、図全体が表している内容を説明してください。",
        "explain": "図の一部を変えると、全体にどのような影響がありますか。",
    },
    {
        "code": "procedure",
        "label": "手順の再現",
        "guide": "手順を順番に書き出し、各手順の目的も添えてください。",
        "explain": "順序を入れ替えたり省略したりすると、何が起きますか。",
    },
    {
        "code": "calculation",
        "label": "計算問題",
        "guide": "式、途中計算、単位を示して答えを求めてください。最終的な数値は「答え: 数値」の形で書くと自動照合されます。",
        "explain": "その式を選んだ理由と、結果が妥当かどうかの確かめ方を説明してください。",
    },
    {
        "code": "error_spotting",
        "label": "誤りの指摘",
        "guide": "誤っている箇所を特定し、なぜ誤りなのか、正しくはどうなるかを説明してください。",
        "explain": "その誤りはどのような思い込みから生じやすいですか。",
    },
    {
        "code": "application",
        "label": "実務場面への適用",
        "guide": "状況を分析し、どの知識をどう適用するか、具体的な判断・行動と留意点を示してください。",
        "explain": "前提条件が変わった場合、判断はどう変わりますか。",
    },
]

QTYPE_CODES = [t["code"] for t in QTYPES]
QTYPE_BY_CODE = {t["code"]: t for t in QTYPES}
QTYPE_BY_LABEL = {t["label"]: t["code"] for t in QTYPES}

# 自己評価の段階(0-3)
SELF_SCORES = [
    {"value": 0, "label": "想起できなかった", "desc": "要素をほとんど思い出せなかった"},
    {"value": 1, "label": "一部のみ", "desc": "重要な要素の一部だけ想起できた"},
    {"value": 2, "label": "概ねできた", "desc": "主要な要素は想起できたが不足や曖昧さがある"},
    {"value": 3, "label": "完全にできた", "desc": "重要な要素を正確に、自分の言葉で説明できた"},
]


def normalize_qtype(value: str | None) -> str | None:
    """コード・日本語表示名のいずれでも受け付け、コードに正規化する."""
    if value is None:
        return None
    v = str(value).strip()
    if v in QTYPE_BY_CODE:
        return v
    if v.lower() in QTYPE_BY_CODE:
        return v.lower()
    if v in QTYPE_BY_LABEL:
        return QTYPE_BY_LABEL[v]
    return None
