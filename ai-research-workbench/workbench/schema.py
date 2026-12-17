"""エンティティ定義(データモデル)。

各エンティティは SQLite のテーブルに 1 対 1 で対応する。
フィールド定義はテーブル作成・入力検証・API・画面のすべてで共有する
単一の情報源(Single Source of Truth)として扱う。
"""

# 記述の認識論的区分。画面・レポート・検査で共通に使う。
STATEMENT_KINDS = ["事実", "引用", "推測", "仮説", "解釈", "提案"]

RELIABILITY_LEVELS = ["A", "B", "C", "D", "E", "未評価"]
RELIABILITY_LABELS = {
    "A": "A 高い(査読論文・公的統計・一次資料)",
    "B": "B 比較的高い(公的機関報告・専門書・主要報道)",
    "C": "C 中程度(業界団体・企業調査・解説記事)",
    "D": "D 低い(個人ブログ・出典不明の二次情報)",
    "E": "E 要注意(AI出力・未検証情報・宣伝目的)",
    "未評価": "未評価",
}

SOURCE_TYPES = ["学術論文", "書籍", "公的資料", "報告書", "Webページ", "報道", "PDF資料", "AI出力", "その他"]
LINK_STATUSES = ["未確認", "正常", "リダイレクト", "リンク切れ", "エラー", "到達不能", "対象外"]

# フィールド型: text(短文), longtext(長文), int, enum, date(YYYY-MM-DD), url, bool, ref(外部キー)
def F(name, label, ftype="text", required=False, max_len=None, choices=None, ref=None, default=None,
      min_value=None, max_value=None):
    if max_len is None:
        max_len = {"text": 300, "longtext": 20000, "url": 2000}.get(ftype)
    return {
        "name": name, "label": label, "type": ftype, "required": required, "max_len": max_len,
        "choices": choices, "ref": ref, "default": default, "min": min_value, "max": max_value,
    }


