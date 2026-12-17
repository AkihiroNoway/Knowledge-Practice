"""管理対象・状態・関連種別などのドメイン定数。

ここを唯一の定義元とし、API (/api/meta) 経由で画面にも配布する。
"""
from __future__ import annotations

APP_NAME = "研修要求トレーサビリティ管理"
APP_VERSION = "1.0.0"
SCHEMA_VERSION = 1

# rank は上流(小)→下流(大)の順序。関連の向きの正規化と、追跡(トレース)の方向判定に使う。
ITEM_TYPES: list[dict] = [
    {
        "code": "FB", "label": "顧客フィードバック", "rank": 0, "has_minutes": False,
        "fields": [
            {"key": "received_on", "label": "受領日", "kind": "date"},
            {"key": "provider", "label": "提供者", "kind": "text"},
            {"key": "channel", "label": "経路", "kind": "select",
             "options": ["アンケート", "面談", "メール", "会議", "その他"]},
        ],
    },
    {
        "code": "CHG", "label": "変更要求", "rank": 1, "has_minutes": False,
        "fields": [
            {"key": "requested_by", "label": "依頼者", "kind": "text"},
            {"key": "requested_on", "label": "依頼日", "kind": "date"},
            {"key": "due", "label": "対応期限", "kind": "date"},
            {"key": "reason", "label": "変更理由", "kind": "textarea"},
        ],
    },
    {
        "code": "CR", "label": "顧客要求", "rank": 2, "has_minutes": False,
        "fields": [
            {"key": "source", "label": "出典", "kind": "text"},
            {"key": "stakeholder", "label": "要求元", "kind": "text"},
        ],
    },
    {
        "code": "CON", "label": "制約条件", "rank": 3, "has_minutes": False,
        "fields": [
            {"key": "category", "label": "分類", "kind": "select",
             "options": ["時間", "環境", "予算", "人員", "規程", "その他"]},
            {"key": "value", "label": "条件値", "kind": "text"},
        ],
    },
    {
        "code": "LP", "label": "受講者像", "rank": 3, "has_minutes": False,
        "fields": [
            {"key": "role", "label": "職種・役割", "kind": "text"},
            {"key": "headcount", "label": "想定人数", "kind": "number"},
            {"key": "prerequisite", "label": "前提知識", "kind": "textarea"},
        ],
    },
    {
        "code": "TR", "label": "研修要求", "rank": 4, "has_minutes": False,
        "fields": [
            {"key": "rationale", "label": "根拠", "kind": "textarea"},
        ],
    },
    {
        "code": "OBJ", "label": "到達目標", "rank": 5, "has_minutes": False,
        "fields": [
            {"key": "level", "label": "到達レベル", "kind": "select",
             "options": ["記憶", "理解", "応用", "分析", "評価", "創造"]},
            {"key": "criteria", "label": "達成基準", "kind": "textarea"},
        ],
    },
    {
        "code": "CUR", "label": "カリキュラム項目", "rank": 6, "has_minutes": True,
        "fields": [
            {"key": "day", "label": "実施日(日目)", "kind": "number"},
            {"key": "order", "label": "順序", "kind": "number"},
            {"key": "method", "label": "形式", "kind": "select",
             "options": ["講義", "演習", "講義+演習", "グループワーク", "その他"]},
        ],
    },
    {
        "code": "MAT", "label": "教材・スライド", "rank": 7, "has_minutes": False,
        "fields": [
            {"key": "format", "label": "形式", "kind": "select",
             "options": ["スライド", "テキスト", "ハンズオン手順書", "動画", "その他"]},
            {"key": "ref", "label": "ファイル・URL", "kind": "text"},
            {"key": "pages", "label": "枚数・頁数", "kind": "number"},
        ],
    },
    {
        "code": "EX", "label": "演習", "rank": 8, "has_minutes": True,
        "fields": [
            {"key": "mode", "label": "実施形態", "kind": "select",
             "options": ["個人", "ペア", "グループ"]},
            {"key": "deliverable", "label": "成果物", "kind": "text"},
        ],
    },
    {
        "code": "EV", "label": "評価項目", "rank": 9, "has_minutes": False,
        "fields": [
            {"key": "method", "label": "評価方法", "kind": "select",
             "options": ["テスト", "実技", "レポート", "観察", "アンケート", "その他"]},
            {"key": "criteria", "label": "合格基準", "kind": "textarea"},
            {"key": "weight", "label": "配点", "kind": "number"},
        ],
    },
]

