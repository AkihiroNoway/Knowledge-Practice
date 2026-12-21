"""データモデル定義。

全コレクションのフィールド、選択肢、水準定義をここに集約する。
UI(web/app.js)は /api/schema 経由でこの定義からフォームを生成するため、
フィールドの追加・変更はこのファイルだけで完結する。
"""

from __future__ import annotations

# ---------------------------------------------------------------------------
# 選択肢
# ---------------------------------------------------------------------------

VISIBILITY = {
    "public": "公開可(Web・SNS等に掲載してよい)",
    "application": "応募先限定(応募書類・面接でのみ提示)",
    "private": "非公開(本人の整理用)",
}

# 出力の想定読者。public < application < private の順に開示範囲が広がる。
AUDIENCES = {
    "public": "公開用(ポートフォリオ・Web掲載)",
    "application": "応募用(職務経歴書・応募先への提出)",
    "private": "本人用(全件・根拠区分つき)",
}

# 実績の証明可能性。根拠の「強さ」ではなく「第三者が確かめられるか」で区分する。
PROVABILITY = {
    "A": "A 第三者が独立に検証可能(公開資料・証明書・公開URL・公的記録)",
    "B": "B 記録あり・提示可能(提出できる資料、照会に応じる推薦者)",
    "C": "C 記録あり・提示不可(社内資料・守秘対象。存在は説明できる)",
    "D": "D 本人の記録・記憶のみ",
}
PROVABILITY_SHORT = {
    "A": "第三者検証可",
    "B": "記録あり・提示可",
    "C": "記録あり・提示不可",
    "D": "本人記録のみ",
}

REPRODUCIBILITY = {
    "high": "高 手順化済みで、別の場面でも再現した実績がある",
    "medium": "中 条件が揃えば再現できる見込みがある",
    "low": "低 特定の人・組織・時期の条件に強く依存した",
    "unknown": "未検証",
}
REPRODUCIBILITY_SHORT = {"high": "高", "medium": "中", "low": "低", "unknown": "未検証"}

CONTRIBUTION = {
    "sole": "単独で担当",
    "lead": "主担当(取りまとめ・主要部分を担当)",
    "shared": "分担(チームの一員として一部を担当)",
    "support": "支援・補助",
}
# 生成文で使う主語表現。チームの成果を個人の成果として書かないための対応表。
CONTRIBUTION_PHRASE = {
    "sole": "単独で担当",
    "lead": "主担当として",
    "shared": "チームの一員として分担",
    "support": "支援担当として",
}

# スキル水準。数値は順序を表すだけで、市場価値や他者比較のスコアではない。
LEVELS = {
    "1": "1 学習済み(知識として説明できる)",
    "2": "2 指導・手順書のもとで実践できる",
    "3": "3 独力で実務に適用できる",
    "4": "4 設計・判断し、他者を指導できる",
    "5": "5 体系化し、組織や他者の能力を育成できる",
}
LEVEL_SHORT = {
    "1": "学習済み",
    "2": "指導下で実践",
    "3": "独力で実務適用",
    "4": "設計・指導",
    "5": "体系化・育成",
}

EMPLOYMENT = {
    "fulltime": "正社員",
    "contract": "契約社員",
    "dispatch": "派遣",
    "freelance": "業務委託・個人事業",
    "officer": "役員",
    "parttime": "パート・アルバイト",
    "other": "その他",
}

DELIVERABLE_CATEGORY = {
    "curriculum": "研修企画・カリキュラム",
    "textbook": "受講者テキスト・教材",
    "slides": "スライド",
    "exercise": "演習・問題・解説",
    "guide": "講師ガイド・運営資料",
    "code": "プログラム・ツール",
    "design": "設計書・仕様書",
    "article": "記事・論文・発表",
    "process": "業務手順・テンプレート",
    "other": "その他",
}

RIGHTS = {
    "self": "本人に帰属",
    "employer": "勤務先に帰属",
    "client": "顧客・委託元に帰属",
    "shared": "共同・混在",
    "unknown": "不明・未確認",
}

EVALUATION_SOURCE = {
    "survey": "受講者アンケート",
    "supervisor": "上司・同僚",
    "client": "顧客・委託元",
    "award": "表彰・社内評価",
    "peer": "外部の専門家・コミュニティ",
    "other": "その他",
}

CERT_STATUS = {
    "acquired": "取得済み",
    "scheduled": "受験予定",
    "studying": "学習中",
    "expired": "失効",
}

LEARNING_STATUS = {
    "completed": "修了",
    "ongoing": "受講・学習中",
    "planned": "計画",
}

