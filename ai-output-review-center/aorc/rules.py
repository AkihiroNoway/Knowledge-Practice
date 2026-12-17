"""外部APIを使わない自動ルールチェック。

検出結果は「候補」として登録され、レビュアーが採否を決める。
誤検出を前提とした補助機能であり、独立レビューの代替ではない。
"""

import re

MAX_HITS_PER_RULE = 5


def _mask(s):
    s = s.strip()
    if len(s) <= 8:
        return "*" * len(s)
    return s[:4] + "*" * (len(s) - 8) + s[-4:]


SECRET_PATTERNS = [
    ("AWSアクセスキー", re.compile(r"AKIA[0-9A-Z]{16}")),
    ("Anthropic APIキー", re.compile(r"sk-ant-[A-Za-z0-9_\-]{10,}")),
    ("APIキー(sk-形式)", re.compile(r"\bsk-[A-Za-z0-9]{20,}")),
    ("GitHubトークン", re.compile(r"\bgh[pousr]_[A-Za-z0-9]{30,}")),
    ("秘密鍵", re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----")),
    ("パスワードの直書き", re.compile(r"(?i)\b(password|passwd|pwd|secret|api_key|apikey|token)\s*[:=]\s*['\"][^'\"\s]{4,}['\"]")),
]
EMAIL = re.compile(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}")
SAFE_EMAIL_DOMAINS = ("example.com", "example.org", "example.net", "example.jp", ".test", ".invalid", ".example")
PHONE = re.compile(r"(?<!\d)0\d{1,4}-\d{1,4}-\d{3,4}(?!\d)")
PLACEHOLDER = re.compile(r"\b(TODO|FIXME|TBD|XXX)\b|〇〇|○○|［要確認］|\[要確認\]|（ここに|\(ここに|<ここに")
AI_CHATTER = re.compile(r"As an AI|as a language model|AIとして|言語モデルとして|申し訳ありませんが|I cannot|I'm sorry|以下に.*を示します。?$|お役に立てれば")
ABSOLUTE = re.compile(r"必ず|絶対に|100%|１００％|確実に|間違いなく|常に正しい")
NUMERIC_CLAIM = re.compile(r"\d+(\.\d+)?\s*(%|％|倍|億|万人|件|年)")
SOURCE_MARK = re.compile(r"出典|参考文献|参照|引用|https?://|Source:|source:")
CODE_RISKS = [
    ("eval/exec の使用", re.compile(r"\b(eval|exec)\s*\(")),
    ("shell=True によるコマンド実行", re.compile(r"shell\s*=\s*True")),
    ("TLS検証の無効化", re.compile(r"verify\s*=\s*False|rejectUnauthorized\s*:\s*false|InsecureSkipVerify\s*:\s*true")),
    ("SQLの文字列連結", re.compile(r"(?i)(SELECT|INSERT|UPDATE|DELETE)\b[^\n]*['\"]\s*(\+|%|\.format\(|f['\"])")),
    ("例外の握りつぶし", re.compile(r"except\s*:\s*(pass)?\s*$|catch\s*\([^)]*\)\s*\{\s*\}")),
]


def _lines(content):
    return (content or "").replace("\r\n", "\n").replace("\r", "\n").split("\n")


def run_rules(content, content_format="text", criteria_keys=None):
    """本文を検査し、指摘候補のリストを返す。

    各候補: {criterion_key, location, problem, evidence, impact, suggestion, severity, defect_type, rule}
    """
    lines = _lines(content)
    is_code = content_format == "code"
    results = []

    def add(rule, criterion_key, hits, problem, evidence, impact, suggestion, severity, defect_type):
        if not hits:
            return
        locs = ", ".join(f"行{n}" for n in hits[:MAX_HITS_PER_RULE])
        if len(hits) > MAX_HITS_PER_RULE:
            locs += f" ほか{len(hits) - MAX_HITS_PER_RULE}箇所"
        results.append({
            "rule": rule, "criterion_key": criterion_key, "location": locs, "problem": problem,
            "evidence": evidence, "impact": impact, "suggestion": suggestion, "severity": severity,
            "defect_type": defect_type,
        })

    # 1. 認証情報(同じ行を複数の規則で重複検出しないよう、先に一致した規則を優先する)
    secret_lines = set()
    for name, pat in SECRET_PATTERNS:
        hits, samples = [], []
        for i, line in enumerate(lines, 1):
            m = pat.search(line)
            if m and i not in secret_lines:
                secret_lines.add(i)
                hits.append(i)
                samples.append(_mask(m.group(0)))
        add(f"secret:{name}", "security", hits, f"{name}と思われる文字列が含まれている",
            "検出値(マスク済): " + ", ".join(samples[:3]),
            "認証情報が漏えいし、不正利用される恐れがある。",
            "実値を削除し、環境変数やダミー値(例: YOUR_API_KEY)に置き換える。既に共有済みなら失効・再発行する。",
            "critical", "認証情報の露出")

    # 2. 個人情報
    hits, samples = [], []
    for i, line in enumerate(lines, 1):
        for m in EMAIL.finditer(line):
            addr = m.group(0).lower()
            if not any(addr.endswith(d) for d in SAFE_EMAIL_DOMAINS):
                hits.append(i)
                samples.append(_mask(addr))
                break
    add("pii:email", "security", hits, "実在の可能性があるメールアドレスが含まれている",
        "検出値(マスク済): " + ", ".join(samples[:3]),
        "個人情報の不適切な公開・目的外利用につながる恐れがある。",
        "公開・配布するならダミー(user@example.com 等)に置き換える。必要な場合は利用目的と同意を確認する。",
        "major", "機密・個人情報の露出")
    hits = [i for i, line in enumerate(lines, 1) if PHONE.search(line)]
    add("pii:phone", "security", hits, "電話番号と思われる文字列が含まれている",
        "日本の電話番号形式(0X-XXXX-XXXX)に一致", "個人情報の不適切な公開につながる恐れがある。",
        "ダミー番号(例: 000-0000-0000)に置き換えるか、掲載の必要性を確認する。", "major", "機密・個人情報の露出")

    # 3. 未完成・プレースホルダ
    hits = [i for i, line in enumerate(lines, 1) if PLACEHOLDER.search(line)]
    add("placeholder", "requirement_fit", hits, "未完成を示すプレースホルダ(TODO・〇〇・要確認など)が残っている",
        "プレースホルダ表記に一致", "未完成のまま利用・配布される恐れがある。",
        "該当箇所を完成させるか、未確定事項として明示的に管理する。", "major", "要求の読み落とし")

    # 4. AI応答の定型句の混入
    hits = [i for i, line in enumerate(lines, 1) if AI_CHATTER.search(line)]
    add("ai_chatter", "notation", hits, "AIの応答定型句(「AIとして」「申し訳ありませんが」等)が本文に混入している",
        "AI応答に特有の言い回しに一致", "成果物としての体裁・信頼性を損なう。",
        "定型句を削除し、成果物本文のみを残す。", "minor", "冗長・重複")

    if not is_code:
        # 5. 断定表現
        hits = [i for i, line in enumerate(lines, 1) if ABSOLUTE.search(line)]
        add("absolute", "logic", hits, "根拠の示されていない断定表現(必ず・絶対・100%等)がある",
            "断定表現に一致", "過度な一般化により、読者の誤解や誤った判断を招く恐れがある。",
            "成立条件・例外・根拠を併記するか、表現を適切に弱める。", "info", "過度な一般化")

        # 6. 数値主張と出典
        numeric = [i for i, line in enumerate(lines, 1) if NUMERIC_CLAIM.search(line)]
        if len(numeric) >= 3 and not SOURCE_MARK.search(content or ""):
            add("no_source", "factual_accuracy", numeric, "数値を含む記述が複数あるが、出典・参照が示されていない",
                f"数値表現 {len(numeric)} 箇所、出典表記 0 件", "事実の検証ができず、誤情報が残る恐れがある。",
                "数値ごとに出典と基準時点を記載する。確認できない値は推定と明記する。", "minor", "根拠・出典不足")

        # 7. 長文
        long_hits = []
        for i, line in enumerate(lines, 1):
            for sent in re.split(r"(?<=[。．！？!?])", line):
                if len(sent.strip().rstrip("。．！？!?")) > 120:  # 文末記号を除いた文字数
                    long_hits.append(i)
                    break
        add("long_sentence", "notation", long_hits, "120文字を超える長い文がある",
            "1文の文字数が120を超過", "読みにくく、誤読の原因になる。",
            "文を分割し、主語と述語の対応を明確にする。", "info", "冗長・重複")

        # 8. 文体の混在
        text = content or ""
        desu = len(re.findall(r"(です|ます|ました|ません)。", text))
        dearu = len(re.findall(r"(である|だ|だった|ではない)。", text))
        if desu >= 2 and dearu >= 2:
            add("style_mix", "notation", [1], "敬体(です・ます)と常体(だ・である)が混在している",
                f"敬体 {desu} 文、常体 {dearu} 文", "文書の統一感が損なわれ、読み手の負担が増える。",
                "どちらかの文体に統一する。", "minor", "用語・表記揺れ")
            results[-1]["location"] = "文書全体"

        # 9. 括弧の全角・半角混在
        if re.search(r"（", text) and re.search(r"\(", text):
            add("paren_mix", "notation", [1], "全角括弧と半角括弧が混在している",
                "「（」と「(」の両方を検出", "表記の統一感が損なわれる。", "表記ルールに従いどちらかに統一する。",
                "info", "用語・表記揺れ")
            results[-1]["location"] = "文書全体"

    # 10. コードの危険な書き方
    if is_code:
        for name, pat in CODE_RISKS:
            hits = [i for i, line in enumerate(lines, 1) if pat.search(line)]
            add(f"code:{name}", "security", hits, f"{name}が含まれている", f"パターン一致: {name}",
                "脆弱性や障害の原因になる恐れがある。", "安全な代替手段(パラメータ化クエリ、例外の明示的な処理等)に置き換える。",
                "major", "例外処理不足" if "例外" in name else "脆弱な実装")

    # 11. 重複行
    seen = {}
    for i, line in enumerate(lines, 1):
        key = line.strip()
        if len(key) >= 20:
            seen.setdefault(key, []).append(i)
    dup_hits = sorted(n for v in seen.values() if len(v) >= 3 for n in v)
    add("duplicate", "notation", dup_hits, "同一内容の行が3回以上繰り返されている",
        "20文字以上の同一行が3回以上出現", "冗長で、生成時の繰り返し不具合の可能性がある。",
        "重複を整理し、必要なら共通化する。", "info", "冗長・重複")

    if criteria_keys is not None:
        allowed = set(criteria_keys)
        results = [r for r in results if r["criterion_key"] in allowed]
    return results
