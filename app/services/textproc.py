"""外部AI APIを使わないローカル文章処理(要約・キーワード抽出・プロンプト雛形)。

形態素解析器を使わず、文字種の連続(漢字・カタカナ・英数字)を語の候補とみなす
簡易手法で、依存ライブラリなしに日本語文書を扱う。
"""
from __future__ import annotations

import re
from collections import Counter

TOKEN_RE = re.compile(r"(?:[一-龥々〆ヵヶァ-ヴーA-Za-z][一-龥々〆ヵヶァ-ヴーA-Za-z0-9+#]|[0-9]+[A-Za-z%一-龥])[一-龥々〆ヵヶァ-ヴーA-Za-z0-9+#.\-]*")
SENT_RE = re.compile(r"[^。．！？!?\n]+[。．！？!?]?")
STOPWORDS = {
    "こと", "もの", "ため", "これ", "それ", "あれ", "よう", "場合", "必要", "可能", "以下", "以上", "今回",
    "the", "and", "for", "with", "that", "this", "are", "was", "from", "you", "not",
}


def tokens(text: str) -> list[str]:
    return [t for t in TOKEN_RE.findall(text or "") if t.lower() not in STOPWORDS]


def keywords(text: str, limit: int = 10) -> list[dict]:
    display: dict[str, str] = {}
    counts: Counter = Counter()
    for t in tokens(text):
        t = t.rstrip(".-")
        if len(t) < 2:
            continue
        key = t.lower()
        display.setdefault(key, t)
        counts[key] += 1
    ranked = sorted(counts.items(), key=lambda kv: (-kv[1] * (1 + min(len(kv[0]), 8) / 8), kv[0]))
    return [{"word": display[w], "count": c} for w, c in ranked[:limit]]


def sentences(text: str) -> list[str]:
    return [s.strip() for s in SENT_RE.findall(text or "") if len(s.strip()) >= 4]


def summarize(text: str, max_sentences: int = 3) -> list[str]:
    """頻出語を多く含む文を、元の順序を保って抽出する(抽出型要約)。"""
    sents = sentences(text)
    if len(sents) <= max_sentences:
        return sents
    freq = Counter(t.lower() for t in tokens(text))
    scored = []
    for i, s in enumerate(sents):
        toks = [t.lower() for t in tokens(s)]
        if not toks:
            continue
        score = sum(freq[t] for t in set(toks)) / (1 + len(s) / 80)
        if i == 0:
            score *= 1.2  # 冒頭文は主題を含みやすい
        scored.append((score, i, s))
    top = sorted(scored, key=lambda x: -x[0])[:max_sentences]
    return [s for _, _, s in sorted(top, key=lambda x: x[1])]


PROMPT_TEMPLATES = {
    "教材作成": (
        "# 役割\nあなたは企業研修の教材設計者です。\n\n# 目的\n{title}\n\n# 受講者像・前提知識\n(記入)\n\n"
        "# 到達目標\n(観察可能な行動で記入)\n\n# 制約\n- 研修時間: (記入)\n- 形式: (スライド / テキスト / 演習)\n\n"
        "# 依頼内容\n{body}\n\n# 出力形式\n見出し構成 → 本文 → 演習 → 解答解説 の順で出力してください。"
        "事実と推測を区別し、出典が必要な箇所を明示してください。"
    ),
    "調査": (
        "# 調査テーマ\n{title}\n\n# 問い\n{body}\n\n# 条件\n- 一次情報・公式文書を優先し、出典URLと基準時点を明記\n"
        "- 事実、推測、解釈を区別\n- 不一致がある場合は定義・時点・方法の違いを説明\n\n# 出力形式\n結論 → 根拠 → 不確実性 → 次に確認すべき事項"
    ),
    "文章作成": (
        "# 文章の目的\n{title}\n\n# 読み手・媒体\n(記入)\n\n# 伝えたい要点\n{body}\n\n# 条件\n"
        "- 文体: (です・ます / である)\n- 分量: (記入)\n\n# 出力形式\n本文のみ。必要に応じて代案を1つ添える。"
    ),
    "コード": (
        "# 実装したいこと\n{title}\n\n# 要件\n{body}\n\n# 環境・制約\n- 言語/バージョン: (記入)\n- 依存ライブラリの制約: (記入)\n\n"
        "# 出力形式\n動く最小構成のコード → 実行手順 → テスト方法 → 想定される例外と対処"
    ),
}
DEFAULT_TEMPLATE = "# 依頼の目的\n{title}\n\n# 依頼内容\n{body}\n\n# 条件\n(記入)\n\n# 出力形式\n(記入)"


def build_prompt(purpose: str, title: str, body: str) -> str:
    template = PROMPT_TEMPLATES.get(purpose, DEFAULT_TEMPLATE)
    return template.format(title=title or "(件名)", body=body or "(記入)")