TYPE_MAP: dict[str, dict] = {t["code"]: t for t in ITEM_TYPES}
TYPE_CODES: list[str] = [t["code"] for t in ITEM_TYPES]
# 画面表示・一覧の既定順(業務の流れ順)
DISPLAY_ORDER: list[str] = ["CR", "TR", "CON", "LP", "OBJ", "CUR", "MAT", "EX", "EV", "FB", "CHG"]

STATUSES = ["下書き", "レビュー待ち", "承認済", "差戻し", "廃止"]
UNAPPROVED_STATUSES = ["下書き", "レビュー待ち", "差戻し"]
PROGRESSES = ["未着手", "対応中", "対応済", "対象外"]
OPEN_PROGRESSES = ["未着手", "対応中"]
PRIORITIES = ["高", "中", "低"]

# 承認操作: action -> (許可される現状態, 遷移後状態, コメント必須)
APPROVAL_ACTIONS: dict[str, tuple[list[str], str, bool]] = {
    "submit": (["下書き", "差戻し"], "レビュー待ち", False),
    "approve": (["下書き", "レビュー待ち", "差戻し"], "承認済", False),
    "reject": (["レビュー待ち"], "差戻し", True),
    "obsolete": (["下書き", "レビュー待ち", "承認済", "差戻し"], "廃止", True),
    "reopen": (["承認済", "差戻し", "廃止"], "下書き", False),
}
APPROVAL_ACTION_LABELS = {
    "submit": "レビュー依頼", "approve": "承認", "reject": "差戻し",
    "obsolete": "廃止", "reopen": "下書きに戻す",
}

LINK_KINDS = ["派生", "展開", "詳細化", "充足", "使用", "実施", "検証", "評価",
              "制約", "対象", "根拠", "起因", "影響", "関連"]

_DEFAULT_KIND: dict[tuple[str, str], str] = {
    ("FB", "CHG"): "起因", ("CR", "TR"): "派生", ("TR", "OBJ"): "展開",
    ("OBJ", "CUR"): "展開", ("OBJ", "MAT"): "充足", ("OBJ", "EX"): "検証",
    ("OBJ", "EV"): "評価", ("CUR", "MAT"): "使用", ("CUR", "EX"): "実施",
    ("MAT", "EX"): "使用", ("EX", "EV"): "評価", ("CUR", "EV"): "評価",
}


def default_link_kind(src_type: str, tgt_type: str) -> str:
    """型の組から既定の関連種別を返す。"""
    if src_type == tgt_type:
        return "詳細化"
    if (src_type, tgt_type) in _DEFAULT_KIND:
        return _DEFAULT_KIND[(src_type, tgt_type)]
    return {"CHG": "影響", "FB": "根拠", "CR": "派生", "CON": "制約",
            "LP": "対象", "TR": "展開"}.get(src_type, "関連")


# 入力値の境界
LIMITS = {
    "title_max": 200,
    "text_max": 5000,
    "attr_text_max": 1000,
    "minutes_max": 100_000,
    "tags_max": 300,
    "owner_max": 100,
    "project_name_max": 200,
}
PROJECT_CODE_PATTERN = r"^[A-Z][A-Z0-9]{1,7}$"


def meta() -> dict:
    """画面へ配布するメタ情報。"""
    return {
        "app_name": APP_NAME,
        "version": APP_VERSION,
        "types": ITEM_TYPES,
        "display_order": DISPLAY_ORDER,
        "statuses": STATUSES,
        "progresses": PROGRESSES,
        "priorities": PRIORITIES,
        "link_kinds": LINK_KINDS,
        "approval_actions": {k: {"from": v[0], "to": v[1], "comment_required": v[2],
                                 "label": APPROVAL_ACTION_LABELS[k]}
                             for k, v in APPROVAL_ACTIONS.items()},
        "limits": LIMITS,
        "project_code_pattern": PROJECT_CODE_PATTERN,
    }
