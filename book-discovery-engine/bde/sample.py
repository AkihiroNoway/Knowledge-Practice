"""動作確認用のサンプルデータ。

書名・著者はすべて架空(「(サンプル)」付き)。実在書籍の書誌情報を推測で作らないため、
ISBN・出版社・出版年は登録しない。
"""

from . import repo

BOOKS = [
    # title, fields, category, difficulty, status, owned, want, pages, covers, prereqs, principles
    ("線形代数入門(サンプル)", ["数学"], "入門", 1, "read", True, False, 220,
     ["線形代数:2"], [], ["線形近似:1"]),
    ("微積分の基礎(サンプル)", ["数学"], "入門", 2, "read", True, False, 260,
     ["微分積分:2"], [], ["線形近似:2", "最適化:1"]),
    ("解析力学講義(サンプル)", ["物理学"], "体系的教科書", 4, "unread", True, False, 340,
     ["変分原理:2"], ["微分積分:2", "線形代数:2", "ニュートン力学:2"], ["最適化:2"]),
    ("力学入門(サンプル)", ["物理学"], "入門", 2, "unread", True, False, 240,
     ["ニュートン力学:2"], ["微分積分:1"], ["線形近似:1"]),
    ("情報理論の基礎(サンプル)", ["情報科学"], "体系的教科書", 3, "unread", False, True, 300,
     ["確率論:2"], ["確率論:1"], ["エントロピー:2"]),
    ("統計的推論入門(サンプル)", ["数学", "統計学"], "入門", 2, "unread", False, True, 280,
     ["確率論:2"], [], ["確率的推論:2"]),
    ("熱力学の考え方(サンプル)", ["物理学"], "入門", 2, "read", True, False, 200,
     ["熱力学:2"], [], ["エントロピー:1"]),
    ("制御工学の基礎(サンプル)", ["工学"], "体系的教科書", 3, "unread", True, False, 320,
     ["微分方程式:2"], ["微分積分:2", "線形代数:1"], ["フィードバック:2", "線形近似:2"]),
    ("生態系のしくみ(サンプル)", ["生物学"], "入門", 2, "unread", False, False, None,
     ["個体群動態:2"], [], ["フィードバック:1"]),
    ("学習科学と教育設計(サンプル)", ["教育学"], "実務書", 2, "read", True, False, 250,
     ["教育設計:3"], [], ["フィードバック:2"]),
    ("機械学習の数理(サンプル)", ["情報科学"], "専門書", 4, "unread", False, True, 420,
     [], ["線形代数:2", "確率論:2", "最適化:2"], ["最適化:3", "確率的推論:2"]),
    ("経済思想の歴史(サンプル)", ["経済学"], "歴史・思想", 2, "unread", False, False, None,
     ["市場均衡:1"], [], ["最適化:1"]),
    ("行列のはじめかた(サンプル)", ["数学"], "入門", 1, "unread", False, False, 160,
     ["線形代数:1"], [], ["線形近似:1"]),
    ("力学原典講読(サンプル)", ["物理学"], "原典", 5, "unread", False, False, None,
     ["変分原理:3"], ["変分原理:3"], []),
]


def load_sample(conn):
    ids = {}
    for i, (title, fields, cat, diff, status, owned, want, pages, covers, prereqs, principles) in enumerate(BOOKS, 1):
        ids[i] = repo.add_book(
            conn, title, authors=[f"サンプル著者{chr(64 + i)}"], fields=fields,
            covers=covers, prerequisites=prereqs, principles=principles,
            category=cat, difficulty=diff, status=status, owned=owned, want=want, pages=pages,
        )
    repo.mark_read(conn, ids[10], read_on="2026-10-01",
                   gained=["フィードバック:2", "教育設計:3"],
                   note="形成的評価と即時フィードバックが学習を改善する仕組みを理解")
    repo.update_book(conn, ids[11], purpose="生成AIの仕組みを数式レベルで説明できるようになる")
    repo.update_book(conn, ids[3], purpose="物理の学び直し")
    repo.add_relation(conn, ids[4], ids[3], "prerequisite_of")
    repo.add_relation(conn, ids[3], ids[14], "advanced")
    repo.add_relation(conn, ids[6], ids[11], "prerequisite_of")
    repo.add_relation(conn, ids[7], ids[5], "compare", "熱力学と情報理論のエントロピーの比較")
    repo.add_relation(conn, ids[10], ids[8], "shared_principle", "フィードバックによる誤差修正")
    repo.set_user_knowledge(conn, "プログラミング", 3, "業務・研修で使用")
    repo.set_interest(conn, "field", "情報科学", 5)
    repo.set_interest(conn, "field", "物理学", 4)
    repo.set_interest(conn, "topic", "確率的推論", 4)
    repo.set_interest(conn, "topic", "フィードバック", 3)
    repo.add_theme(conn, "AIの数理基盤", "生成AIを原理から説明できる研修講師になる")
    for i in (5, 6, 11):
        repo.add_theme_book(conn, "AIの数理基盤", ids[i])
    repo.add_theme(conn, "システムと制御の共通原理", "フィードバックを分野横断で理解する")
    for i in (8, 9, 10):
        repo.add_theme_book(conn, "システムと制御の共通原理", ids[i])
    repo.add_theme(conn, "物理の学び直し", "解析力学から原典講読まで段階的に読む")
    for i in (4, 3, 14, 7):
        repo.add_theme_book(conn, "物理の学び直し", ids[i])
    return ids