ENTITIES = {
    "projects": {
        "label": "調査テーマ",
        "project_scoped": False,
        "title_field": "title",
        "fields": [
            F("title", "テーマ名", required=True, max_len=200),
            F("purpose", "目的・背景", "longtext"),
            F("scope", "調査範囲・対象外", "longtext"),
            F("audience", "想定読者・用途", "text"),
            F("status", "状態", "enum", choices=["計画中", "調査中", "分析中", "執筆中", "完了", "保留"], default="計画中"),
            F("tags", "タグ(カンマ区切り)", "text"),
            F("due_date", "期限", "date"),
            F("is_sample", "サンプルデータ", "bool", default=0),
        ],
    },
    "questions": {
        "label": "リサーチクエスチョン",
        "project_scoped": True,
        "title_field": "text",
        "fields": [
            F("text", "問い", required=True, max_len=500),
            F("level", "区分", "enum", choices=["主RQ", "副RQ"], default="主RQ"),
            F("priority", "優先度", "enum", choices=["高", "中", "低"], default="中"),
            F("status", "状態", "enum", choices=["未着手", "調査中", "回答済", "保留"], default="未着手"),
            F("answer_summary", "暫定回答", "longtext"),
            F("notes", "メモ", "longtext"),
        ],
    },
    "hypotheses": {
        "label": "仮説",
        "project_scoped": True,
        "title_field": "statement",
        "fields": [
            F("statement", "仮説", required=True, max_len=500),
            F("question_id", "対応するRQ", "ref", ref="questions"),
            F("role", "種別", "enum", choices=["主仮説", "対立仮説", "代替仮説"], default="主仮説"),
            F("parent_id", "対抗する仮説", "ref", ref="hypotheses"),
            F("status", "検証状態", "enum", choices=["未検証", "検証中", "支持", "部分的に支持", "棄却", "判定保留"], default="未検証"),
            F("confidence", "確信度(0-100)", "int", min_value=0, max_value=100, default=50),
            F("plan_method", "検証方法", "longtext"),
            F("plan_data", "必要なデータ・情報源", "longtext"),
            F("support_criteria", "支持の判定基準", "longtext"),
            F("refute_criteria", "反証条件(何が見つかれば棄却か)", "longtext"),
            F("due_date", "検証期限", "date"),
            F("result_note", "検証結果メモ", "longtext"),
        ],
    },
    "sources": {
        "label": "情報源",
        "project_scoped": True,
        "title_field": "title",
        "fields": [
            F("title", "タイトル", required=True, max_len=300),
            F("source_type", "種別", "enum", choices=SOURCE_TYPES, default="Webページ"),
            F("url", "URL", "url"),
            F("doi", "DOI・識別子", "text", max_len=200),
            F("authors", "著者", "text"),
            F("publisher", "発行主体", "text"),
            F("published_date", "発行日", "date"),
            F("accessed_date", "参照日", "date"),
            F("reliability", "信頼性評価", "enum", choices=RELIABILITY_LEVELS, default="未評価"),
            F("reliability_note", "信頼性の根拠", "longtext"),
            F("is_primary", "一次情報", "bool", default=0),
            F("file_id", "添付PDF", "text", max_len=80),
            F("file_name", "添付ファイル名", "text", max_len=255),
            F("link_status", "リンク状態", "enum", choices=LINK_STATUSES, default="未確認"),
            F("link_checked_at", "リンク確認日時", "text", max_len=40),
            F("link_detail", "リンク確認詳細", "text", max_len=500),
            F("notes", "メモ", "longtext"),
        ],
    },
    "evidence": {
        "label": "エビデンス",
        "project_scoped": True,
        "title_field": "content",
        "fields": [
            F("content", "内容", "longtext", required=True, max_len=10000),
            F("kind", "記述区分", "enum", choices=STATEMENT_KINDS, default="事実", required=True),
            F("source_id", "情報源", "ref", ref="sources"),
            F("locator", "所在(頁・節・時刻)", "text", max_len=200),
            F("verified", "原典で確認済み", "bool", default=0),
            F("strength", "強さ", "enum", choices=["強", "中", "弱"], default="中"),
            F("notes", "メモ", "longtext"),
        ],
    },
    "claims": {
        "label": "主張",
        "project_scoped": True,
        "title_field": "text",
        "fields": [
            F("text", "主張", "longtext", required=True, max_len=2000),
            F("kind", "記述区分", "enum", choices=STATEMENT_KINDS, default="解釈", required=True),
            F("question_id", "対応するRQ", "ref", ref="questions"),
            F("hypothesis_id", "関連する仮説", "ref", ref="hypotheses"),
            F("status", "確認状態", "enum", choices=["未確認", "確認済", "要修正", "撤回"], default="未確認"),
            F("confidence", "確信度(0-100)", "int", min_value=0, max_value=100, default=50),
            F("origin", "主張の出どころ", "enum", choices=["自分の分析", "文献", "AI出力", "関係者"], default="自分の分析"),
            F("notes", "メモ", "longtext"),
        ],
    },
    "links": {
        "label": "根拠の対応付け",
        "project_scoped": True,
        "title_field": "relation",
        "fields": [
            F("evidence_id", "エビデンス", "ref", ref="evidence", required=True),
            F("target_type", "対象種別", "enum", choices=["claim", "hypothesis"], required=True),
            F("target_id", "対象ID", "int", required=True, min_value=1),
            F("relation", "関係", "enum", choices=["支持", "反証", "補足"], default="支持", required=True),
            F("note", "対応付けの理由", "longtext"),
        ],
    },
    "challenges": {
        "label": "反証・反例・限界",
        "project_scoped": True,
        "title_field": "content",
        "fields": [
            F("content", "内容", "longtext", required=True, max_len=5000),
            F("kind", "種別", "enum", choices=["反証", "反例", "代替説明", "方法上の限界", "前提への疑問"], default="反証"),
            F("target_type", "対象種別", "enum", choices=["claim", "hypothesis", "project"], default="hypothesis"),
            F("target_id", "対象ID", "int", min_value=1),
            F("source_id", "情報源", "ref", ref="sources"),
            F("status", "対応状況", "enum", choices=["未対応", "検討中", "反論済", "受容して修正", "保留"], default="未対応"),
            F("response", "対応・反論", "longtext"),
        ],
    },
    "conflicts": {
        "label": "矛盾・相違点",
        "project_scoped": True,
        "title_field": "topic",
        "fields": [
            F("topic", "論点", required=True, max_len=300),
            F("kind", "種別", "enum", choices=["矛盾", "数値の相違", "定義の相違", "時点の相違", "方法の相違", "解釈の相違"], default="矛盾"),
            F("source_a_id", "情報源A", "ref", ref="sources"),
            F("statement_a", "Aの記述", "longtext"),
            F("source_b_id", "情報源B", "ref", ref="sources"),
            F("statement_b", "Bの記述", "longtext"),
            F("analysis", "相違の原因分析", "longtext"),
            F("status", "状態", "enum", choices=["未解決", "調査中", "解決済", "併記"], default="未解決"),
            F("resolution", "結論・扱い", "longtext"),
        ],
    },
    "ai_comparisons": {
        "label": "AI比較",
        "project_scoped": True,
        "title_field": "title",
        "fields": [
            F("title", "比較名", required=True, max_len=200),
            F("prompt", "共通プロンプト", "longtext", required=True),
            F("question_id", "対応するRQ", "ref", ref="questions"),
            F("summary", "比較所見", "longtext"),
        ],
    },
    "ai_responses": {
        "label": "AI回答",
        "project_scoped": True,
        "title_field": "provider",
        "fields": [
            F("comparison_id", "比較", "ref", ref="ai_comparisons", required=True),
            F("provider", "AIサービス", "enum", choices=["ChatGPT", "Claude", "Gemini", "その他"], required=True),
            F("model", "モデル名", "text", max_len=100),
            F("response", "回答本文", "longtext", required=True, max_len=100000),
            F("obtained_at", "取得日", "date"),
            F("method", "取得方法", "enum", choices=["手動貼付", "API"], default="手動貼付"),
            F("rating_accuracy", "正確性(1-5)", "int", min_value=1, max_value=5),
            F("rating_evidence", "根拠提示(1-5)", "int", min_value=1, max_value=5),
            F("rating_usefulness", "有用性(1-5)", "int", min_value=1, max_value=5),
            F("notes", "評価メモ", "longtext"),
        ],
    },
    "report_sections": {
        "label": "レポート構成",
        "project_scoped": True,
        "title_field": "title",
        "fields": [
            F("title", "見出し", required=True, max_len=200),
            F("level", "階層", "int", min_value=1, max_value=3, default=1),
            F("position", "並び順", "int", min_value=0, max_value=100000, default=0),
            F("purpose", "この節の役割", "text", max_len=500),
            F("body", "本文(Markdown)", "longtext", max_len=50000),
            F("claim_ids", "引用する主張ID(カンマ区切り)", "text", max_len=500),
            F("status", "執筆状態", "enum", choices=["未着手", "下書き", "推敲中", "完成"], default="未着手"),
        ],
    },
}

# 表示順(画面タブ・エクスポート順)。参照される側を先に置く。
ENTITY_ORDER = [
    "projects", "questions", "hypotheses", "sources", "evidence", "claims", "links",
    "challenges", "conflicts", "ai_comparisons", "ai_responses", "report_sections",
]


def field_map(entity):
    return {f["name"]: f for f in ENTITIES[entity]["fields"]}


def public_schema():
    """フロントエンドに渡すスキーマ(関数オブジェクト等を含まない)。"""
    return {
        "entities": ENTITIES,
        "order": ENTITY_ORDER,
        "statement_kinds": STATEMENT_KINDS,
        "reliability_labels": RELIABILITY_LABELS,
    }
