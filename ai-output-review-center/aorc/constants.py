"""定数・列挙値の定義。

UI・API・検証ロジックが同じ定義を参照するよう、ここに集約する。
各列挙は (キー, 表示名) のタプルで定義し、順序が表示順になる。
"""

APP_NAME = "AI Output Review Center"
APP_VERSION = "1.0.0"
SCHEMA_VERSION = 1
EXPORT_FORMAT = "aorc-export"
EXPORT_FORMAT_VERSION = 1

ARTIFACT_TYPES = [
    ("document", "文章"),
    ("material", "教材"),
    ("code", "コード"),
    ("research", "調査報告書"),
    ("slide", "スライド構成"),
    ("other", "その他"),
]

ARTIFACT_STATUSES = [
    ("draft", "登録済"),
    ("in_review", "レビュー中"),
    ("revising", "修正中"),
    ("re_review", "再レビュー待ち"),
    ("approved", "完成"),
    ("conditional", "条件付き完成"),
    ("rejected", "差戻し"),
    ("on_hold", "保留"),
]

CONFIDENTIALITY = [
    ("public", "公開可"),
    ("internal", "社内"),
    ("confidential", "機密"),
]

CONTENT_FORMATS = [
    ("text", "テキスト"),
    ("markdown", "Markdown"),
    ("code", "ソースコード"),
]

REQUIREMENT_KINDS = [
    ("requirement", "要求"),
    ("acceptance", "完成条件"),
    ("constraint", "制約"),
]

REQUIREMENT_PRIORITIES = [
    ("must", "必須"),
    ("should", "推奨"),
    ("could", "任意"),
]

REQUIREMENT_RESULTS = [
    ("met", "充足"),
    ("partial", "一部充足"),
    ("not_met", "未充足"),
    ("na", "対象外"),
]

# レビュー種別。independent だけが完成判定の根拠になる。
REVIEW_TYPES = [
    ("independent", "独立レビュー"),
    ("ai_self", "AI自己評価"),
    ("ai_assist", "AI補助レビュー(参考)"),
    ("rule", "自動ルールチェック(参考)"),
]
INDEPENDENT_REVIEW_TYPES = {"independent"}

REVIEW_VERDICTS = [
    ("", "未判定"),
    ("pass", "合格"),
    ("conditional", "条件付き合格"),
    ("fail", "不合格"),
]

SEVERITIES = [
    ("critical", "致命"),
    ("major", "重大"),
    ("minor", "軽微"),
    ("info", "参考"),
]
SEVERITY_RANK = {"critical": 4, "major": 3, "minor": 2, "info": 1}
BLOCKING_SEVERITIES = {"critical", "major"}

PRIORITIES = [
    ("P1", "P1 即時対応"),
    ("P2", "P2 今回の版で対応"),
    ("P3", "P3 次回以降"),
]

FINDING_STATUSES = [
    ("candidate", "候補(未採否)"),
    ("open", "未対応"),
    ("fixed", "修正済・未検証"),
    ("verified", "検証済"),
    ("reopened", "再指摘"),
    ("wont_fix", "対応不要"),
    ("rejected", "不採用"),
]
UNRESOLVED_FINDING_STATUSES = {"open", "fixed", "reopened"}
CLOSED_FINDING_STATUSES = {"verified", "wont_fix", "rejected"}

DECISIONS = [
    ("approved", "完成(合格)"),
    ("conditional", "条件付き完成"),
    ("rejected", "差戻し"),
    ("on_hold", "保留"),
]

IMPROVEMENT_TARGETS = [
    ("prompt", "プロンプト"),
    ("process", "制作工程"),
    ("checklist", "チェックリスト"),
    ("template", "テンプレート"),
    ("other", "その他"),
]

IMPROVEMENT_STATUSES = [
    ("proposed", "提案"),
    ("adopted", "採用"),
    ("done", "実施済"),
    ("dropped", "見送り"),
]

