"""検査エンジン。ファイルを開き、ルールを実行し、例外を適用して結果を返す。"""
from __future__ import annotations

import hashlib
import tempfile
import traceback
from datetime import datetime
from functools import cached_property
from pathlib import Path

from .model import Finding, InspectionResult, Location
from .ooxml import NS, OOXMLError, Package, detect_kind
from .rules import REGISTRY, RuleSet, load_ruleset, default_rules_path


class Context:
    def __init__(self, path: Path, kind: str, pkg: Package, render_dir: Path | None, visual: bool, dpi: int = 60):
        self.path = path
        self.kind = kind
        self.pkg = pkg
        self.render_dir = render_dir
        self.visual_enabled = visual
        self.dpi = dpi
        self._render = None
        self._rendered = False

    @cached_property
    def pptx(self):
        from .pptx_model import PptxModel
        return PptxModel(self.pkg)

    @cached_property
    def docx(self):
        from .docx_model import DocxModel
        return DocxModel(self.pkg)

    @cached_property
    def xlsx(self):
        from .xlsx_model import XlsxModel
        return XlsxModel(self.pkg)

    @property
    def render(self):
        if not self._rendered:
            self._rendered = True
            from .render import render
            out = self.render_dir or Path(tempfile.mkdtemp(prefix="dqi_out_"))
            self._render = render(self.path, out, dpi=self.dpi)
        return self._render

    def uses_font(self, name: str) -> bool:
        """文書がその書体を指定しているか(XML 内の typeface / rFonts を走査)。"""
        for n in self.pkg.names:
            if not n.endswith(".xml"):
                continue
            root = self.pkg.xml(n)
            if root is None:
                continue
            for el in root.iter("{%s}latin" % NS["a"], "{%s}ea" % NS["a"]):
                if el.get("typeface") == name:
                    return True
            for el in root.iter("{%s}rFonts" % NS["w"]):
                if name in el.attrib.values():
                    return True
            for el in root.iter("{%s}name" % NS["s"]):
                if el.get("val") == name:
                    return True
        return False


def sha256_of(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def inspect(path: str | Path, ruleset: RuleSet | None = None, visual: bool = True, render_dir: Path | None = None,
            display_name: str | None = None, dpi: int = 60) -> InspectionResult:
    """1ファイルを検査する。原本は読み取りのみ。"""
    path = Path(path)
    rs = ruleset or load_ruleset(default_rules_path())
    name = display_name or path.name
    kind = detect_kind(name)
    res = InspectionResult(file_name=name, file_kind=kind or "unknown",
                           file_size=path.stat().st_size if path.exists() else 0,
                           sha256=sha256_of(path) if path.exists() else "",
                           ruleset_name=rs.name, ruleset_version=rs.version,
                           started_at=datetime.now().isoformat(timespec="seconds"))
    if not kind:
        res.errors.append(f"対応していない拡張子です: {Path(name).suffix or '(なし)'}(対応: .pptx / .docx / .xlsx)")
        res.finished_at = datetime.now().isoformat(timespec="seconds")
        return res
    try:
        pkg = Package.open(path)
    except OOXMLError as e:
        res.errors.append(str(e))
        res.finished_at = datetime.now().isoformat(timespec="seconds")
        return res
    expected_prefix = {"pptx": "ppt/", "docx": "word/", "xlsx": "xl/"}[kind]
    try:
        main = pkg.main_part()
    except OOXMLError as e:
        main = ""
        res.errors.append(str(e))
    if main and not main.startswith(expected_prefix):
        res.errors.append(f"拡張子({Path(name).suffix})と中身の形式が一致しません(メインパート: {main})。正しい拡張子で保存し直してください")
    if res.errors:
        pkg.close()
        res.finished_at = datetime.now().isoformat(timespec="seconds")
        return res
    with pkg:
        ctx = Context(path, kind, pkg, render_dir, visual, dpi)
        findings: list[Finding] = []
        rules = rs.for_target(kind)
        vis_rules = [r for r in rules if r.method == "visual"]
        for rule in rules:
            if rule.method == "visual" and not visual:
                continue
            fn = REGISTRY[rule.check]["fn"]
            try:
                findings.extend(fn(ctx, rule) or [])
                res.rules_executed.append(rule.id)
            except OOXMLError as e:
                res.errors.append(f"{rule.id}: {e}")
            except Exception as e:  # noqa: BLE001  1ルールの失敗で全体を止めない
                res.errors.append(f"{rule.id}({rule.check})の実行中にエラー: {type(e).__name__}: {e}")
                tb = traceback.format_exc(limit=3)
                findings.append(Finding(rule_id=rule.id, title=rule.title, category=rule.category, severity="info",
                                        method=rule.method, location=Location(scope="engine"),
                                        message="検査ルールの実行に失敗したため、この項目は未検査です",
                                        evidence=f"{type(e).__name__}: {e}", suggestion="ファイルの破損や非対応構造の可能性があります。手動で確認してください"))
                res.stats.setdefault("traceback", []).append(tb)
        # 統計
        try:
            if kind == "pptx":
                m = ctx.pptx
                res.stats.update({"スライド数": len(m.slides), "レイアウト数": len(m.layouts), "マスター数": len(m.masters),
                                  "スライドサイズ(EMU)": f"{m.slide_w}×{m.slide_h}"})
            elif kind == "docx":
                m = ctx.docx
                res.stats.update({"段落数": len(m.paragraphs), "見出し数": sum(1 for p in m.paragraphs if p.level),
                                  "スタイル数": len(m.styles)})
            else:
                m = ctx.xlsx
                res.stats.update({"シート数": len(m.sheets), "セル数": sum(len(s.cells) for s in m.sheets),
                                  "数式セル数": sum(1 for s in m.sheets for c in s.cells.values() if c.formula)})
        except Exception as e:  # noqa: BLE001
            res.errors.append(f"文書構造の読み取りに失敗: {type(e).__name__}: {e}")
        # 描画検査の状況
        if not visual:
            res.visual = {"status": "skipped", "reason": "描画検査は無効に設定されています(--no-visual)"}
        elif not vis_rules:
            res.visual = {"status": "skipped", "reason": "有効な描画検査ルールがありません"}
        elif ctx._rendered and ctx._render is not None:
            res.visual = ctx._render.to_dict(render_dir)
        else:
            res.visual = {"status": "skipped", "reason": "描画検査は実行されませんでした"}
        rs.apply_exceptions(findings, name)
        # 重複除去(同一 ID)
        uniq = {}
        for f in findings:
            uniq.setdefault(f.id, f)
        res.findings = list(uniq.values())
    res.finished_at = datetime.now().isoformat(timespec="seconds")
    return res
