"""分類・状態・関係種別などの定数定義。

値はすべて日本語ラベルで保存し、入力時は別名(英語キー等)も受け付ける。
"""

# 書籍分類(ユーザー要件の6分類)。順序は「学習段階」の目安として推薦・計画で使う。
CATEGORIES = ["入門", "体系的教科書", "専門書", "原典", "実務書", "歴史・思想"]

CATEGORY_ALIASES = {
    "intro": "入門",
    "introduction": "入門",
    "textbook": "体系的教科書",
    "教科書": "体系的教科書",
    "specialist": "専門書",
    "advanced": "専門書",
    "classic": "原典",
    "original": "原典",
    "practical": "実務書",
    "practice": "実務書",
    "history": "歴史・思想",
    "thought": "歴史・思想",
    "歴史": "歴史・思想",
    "思想": "歴史・思想",
}

# 学習段階の順位(実務書・歴史・思想は段階外として None)
CATEGORY_STAGE = {"入門": 1, "体系的教科書": 2, "専門書": 3, "原典": 4, "実務書": None, "歴史・思想": None}

# 読書状態。所有(owned)・読みたい(want)とは独立した軸として管理する。
STATUSES = {"unread": "未読", "reading": "読書中", "read": "既読"}
STATUS_ALIASES = {"未読": "unread", "読書中": "reading", "既読": "read"}

# 難易度 1〜5
DIFFICULTY_LABELS = {1: "やさしい", 2: "標準的", 3: "やや難", 4: "難", 5: "非常に難"}

# 知識レベル(トピック単位) 1〜3
KNOWLEDGE_LEVELS = {1: "概要を知っている", 2: "基礎を説明できる", 3: "応用・実践できる"}

# トピック種別: concept=分野固有の概念, principle=分野横断的な共通原理
TOPIC_KINDS = {"concept": "概念", "principle": "共通原理"}

# 書籍とトピックの関係
BOOK_TOPIC_RELATIONS = {
    "covers": "扱う内容",
    "prerequisite": "前提知識",
    "gained": "得られた知識",
}

# 書籍間の関係種別(from → to の向きで読む)
RELATION_TYPES = {
    "prerequisite_of": "前提書(from を読んでから to)",
    "sequel": "続編・次巻(from の次に to)",
    "advanced": "発展(from の発展として to)",
    "compare": "比較・対照",
    "overlap": "内容重複",
    "shared_principle": "共通原理",
    "reference": "参照・言及",
}
# 推薦で「既読→候補」の接続として正に評価する関係
FORWARD_RELATIONS = {"prerequisite_of", "sequel", "advanced"}
# 方向を持たない関係
SYMMETRIC_RELATIONS = {"compare", "overlap", "shared_principle", "reference"}


def normalize_category(value):
    if value is None or value == "":
        return None
    v = value.strip()
    if v in CATEGORIES:
        return v
    key = CATEGORY_ALIASES.get(v.lower(), CATEGORY_ALIASES.get(v))
    if key:
        return key
    raise ValueError(f"分類 '{value}' は無効です。使用可能: {', '.join(CATEGORIES)}")


def normalize_status(value):
    if value is None or value == "":
        return None
    v = value.strip()
    if v in STATUSES:
        return v
    if v in STATUS_ALIASES:
        return STATUS_ALIASES[v]
    raise ValueError(f"状態 '{value}' は無効です。使用可能: unread/未読, reading/読書中, read/既読")