PRIORITY = {"must": "必須", "want": "歓迎"}

# ---------------------------------------------------------------------------
# フィールド定義ヘルパー
# ---------------------------------------------------------------------------


def F(name, label, type="text", required=False, options=None, help="", private_only=False):
    """フィールド定義を返す。

    type: text / textarea / date / number / bool / enum / list
      list はUI上で1行1要素のテキストとして編集する。
    private_only: True のフィールドは本人用以外の出力に一切出さない。
    """
    d = {"name": name, "label": label, "type": type, "required": required, "help": help}
    if options is not None:
        d["options"] = options
    if private_only:
        d["private_only"] = True
    return d


COMMON_FIELDS = [
    F("visibility", "公開可否", "enum", True, VISIBILITY,
      "出力の読者に応じて自動で取捨選択されます。"),
    F("confidential", "勤務先・顧客の機密を含む", "bool", False, None,
      "オンにすると公開用・応募用のすべての出力から除外されます(公開可否より優先)。"),
    F("tags", "タグ・キーワード", "list", False, None,
      "求人要件との照合にも使われます。1行に1語。"),
    F("notes", "非公開メモ", "textarea", False, None,
      "どの出力にも含まれません。", private_only=True),
]

SKILL_FIELDS = [
    F("name", "名称", required=True),
    F("domain", "分野", help="例: 自動車R&D / PLM・業務設計 / IT・開発 / 教育・研修設計 / 生成AI"),
    F("level", "現在の水準", "enum", True, LEVELS,
      "根拠となる実績・成果物と関連付けてください。水準3以上で根拠が無いと検証で警告されます。"),
    F("target_level", "目標水準", "enum", False, LEVELS),
    F("target_date", "目標時期", help="例: 2027-06。未設定なら習得計画で「要設定」と表示されます。"),
    F("last_used", "最終使用年", "number"),
    F("aliases", "別名・表記ゆれ", "list", help="求人照合用。例: Python3 / パイソン"),
    F("description", "内容・できること", "textarea"),
    F("plan", "習得・証明の計画メモ", "textarea"),
]

