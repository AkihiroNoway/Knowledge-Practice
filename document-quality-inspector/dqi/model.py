"""検査結果のデータモデル。"""
from __future__ import annotations

import hashlib
from dataclasses import asdict, dataclass, field

CATEGORIES = {
    "required": "必須",
    "prohibited": "禁止",
    "recommended": "推奨",
    "exception": "例外",
}
SEVERITIES = {"error": "エラー", "warning": "警告", "info": "情報"}
SEVERITY_ORDER = {"error": 0, "warning": 1, "info": 2}
METHODS = {"structure": "構造検査", "visual": "視覚検査"}
STATUS = {"open": "要対応", "excepted": "例外適用"}


@dataclass
class Location:
    part: str = ""            # OOXML パート名(例: ppt/slides/slide3.xml)
    slide: int | None = None  # PowerPoint: スライド番号(1始まり)
    shape: str = ""           # 図形名・ID
    paragraph: int | None = None  # Word: 段落番号(1始まり)
    sheet: str = ""           # Excel: シート名
    cell: str = ""            # Excel: セル番地
    page: int | None = None   # 描画ページ番号
    scope: str = ""           # slide / layout / master / theme / document / styles 等
    xpath: str = ""
    context: str = ""         # 対象文字列の抜粋

    def label(self) -> str:
        bits = []
        if self.slide is not None:
            bits.append(f"スライド{self.slide}")
        if self.page is not None:
            bits.append(f"描画{self.page}頁")
        if self.scope and self.scope not in ("slide", "document", "sheet"):
            bits.append({"layout": "レイアウト", "master": "マスター", "theme": "テーマ",
                         "styles": "スタイル定義", "presentation": "プレゼンテーション",
                         "workbook": "ブック", "render": "描画結果", "engine": "検査エンジン"}.get(self.scope, self.scope))
        if self.sheet:
            bits.append(f"シート「{self.sheet}」")
        if self.cell:
            bits.append(self.cell)
        if self.paragraph is not None:
            bits.append(f"段落{self.paragraph}")
        if self.shape:
            bits.append(f"図形「{self.shape}」")
        if self.context:
            c = self.context if len(self.context) <= 24 else self.context[:24] + "…"
            bits.append(f"「{c}」")
        if not bits and self.part:
            bits.append(self.part)
        return " / ".join(bits)


@dataclass
class Finding:
    rule_id: str
    title: str
    category: str          # required / prohibited / recommended
    severity: str          # error / warning / info
    method: str            # structure / visual
    location: Location
    message: str           # 何が起きているか
    evidence: str          # 検出根拠(XML 要素・値・閾値)
    suggestion: str        # 修正案
    fixable: bool = False
    status: str = "open"   # open / excepted
    exception_id: str = ""
    exception_reason: str = ""
    id: str = ""

    def __post_init__(self):
        if not self.id:
            key = "|".join([self.rule_id, self.location.part, self.location.xpath, self.location.cell,
                            str(self.location.slide), str(self.location.paragraph), str(self.location.page),
                            self.message])
            self.id = hashlib.sha1(key.encode("utf-8")).hexdigest()[:12]

    def to_dict(self) -> dict:
        d = asdict(self)
        d["location_label"] = self.location.label()
        d["category_label"] = CATEGORIES.get(self.category, self.category)
        d["severity_label"] = SEVERITIES.get(self.severity, self.severity)
        d["method_label"] = METHODS.get(self.method, self.method)
        d["status_label"] = STATUS.get(self.status, self.status)
        return d


@dataclass
class InspectionResult:
    file_name: str
    file_kind: str
    file_size: int
    sha256: str
    ruleset_name: str
    ruleset_version: str
    started_at: str
    finished_at: str = ""
    findings: list[Finding] = field(default_factory=list)
    visual: dict = field(default_factory=dict)   # 描画検査の実施状況
    stats: dict = field(default_factory=dict)    # 文書の統計(スライド数等)
    errors: list[str] = field(default_factory=list)  # 検査自体のエラー
    rules_executed: list[str] = field(default_factory=list)
    is_sample: bool = False

    def summary(self) -> dict:
        s = {"total": 0, "open": 0, "excepted": 0,
             "by_severity": {k: 0 for k in SEVERITIES},
             "by_category": {k: 0 for k in ("required", "prohibited", "recommended")},
             "by_method": {k: 0 for k in METHODS},
             "fixable": 0}
        for f in self.findings:
            s["total"] += 1
            if f.status == "excepted":
                s["excepted"] += 1
                continue
            s["open"] += 1
            s["by_severity"][f.severity] = s["by_severity"].get(f.severity, 0) + 1
            s["by_category"][f.category] = s["by_category"].get(f.category, 0) + 1
            s["by_method"][f.method] = s["by_method"].get(f.method, 0) + 1
            if f.fixable:
                s["fixable"] += 1
        s["verdict"] = "不合格" if s["by_severity"]["error"] else ("要確認" if s["by_severity"]["warning"] else "合格")
        return s

    def to_dict(self) -> dict:
        return {
            "file_name": self.file_name, "file_kind": self.file_kind, "file_size": self.file_size,
            "sha256": self.sha256, "ruleset_name": self.ruleset_name, "ruleset_version": self.ruleset_version,
            "started_at": self.started_at, "finished_at": self.finished_at,
            "summary": self.summary(), "visual": self.visual, "stats": self.stats,
            "errors": self.errors, "rules_executed": self.rules_executed, "is_sample": self.is_sample,
            "findings": [f.to_dict() for f in sorted(
                self.findings, key=lambda f: (f.status != "open", SEVERITY_ORDER.get(f.severity, 9),
                                              f.location.slide or 0, f.location.paragraph or 0, f.rule_id))],
        }
