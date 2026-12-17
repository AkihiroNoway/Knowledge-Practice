"""列挙値・ラベル定義。画面表示と入力検証の双方で用いる。"""

# 概念の理解度 (0-4)。3 以上は「自分の言葉での説明」を必須とする。
UNDERSTANDING_LEVELS = [
    {"value": 0, "label": "未学習", "desc": "まだ学んでいない"},
    {"value": 1, "label": "用語を知る", "desc": "用語・定義を見たことがある"},
    {"value": 2, "label": "読んで理解", "desc": "解説を読めば理解できる"},
    {"value": 3, "label": "自力説明", "desc": "何も見ずに自分の言葉で説明できる"},
    {"value": 4, "label": "応用可能", "desc": "初見の問題で使え、他の概念との関係も説明できる"},
]
EXPLANATION_REQUIRED_LEVEL = 3

# 問題演習の段階 (0-4)。4 は「自分の言葉での説明」を必須とする。
QUESTION_STAGES = [
    {"value": 0, "label": "未着手", "desc": "まだ解いていない"},
    {"value": 1, "label": "理解不足", "desc": "解けず、解説を読んでも腹落ちしていない"},
    {"value": 2, "label": "解説理解", "desc": "解説を読めば理解できるが、自力では解けない"},
    {"value": 3, "label": "自力正解", "desc": "解説を見ずに正解できた"},
    {"value": 4, "label": "自力説明可能", "desc": "正解の根拠と誤答選択肢の誤りを説明できる"},
]
EXPLAIN_REQUIRED_STAGE = 4

RESULTS = [
    {"value": "correct", "label": "正解"},
    {"value": "partial", "label": "部分正解"},
    {"value": "incorrect", "label": "不正解"},
]

# 誤答原因の分類。group は改善策の方向性を示す。
ERROR_CAUSES = [
    {"value": "knowledge_gap", "label": "知識不足", "group": "知識", "remedy": "該当概念を参考書で確認し、用語カードを作る"},
    {"value": "misconception", "label": "概念の誤解", "group": "理解", "remedy": "定義と具体例・反例を対にして整理し直す"},
    {"value": "prereq_gap", "label": "前提知識不足", "group": "理解", "remedy": "前提マップで未習得の前提概念から学び直す"},
    {"value": "application", "label": "応用・関連付け不足", "group": "理解", "remedy": "複数概念を組み合わせる類題を解き、関係を説明する"},
    {"value": "misreading", "label": "問題文の読み違い", "group": "解答技術", "remedy": "条件・制約に下線を引き、問われていることを1文で言い換える"},
    {"value": "calculation", "label": "計算ミス", "group": "解答技術", "remedy": "途中式を書き、単位と桁を検算する"},
    {"value": "option_check", "label": "選択肢の吟味不足", "group": "解答技術", "remedy": "全選択肢について誤りの理由を確認する"},
    {"value": "time_shortage", "label": "時間不足", "group": "解答技術", "remedy": "時間を計って解き、見切りの基準を決める"},
    {"value": "expression", "label": "記述の表現不足", "group": "解答技術", "remedy": "模範解答の要素(主語・理由・結果)を分解し、字数内で再現する"},
    {"value": "careless", "label": "ケアレスミス", "group": "解答技術", "remedy": "見直し手順を固定する"},
    {"value": "other", "label": "その他", "group": "その他", "remedy": "メモに状況を記録し、傾向を見る"},
]

SECTION_STATUSES = [
    {"value": "unread", "label": "未読"},
    {"value": "reading", "label": "読書中"},
    {"value": "read", "label": "読了"},
    {"value": "reread", "label": "要再読"},
]

ACTIVITIES = [
    {"value": "input", "label": "インプット(読書・講義)"},
    {"value": "practice", "label": "問題演習"},
    {"value": "review", "label": "復習"},
    {"value": "output", "label": "アウトプット(説明・まとめ)"},
    {"value": "other", "label": "その他"},
]

EXAM_PARTS = [
    {"value": "A", "label": "科目A"},
    {"value": "B", "label": "科目B"},
    {"value": "common", "label": "共通"},
]

PLAN_MODES = [
    {"value": "full", "label": "通常版", "minutes": 180},
    {"value": "short", "label": "短縮版", "minutes": 60},
    {"value": "min", "label": "最小版", "minutes": 15},
]

REVIEW_RATINGS = [
    {"value": 0, "label": "忘れた", "desc": "思い出せない・説明できない"},
    {"value": 1, "label": "あいまい", "desc": "時間をかければ思い出せた"},
    {"value": 2, "label": "できた", "desc": "見ずに説明・正解できた"},
    {"value": 3, "label": "余裕", "desc": "即答でき、関連概念まで説明できた"},
]

DEFAULT_SETTINGS = {
    "exam_date": "",
    "theme": "light",
    "density": "compact",
    "daily_mode": "short",
    "b_fields": "B-SEC,B-PRG,B-NW,B-DB,B-PM",
}


def values(enum):
    return [e["value"] for e in enum]


def label(enum, value):
    for e in enum:
        if e["value"] == value:
            return e["label"]
    return str(value)