COLLECTIONS = {
    "positions": {
        "label": "職務経歴",
        "title_field": "organization",
        "sort": "start",
        "fields": [
            F("organization", "勤務先", required=True),
            F("organization_public", "公開用の勤務先表記",
              help="例: 大手自動車メーカー。下の「勤務先名を開示」がオフのとき出力に使われます。"),
            F("disclose_org", "勤務先名を開示", "bool",
              help="オフのとき、本人用以外の出力では公開用表記に置き換えます。"),
            F("department", "部署"),
            F("title", "職種・役職", required=True),
            F("employment_type", "雇用形態", "enum", False, EMPLOYMENT),
            F("start", "開始", "date", True, help="YYYY-MM または YYYY-MM-DD"),
            F("end", "終了", "date", help="空欄は現在まで"),
            F("summary", "業務概要", "textarea"),
            F("responsibilities", "主な担当業務", "list"),
        ],
    },
    "projects": {
        "label": "プロジェクト経験",
        "title_field": "name",
        "sort": "start",
        "fields": [
            F("name", "プロジェクト名", required=True),
            F("client_public", "顧客・対象の公開用表記", help="例: 製造業A社 / 社内"),
            F("start", "開始", "date", True),
            F("end", "終了", "date"),
            F("role", "役割"),
            F("team_size", "チーム規模(人)", "number"),
            F("contribution", "自分の貢献範囲", "enum", True, CONTRIBUTION),
            F("overview", "概要", "textarea"),
            F("actions", "自分が行ったこと", "list"),
            F("results", "結果", "list", help="数値を含む結果は「実績」として別途登録し、根拠を付けてください。"),
            F("technologies", "使用技術・手法", "list"),
        ],
    },
    "knowledge": {
        "label": "専門知識",
        "title_field": "name",
        "sort": "domain",
        "fields": SKILL_FIELDS,
    },
    "skills": {
        "label": "保有技能",
        "title_field": "name",
        "sort": "domain",
        "fields": SKILL_FIELDS,
    },
    "certifications": {
        "label": "資格",
        "title_field": "name",
        "sort": "acquired",
        "fields": [
            F("name", "資格名", required=True),
            F("issuer", "認定機関"),
            F("status", "状態", "enum", True, CERT_STATUS),
            F("acquired", "取得日", "date"),
            F("expires", "有効期限", "date"),
            F("credential_id", "登録番号", private_only=True,
              help="本人用出力にのみ表示されます。"),
            F("verify_url", "検証用URL", help="第三者が取得を確認できるURL"),
        ],
    },
    "deliverables": {
        "label": "制作物",
        "title_field": "name",
        "sort": "created",
        "fields": [
            F("name", "名称", required=True),
            F("category", "種類", "enum", True, DELIVERABLE_CATEGORY),
            F("audience", "対象者", help="例: 新入社員 / 社会人向け職業訓練受講者"),
            F("created", "制作時期", "date"),
            F("scale", "分量・規模", help="例: 全120頁、演習30問、3日間研修"),
            F("description", "内容", "textarea"),
            F("my_role", "自分の担当範囲", "textarea"),
            F("rights", "権利の帰属", "enum", True, RIGHTS,
              help="勤務先・顧客に帰属する制作物を公開する場合は、許諾を確認してください。"),
            F("public_url", "公開URL"),
            F("sample_available", "提示可能なサンプルあり", "bool",
              help="抜粋・再構成版など、応募先に見せられる形があるか"),
        ],
    },
    "achievements": {
        "label": "実績と根拠",
        "title_field": "statement",
        "sort": "start",
        "fields": [
            F("statement", "実績(事実のみ)", "textarea", True,
              help="形容詞や比較表現を避け、何をして何が起きたかを書きます。"),
            F("start", "時期(開始)", "date"),
            F("end", "時期(終了)", "date"),
            F("contribution", "自分の貢献範囲", "enum", True, CONTRIBUTION),
            F("metric_value", "数値", help="例: 4.6 / 30 / 120"),
            F("metric_unit", "単位", help="例: 点(5点満点) / % / 時間/月"),
            F("baseline", "比較の基準", help="例: 前年度同研修 4.1点 / 改善前 月40時間"),
            F("measurement", "測定方法・出典", help="例: 研修後アンケート(回答者n=48)"),
            F("provability", "証明可能性", "enum", True, PROVABILITY),
            F("evidence", "根拠資料", "list",
              help="1行に1件。例: 修了証(PDF) / 社内報告書(社外秘) / 公開記事URL"),
            F("reproducibility", "再現性", "enum", True, REPRODUCIBILITY),
            F("reproducibility_conditions", "再現の条件・前提", "textarea"),
        ],
    },
    "evaluations": {
        "label": "第三者からの評価",
        "title_field": "summary",
        "sort": "date",
        "fields": [
            F("summary", "評価の要旨", required=True),
            F("source_type", "評価者の種類", "enum", True, EVALUATION_SOURCE),
            F("evaluator", "評価者(氏名・所属)", private_only=True),
            F("evaluator_public", "評価者の公開用表記", help="例: 研修受講者 / 委託元の研修担当者"),
            F("date", "時期", "date"),
            F("quote", "原文(引用)", "textarea", help="要約ではなく原文を記録してください。"),
            F("metric_value", "数値", help="アンケート平均など"),
            F("metric_unit", "単位"),
            F("sample_size", "回答数・母数", "number"),
            F("consent_to_publish", "評価者が引用・公開に同意", "bool",
              help="オフの場合、公開用出力では原文を引用しません。"),
        ],
    },
    "learning": {
        "label": "学習履歴",
        "title_field": "name",
        "sort": "start",
        "fields": [
            F("name", "学習内容", required=True),
            F("provider", "提供元・教材"),
            F("status", "状態", "enum", True, LEARNING_STATUS),
            F("start", "開始", "date"),
            F("end", "終了", "date"),
            F("hours", "学習時間(時間)", "number"),
            F("outcome", "得たこと・成果物", "textarea"),
        ],
    },
    "improvements": {
        "label": "業務改善事例",
        "title_field": "name",
        "sort": "start",
        "fields": [
            F("name", "事例名", required=True),
            F("start", "開始", "date"),
            F("end", "終了", "date"),
            F("problem", "課題(状況)", "textarea", True),
            F("cause", "原因の分析", "textarea"),
            F("action", "実施した施策", "textarea", True),
            F("before", "改善前", help="例: 月40時間 / 手作業で3工程"),
            F("after", "改善後", help="例: 月12時間 / 1工程に統合"),
            F("measurement", "測定方法・出典"),
            F("contribution", "自分の貢献範囲", "enum", True, CONTRIBUTION),
            F("provability", "証明可能性", "enum", True, PROVABILITY),
            F("evidence", "根拠資料", "list"),
            F("reproducibility", "再現性", "enum", True, REPRODUCIBILITY),
            F("reproducibility_conditions", "再現の条件・前提", "textarea"),
            F("lesson", "他に転用できる知見", "textarea"),
        ],
    },
    "jobs": {
        "label": "求人・目標職種",
        "title_field": "title",
        "sort": "title",
        "fields": [
            F("title", "職種名", required=True),
            F("company", "企業名"),
            F("source_url", "求人URL"),
            F("requirements", "要件", "list", True,
              help="1行に1要件。先頭に「必須:」「歓迎:」を付けます。"
                   "照合語を指定する場合は末尾に [Python, 研修設計] のように書きます。"),
        ],
    },
}