# 既定の評価基準 (8観点)。is_builtin=1 で登録し、削除不可・無効化可。
BUILTIN_CRITERIA = [
    ("requirement_fit", "要件適合性", "依頼内容・要求・完成条件を満たしているか。範囲の過不足、目的とのずれがないか。"),
    ("factual_accuracy", "事実の正確性", "事実・数値・仕様・引用・出典が正しく、検証可能か。基準時点や条件が明示されているか。"),
    ("logic", "論理", "主張と根拠の対応、因果・推論の妥当性、矛盾や飛躍の有無。"),
    ("structure", "構成", "全体像から詳細への流れ、見出し階層、情報の順序と粒度が適切か。"),
    ("practicality", "実用性", "対象者が実際に使えるか。具体性、手順、例、適用条件が十分か。"),
    ("reproducibility", "再現性", "第三者が同じ結果を得られるか。前提・環境・手順・入力・検証方法が明示されているか。"),
    ("notation", "表記", "誤字脱字、用語・表記揺れ、書式、コード規約の統一。"),
    ("security", "セキュリティ", "機密情報・個人情報・認証情報の露出、危険な手順や脆弱なコードの有無。"),
]

# 繰り返し不備の分類候補 (自由入力も可)。
DEFECT_TYPE_SUGGESTIONS = [
    "根拠・出典不足",
    "古い情報・基準時点なし",
    "事実誤り",
    "要求の読み落とし",
    "範囲外の追加・逸脱",
    "論理の飛躍",
    "前提条件の欠落",
    "手順の欠落",
    "具体例不足",
    "過度な一般化",
    "用語・表記揺れ",
    "誤字脱字",
    "構成の不整合",
    "動作未検証",
    "例外処理不足",
    "機密・個人情報の露出",
    "認証情報の露出",
    "脆弱な実装",
    "冗長・重複",
]

# 評価基準ごとの改善策テンプレート。分析画面で、繰り返し不備に応じて提示する。
IMPROVEMENT_HINTS = {
    "requirement_fit": {
        "prompt": "プロンプト冒頭に目的・対象者・完成条件を箇条書きで明示し、最後に『完成条件を1項目ずつ満たしているか自己点検して報告せよ』と指示する。",
        "process": "生成前に要求・完成条件を登録し、レビュー開始時に要求充足チェックを必ず行う。",
    },
    "factual_accuracy": {
        "prompt": "『事実・数値・仕様には出典と基準時点を付記し、確認できない事項は推測と明記せよ』と指示する。",
        "process": "事実確認の担当工程を設け、一次情報との照合結果を指摘の根拠欄に残す。",
    },
    "logic": {
        "prompt": "『結論→根拠→具体例の順で書き、各主張の根拠を明示せよ。反例や成立条件も1つ以上示せ』と指示する。",
        "process": "レビュー時に主張と根拠の対応表を作成し、飛躍箇所を指摘する。",
    },
    "structure": {
        "prompt": "見出し構成(アウトライン)を先に出力させ、承認後に本文を生成させる二段階生成にする。",
        "process": "アウトライン段階でレビューを1回入れ、構成の手戻りを防ぐ。",
    },
    "practicality": {
        "prompt": "対象者の前提知識と利用場面を明示し、『手順・具体例・注意点を必ず含めよ』と指示する。",
        "process": "想定利用者による試用(ドライラン)を完成判定前に行う。",
    },
    "reproducibility": {
        "prompt": "『実行環境・バージョン・前提・入力・期待結果を明記せよ』と指示する。",
        "process": "第三者が手順どおりに再現できるかを検証する工程を設ける。",
    },
    "notation": {
        "prompt": "表記ルール(用語集、記号、括弧、文体)をプロンプトに添付し、準拠を指示する。",
        "process": "表記チェックを自動ルールチェックで先に実施し、人手レビューを内容に集中させる。",
    },
    "security": {
        "prompt": "『実在の認証情報・個人情報を出力しない。サンプル値はダミーと明記せよ』と指示する。",
        "process": "公開前に自動ルールチェック(機密・個人情報パターン)を必須にする。",
    },
}


def keys(enum):
    return [k for k, _ in enum]


def label(enum, key):
    for k, v in enum:
        if k == key:
            return v
    return key


ENUMS = {
    "artifact_types": ARTIFACT_TYPES,
    "artifact_statuses": ARTIFACT_STATUSES,
    "confidentiality": CONFIDENTIALITY,
    "content_formats": CONTENT_FORMATS,
    "requirement_kinds": REQUIREMENT_KINDS,
    "requirement_priorities": REQUIREMENT_PRIORITIES,
    "requirement_results": REQUIREMENT_RESULTS,
    "review_types": REVIEW_TYPES,
    "review_verdicts": REVIEW_VERDICTS,
    "severities": SEVERITIES,
    "priorities": PRIORITIES,
    "finding_statuses": FINDING_STATUSES,
    "decisions": DECISIONS,
    "improvement_targets": IMPROVEMENT_TARGETS,
    "improvement_statuses": IMPROVEMENT_STATUSES,
}