# 出力対象外の管理用コレクション(本人の目標設定)。公開可否フィールドを持たない。
NO_COMMON_FIELDS = {"jobs"}

for _name, _col in COLLECTIONS.items():
    if _name in NO_COMMON_FIELDS:
        _col["fields"] = list(_col["fields"]) + [COMMON_FIELDS[3]]  # notes のみ
    else:
        _col["fields"] = list(_col["fields"]) + COMMON_FIELDS

ID_PREFIX = {
    "positions": "pos",
    "projects": "prj",
    "knowledge": "kno",
    "skills": "skl",
    "certifications": "crt",
    "deliverables": "dlv",
    "achievements": "ach",
    "evaluations": "evl",
    "learning": "lrn",
    "improvements": "imp",
    "jobs": "job",
    "links": "lnk",
}
PREFIX_TO_COLLECTION = {v: k for k, v in ID_PREFIX.items()}

PROFILE_FIELDS = [
    F("name", "氏名", required=True, private_only=True),
    F("name_public", "公開用の氏名表記", help="例: 本名 / 活動名 / イニシャル。公開用出力で使われます。"),
    F("headline", "肩書き・専門領域の一言", help="例: IT講師・教材制作者(研修設計/生成AI活用)"),
    F("summary", "職務要約(本人記述)", "textarea",
      help="記入すると職務経歴書ではこちらが優先されます。空欄なら登録データから下書きを生成します。"),
    F("self_pr", "自己PR(本人記述)", "textarea"),
    F("education", "学歴", "list", help="例: 2005-03 京都大学 理学部 卒業"),
    F("contact", "連絡先", "textarea", private_only=True),
    F("redact_terms", "伏せ字にする語", "list",
      help="顧客名・製品コード名など。本人用以外の出力で「[非開示]」に置換し、"
           "置換漏れがないか出力後に検査します。"),
]

# 関連付けの意味。リンクは無向で保存し、表示時に種類の組み合わせから意味を推定する。
RELATION_HINTS = {
    frozenset({"projects", "positions"}): "所属",
    frozenset({"achievements", "skills"}): "実証",
    frozenset({"achievements", "knowledge"}): "実証",
    frozenset({"deliverables", "skills"}): "実証",
    frozenset({"deliverables", "knowledge"}): "実証",
    frozenset({"improvements", "skills"}): "実証",
    frozenset({"improvements", "knowledge"}): "実証",
    frozenset({"evaluations", "achievements"}): "裏付け",
    frozenset({"evaluations", "deliverables"}): "裏付け",
    frozenset({"learning", "skills"}): "習得",
    frozenset({"learning", "knowledge"}): "習得",
    frozenset({"certifications", "skills"}): "証明",
    frozenset({"certifications", "knowledge"}): "証明",
}

# 誇張につながりやすい表現。検証時に警告し、置き換えを促す(自動では書き換えない)。
EXAGGERATION_TERMS = [
    "業界初", "世界初", "日本初", "国内初", "史上初", "日本一", "業界一", "No.1", "ナンバーワン",
    "トップクラス", "第一人者", "唯一", "圧倒的", "抜群", "卓越", "飛躍的", "劇的", "大幅",
    "完璧", "完全に", "必ず", "絶対", "あらゆる", "すべての", "誰よりも", "最高の", "最強",
    "天才", "カリスマ", "エキスパート", "スペシャリスト", "プロフェッショナル",
]

EVIDENCE_COLLECTIONS = ("achievements", "deliverables", "improvements", "evaluations",
                        "certifications", "projects")
SKILL_COLLECTIONS = ("skills", "knowledge")


def public_schema():
    """UI 用のスキーマ JSON。"""
    return {
        "collections": COLLECTIONS,
        "profile_fields": PROFILE_FIELDS,
        "audiences": AUDIENCES,
        "relation_hints": [
            {"pair": sorted(k), "label": v} for k, v in RELATION_HINTS.items()
        ],
    }
