"""自動修正。修正計画(プレビュー)→ 承認 → 原本とは別ファイルへ出力。

- 原本は一切変更しない(出力先が原本と同一パスなら拒否)。
- 出力先に既存ファイルがある場合は上書きせず、連番を付けた別名で保存する。
- 修正後のファイルは ZIP/XML の整合を再検証してから確定する。
"""
from __future__ import annotations

import copy
import hashlib
import io
import re
import shutil
import zipfile
from dataclasses import asdict, dataclass
from datetime import datetime
from pathlib import Path

from lxml import etree

from .ooxml import NS, Package, detect_kind, element_path, local_name, q
from .rules import RuleSet, default_rules_path, load_ruleset


@dataclass
class FixAction:
    id: str
    rule_id: str
    action: str
    part: str
    xpath: str
    description: str
    before: str
    after: str
    location: str = ""

    def to_dict(self):
        return asdict(self)


def _aid(*parts) -> str:
    return hashlib.sha1("|".join(parts).encode()).hexdigest()[:10]


def _rule(rs: RuleSet, check: str):
    return next((r for r in rs.rules if r.check == check and r.enabled), None)


class _Plan:
    def __init__(self, pkg: Package, rs: RuleSet):
        self.pkg = pkg
        self.rs = rs
        self.actions: list[FixAction] = []
        self.ops: dict[str, tuple] = {}

    def add(self, rule_id, action, part, el, desc, before, after, op, loc=""):
        xp = element_path(el)
        aid = _aid(part, xp, action, after)
        if aid in self.ops:
            return
        self.actions.append(FixAction(aid, rule_id, action, part, xp, desc, before, after, loc))
        self.ops[aid] = op


# ------------------------------------------------------------------ PPTX
def _plan_pptx(plan: _Plan):
    from .pptx_model import PptxModel
    m = PptxModel(plan.pkg)
    rs = plan.rs
    parts = list(m.all_parts())

    def label(pi, el=None):
        base = f"スライド{pi.slide_no}" if pi.scope == "slide" else f"{'レイアウト' if pi.scope == 'layout' else 'マスター'}「{pi.name}」"
        sp = m.shape_of(el) if el is not None else None
        return base + (f" / {m.shape_label(sp)}" if sp is not None else "")

    r = _rule(rs, "pptx.prohibited_shapes")
    if r:
        bad = set(r.p("prohibited"))
        repl = r.p("replace_with")
        for pi in parts:
            for g in pi.root.iter(q("a:prstGeom")):
                if g.get("prst") in bad:
                    plan.add(r.id, "shape_to_rect", pi.part, g, "禁止図形を直角矩形に置換(位置・寸法・文字は保持)",
                             g.get("prst"), repl, ("set_prst", repl), label(pi, g))
    r = _rule(rs, "pptx.prohibited_effects")
    if r:
        effects = set(r.p("effects"))
        for pi in parts:
            for el in list(pi.root.iter(q("a:effectLst"), q("a:effectDag"))):
                for c in el:
                    if local_name(c) in effects:
                        plan.add(r.id, "remove_effect", pi.part, c, "禁止効果を削除", local_name(c), "(削除)", ("remove",), label(pi, c))
            if r.p("gradient"):
                for g in pi.root.iter(q("a:gradFill")):
                    gs = g.find(".//a:gs", NS)
                    col = gs[0] if gs is not None and len(gs) else None
                    desc = etree.tostring(col, encoding=str).split(" xmlns")[0] + "…" if col is not None else "?"
                    plan.add(r.id, "grad_to_solid", pi.part, g, "グラデーションを単色(先頭の色)に変更", "a:gradFill", f"a:solidFill({local_name(col) if col is not None else ''} {col.get('val') if col is not None else ''})",
                             ("grad_to_solid",), label(pi, g))
            if r.p("pattern"):
                for g in pi.root.iter(q("a:pattFill")):
                    plan.add(r.id, "patt_to_solid", pi.part, g, "パターン塗りを単色(前景色)に変更", f"a:pattFill {g.get('prst')}", "a:solidFill",
                             ("patt_to_solid",), label(pi, g))
            if r.p("three_d"):
                for el in pi.root.iter(q("a:sp3d")):
                    if len(el) or el.attrib:
                        plan.add(r.id, "remove_3d", pi.part, el, "3-D 書式を削除", "a:sp3d", "(削除)", ("remove",), label(pi, el))
                for el in pi.root.iter(q("a:scene3d")):
                    cam = el.find("a:camera", NS)
                    if cam is not None and cam.get("prst", "orthographicFront") != "orthographicFront":
                        plan.add(r.id, "remove_3d", pi.part, el, "3-D 回転を削除", f"camera {cam.get('prst')}", "(削除)", ("remove",), label(pi, el))
            if r.p("theme_references"):
                th = m.theme_for(pi)
                for st in pi.root.iter(q("p:style")):
                    er = st.find("a:effectRef", NS)
                    if er is not None and 0 < int(er.get("idx", "0")) <= len(th.effect_styles):
                        lst = th.effect_styles[int(er.get("idx")) - 1].find("a:effectLst", NS)
                        if lst is not None and any(local_name(c) in effects for c in lst):
                            plan.add(r.id, "effect_ref_zero", pi.part, er, "テーマ効果スタイルの参照を解除(継承される影等を無効化)",
                                     f"effectRef idx={er.get('idx')}", "effectRef idx=0", ("set_attr", "idx", "0"), label(pi, er))
                    fr = st.find("a:fillRef", NS)
                    if fr is not None and 0 < int(fr.get("idx", "0")) < 1000 and int(fr.get("idx")) <= len(th.fill_styles):
                        if local_name(th.fill_styles[int(fr.get("idx")) - 1]) == "gradFill":
                            sppr = st.getparent().find("p:spPr", NS)
                            explicit = sppr is not None and any(sppr.find(f"a:{k}", NS) is not None for k in ("solidFill", "noFill", "gradFill", "blipFill", "pattFill"))
                            if not explicit:
                                plan.add(r.id, "fill_ref_solid", pi.part, fr, "テーマ塗りスタイル(グラデーション)の参照を単色スタイルに変更",
                                         f"fillRef idx={fr.get('idx')}", "fillRef idx=1(単色)", ("set_attr", "idx", "1"), label(pi, fr))
    r = _rule(rs, "pptx.background")
    if r:
        allowed = r.p("allowed")
        for pi in parts:
            bg = pi.root.find("./p:cSld/p:bg", NS)
            if bg is None:
                continue
            bgpr = bg.find("p:bgPr", NS)
            need = False
            if bgpr is not None:
                fill = next((c for c in bgpr if local_name(c) != "effectLst"), None)
                if fill is not None and local_name(fill) in ("gradFill", "pattFill"):
                    need = True
                elif fill is not None and local_name(fill) == "solidFill" and len(fill):
                    col, _ = m.resolve_color(fill[0], pi)
                    need = bool(col) and col not in allowed
            else:
                ref = bg.find("p:bgRef", NS)
                th = m.theme_for(pi)
                idx = int(ref.get("idx", "0")) if ref is not None else 0
                need = idx >= 1001 and idx - 1001 < len(th.bg_fill_styles) and local_name(th.bg_fill_styles[idx - 1001]) in ("gradFill", "pattFill")
            if need:
                plan.add(r.id, "bg_white", pi.part, bg, "背景を白の単色に変更", "グラデーション/パターン/規定外色", f"solidFill {allowed[0]}",
                         ("bg_solid", allowed[0]), label(pi))
    r = _rule(rs, "pptx.font_family")
    r2 = _rule(rs, "pptx.theme_fonts")
    if r or r2:
        base = r or r2
        target = base.p("allowed")[0]
        ok = set(base.p("allowed")) | set(r.p("code_fonts") if r else [])
        for pi in parts:
            for el in pi.root.iter(q("a:latin"), q("a:ea"), q("a:cs")):
                tf = el.get("typeface")
                if tf and not tf.startswith("+") and tf not in ok:
                    plan.add(base.id, "set_font", pi.part, el, f"書体を「{target}」に変更", tf, target, ("set_attr", "typeface", target), label(pi, el))
        for mp, th in m.themes.items():
            if th.root is None:
                continue
            for kind in ("majorFont", "minorFont"):
                f = th.root.find(f".//a:fontScheme/a:{kind}", NS)
                if f is None:
                    continue
                for el in [f.find("a:latin", NS), f.find("a:ea", NS)] + f.findall("a:font[@script='Jpan']", NS):
                    if el is not None and el.get("typeface") and el.get("typeface") not in ok:
                        plan.add((r2 or base).id, "set_theme_font", th.part, el, f"テーマ{'見出し' if kind == 'majorFont' else '本文'}フォントを「{target}」に変更",
                                 el.get("typeface"), target, ("set_attr", "typeface", target), f"テーマ {th.part}")
                ea = f.find("a:ea", NS)
                if ea is not None and not ea.get("typeface"):
                    plan.add((r2 or base).id, "set_theme_font", th.part, ea, f"テーマ{'見出し' if kind == 'majorFont' else '本文'}の日本語フォントを「{target}」に設定",
                             "(未設定)", target, ("set_attr", "typeface", target), f"テーマ {th.part}")
    r = _rule(rs, "pptx.animation")
    if r:
        for pi in m.slides:
            for tag in ("p:transition", "p:timing"):
                el = pi.root.find(tag, NS)
                if el is not None and (tag == "p:timing" or len(el)):
                    plan.add(r.id, "remove_anim", pi.part, el, "画面切替・アニメーションを削除", tag, "(削除)", ("remove",), label(pi))
            for alt in pi.root.findall("mc:AlternateContent", NS):
                if alt.find(".//p:transition", NS) is not None:
                    plan.add(r.id, "remove_anim", pi.part, alt, "画面切替(互換ブロック)を削除", "mc:AlternateContent/p:transition", "(削除)", ("remove",), label(pi))


# ------------------------------------------------------------------ DOCX
W = NS["w"]


def _w(n):
    return "{%s}%s" % (W, n)


PPR_ORDER = ["pStyle", "keepNext", "keepLines", "pageBreakBefore"]


def _plan_docx(plan: _Plan):
    from .checks.docx_checks import _is_code_para
    from .docx_model import DocxModel
    m = DocxModel(plan.pkg)
    rs = plan.rs
    rf_rule = _rule(rs, "docx.font_family") or _rule(rs, "docx.style_fonts")
    code_rule = _rule(rs, "docx.code_font")
    code_fonts = code_rule.p("code_fonts") if code_rule else ["Cascadia Code"]
    code_paras = {}
    if code_rule:
        for p in m.paragraphs:
            ok, why = _is_code_para(p, code_rule)
            if ok:
                code_paras[id(p.el)] = (p, why)
    if rf_rule:
        target = rf_rule.p("allowed")[0]
        allowed = set(rf_rule.p("allowed")) | set(rf_rule.p("code_fonts"))
        for part, root in ((m.doc_part, m.doc), (m.styles_part, m.styles_root)):
            if root is None:
                continue
            for rf in root.iter(_w("rFonts")):
                p_el = next((a for a in rf.iterancestors() if a.tag == _w("p")), None)
                if p_el is not None and id(p_el) in code_paras:
                    continue
                for slot in ("ascii", "hAnsi", "eastAsia", "cs"):
                    v = rf.get(_w(slot))
                    if v and v not in allowed:
                        plan.add(rf_rule.id, "set_font", part, rf, f"書体({slot})を「{target}」に変更", v, target,
                                 ("set_attr", _w(slot), target), f"{part}")
                # テーマ参照(asciiTheme 等)はテーマフォント側の修正で解決する
        if m.theme_part:
            th = plan.pkg.xml(m.theme_part)
            for kind in ("majorFont", "minorFont"):
                f = th.find(f".//a:fontScheme/a:{kind}", NS)
                if f is None:
                    continue
                for el in [f.find("a:latin", NS), f.find("a:ea", NS)] + f.findall("a:font[@script='Jpan']", NS):
                    if el is not None and el.get("typeface") and el.get("typeface") not in allowed:
                        plan.add(rf_rule.id, "set_theme_font", m.theme_part, el, f"テーマ{'見出し' if kind == 'majorFont' else '本文'}フォントを「{target}」に変更",
                                 el.get("typeface"), target, ("set_attr", "typeface", target), f"テーマ {m.theme_part}")
    if code_rule:
        for key, (p, why) in code_paras.items():
            for r, t, a, e, src in p.runs:
                if a not in code_fonts:
                    plan.add(code_rule.id, "code_font", m.doc_part, r, f"コード部分の書体を「{code_fonts[0]}」に変更(判定: {why})",
                             a, code_fonts[0], ("code_font", code_fonts[0]), f"段落{p.index}「{p.text[:20]}」")
    br = _rule(rs, "docx.chapter_page_break")
    if br:
        lvl = br.p("chapter_level")
        sids = {p.style_id for p in m.paragraphs if p.level == lvl and not p.in_table}
        for sid in sorted(sids):
            st = m.styles.get(sid)
            if st is None:
                continue
            on, _src = m.effective_ppr_flag(etree.Element(_w("p")), sid, "pageBreakBefore")
            if not on:
                style_el = m.styles_root.find(f"w:style[@w:styleId='{sid}']", NS)
                plan.add(br.id, "page_break_before", m.styles_part, style_el, f"段落スタイル「{st.name}」に「段落前で改ページ」を設定",
                         "pageBreakBefore なし", "pageBreakBefore あり", ("page_break_before",), f"スタイル「{st.name}」")


# ------------------------------------------------------------------ XLSX
def _plan_xlsx(plan: _Plan):
    from .xlsx_model import XlsxModel
    m = XlsxModel(plan.pkg)
    r = _rule(plan.rs, "xlsx.notation_variance")
    if not r or not r.p("report_whitespace"):
        return
    ws = " \u3000\t"
    used_sst = set()
    for s in m.sheets:
        for cell in s.cells.values():
            if cell.t == "s" and isinstance(cell.value, str) and cell.value != cell.value.strip(ws):
                v = cell.el.find("s:v", NS)
                used_sst.add(int(v.text))
            elif cell.t == "inlineStr" and isinstance(cell.value, str) and cell.value != cell.value.strip(ws):
                for t in cell.el.iter(q("s:t")):
                    plan.add(r.id, "trim", s.part, t, "セル値の前後の空白を削除", repr(t.text), repr((t.text or "").strip(ws)),
                             ("trim",), f"シート「{s.name}」{cell.ref}")
    if used_sst and m.sst_part:
        root = plan.pkg.xml(m.sst_part)
        sis = root.findall("s:si", NS)
        for i in sorted(used_sst):
            ts = list(sis[i].iter(q("s:t")))
            if ts:
                plan.add(r.id, "trim_sst", m.sst_part, sis[i], "共有文字列の前後の空白を削除(同じ文字列を使う全セルに適用)",
                         repr("".join(t.text or "" for t in ts)), repr("".join(t.text or "" for t in ts).strip(ws)), ("trim_si",),
                         f"共有文字列 #{i}")


# ------------------------------------------------------------------ 適用
def build_plan(path: str | Path, ruleset: RuleSet | None = None) -> list[FixAction]:
    rs = ruleset or load_ruleset(default_rules_path())
    with Package.open(path) as pkg:
        plan = _Plan(pkg, rs)
        {"pptx": _plan_pptx, "docx": _plan_docx, "xlsx": _plan_xlsx}[detect_kind(path)](plan)
        return plan.actions


def _insert_ppr_child(ppr, child):
    """w:pPr 内の子要素順序(pStyle, keepNext, keepLines, pageBreakBefore, ...)を守って挿入。"""
    name = local_name(child)
    idx = PPR_ORDER.index(name)
    pos = 0
    for i, c in enumerate(ppr):
        ln = local_name(c)
        if ln in PPR_ORDER and PPR_ORDER.index(ln) < idx:
            pos = i + 1
    ppr.insert(pos, child)


def _apply_op(el, op):
    kind = op[0]
    if kind == "set_prst":
        el.set("prst", op[1])
        av = el.find("a:avLst", NS)
        if av is not None:
            for c in list(av):
                av.remove(c)
    elif kind == "remove":
        el.getparent().remove(el)
    elif kind == "set_attr":
        el.set(op[1], op[2])
    elif kind == "grad_to_solid":
        gs = el.find(".//a:gs", NS)
        sf = etree.Element(q("a:solidFill"))
        if gs is not None and len(gs):
            sf.append(copy.deepcopy(gs[0]))
        else:
            etree.SubElement(sf, q("a:srgbClr"), val="FFFFFF")
        el.getparent().replace(el, sf)
    elif kind == "patt_to_solid":
        fg = el.find("a:fgClr", NS)
        sf = etree.Element(q("a:solidFill"))
        if fg is not None and len(fg):
            sf.append(copy.deepcopy(fg[0]))
        else:
            etree.SubElement(sf, q("a:srgbClr"), val="FFFFFF")
        el.getparent().replace(el, sf)
    elif kind == "bg_solid":
        for c in list(el):
            el.remove(c)
        bgpr = etree.SubElement(el, q("p:bgPr"))
        sf = etree.SubElement(bgpr, q("a:solidFill"))
        etree.SubElement(sf, q("a:srgbClr"), val=op[1])
        etree.SubElement(bgpr, q("a:effectLst"))
    elif kind == "theme_to_font":
        _, slot, plain, target = op
        del el.attrib[_w(slot)]
        el.set(_w(plain), target)
    elif kind == "code_font":
        rpr = el.find("w:rPr", NS)
        if rpr is None:
            rpr = etree.Element(_w("rPr"))
            el.insert(0, rpr)
        rf = rpr.find("w:rFonts", NS)
        if rf is None:
            rf = etree.Element(_w("rFonts"))
            rs = rpr.find("w:rStyle", NS)
            rpr.insert(1 if rs is not None else 0, rf)
        for a in ("asciiTheme", "hAnsiTheme"):
            rf.attrib.pop(_w(a), None)
        rf.set(_w("ascii"), op[1])
        rf.set(_w("hAnsi"), op[1])
    elif kind == "page_break_before":
        ppr = el.find("w:pPr", NS)
        if ppr is None:
            ppr = etree.Element(_w("pPr"))
            # w:style の子順序: name, aliases, basedOn, next, link, ..., pPr, rPr
            rpr = el.find("w:rPr", NS)
            if rpr is not None:
                rpr.addprevious(ppr)
            else:
                el.append(ppr)
        _insert_ppr_child(ppr, etree.Element(_w("pageBreakBefore")))
    elif kind == "trim":
        el.text = (el.text or "").strip(" \u3000\t")
    elif kind == "trim_si":
        ts = list(el.iter(q("s:t")))
        if ts:
            ts[0].text = (ts[0].text or "").lstrip(" \u3000\t")
            ts[-1].text = (ts[-1].text or "").rstrip(" \u3000\t")
            for t in ts:
                if t.text and t.text != t.text.strip():
                    t.set("{http://www.w3.org/XML/1998/namespace}space", "preserve")


def _nsmap(root) -> dict:
    ns = {}
    for el in root.iter():
        if not isinstance(el.tag, str):
            continue
        for k, v in el.nsmap.items():
            if k and k not in ns:
                ns[k] = v
    return ns


def safe_output_path(src: Path, out: Path | None = None, out_dir: Path | None = None) -> Path:
    src = Path(src).resolve()
    if out is None:
        stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        out = (out_dir or src.parent) / f"{src.stem}_修正版_{stamp}{src.suffix}"
    out = Path(out).resolve()
    if out == src:
        raise ValueError("出力先が原本と同じです。原本の上書きはできません")
    base, n = out, 1
    while out.exists():
        out = base.with_name(f"{base.stem}({n}){base.suffix}")
        n += 1
    return out


def apply_fixes(path: str | Path, approved_ids: list[str] | None, out: Path | None = None, out_dir: Path | None = None,
                ruleset: RuleSet | None = None) -> dict:
    """承認された修正のみ適用し、別ファイルへ出力する。approved_ids=None は全件承認。"""
    src = Path(path)
    rs = ruleset or load_ruleset(default_rules_path())
    dest = safe_output_path(src, out, out_dir)
    src_hash = hashlib.sha256(src.read_bytes()).hexdigest()
    with Package.open(src) as pkg:
        plan = _Plan(pkg, rs)
        {"pptx": _plan_pptx, "docx": _plan_docx, "xlsx": _plan_xlsx}[detect_kind(src)](plan)
        chosen = [a for a in plan.actions if approved_ids is None or a.id in set(approved_ids)]
        unknown = sorted(set(approved_ids or []) - {a.id for a in plan.actions})
        # 先に対象要素をすべて解決してから変更する(XPath のずれを防ぐ)
        resolved = []
        for a in chosen:
            root = pkg.xml(a.part)
            hits = root.getroottree().xpath(a.xpath, namespaces=_nsmap(root)) if root is not None else []
            if hits:
                resolved.append((a, hits[0]))
        removed = set()
        for a, el in resolved:
            if any(anc in removed for anc in el.iterancestors()) or el in removed:
                continue
            op = plan.ops[a.id]
            if op[0] == "remove":
                removed.add(el)
            _apply_op(el, op)
        changed_parts = {a.part for a, _ in resolved}
        buf = io.BytesIO()
        with zipfile.ZipFile(src) as zin, zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zout:
            for item in zin.infolist():
                data = zin.read(item.filename)
                if item.filename in changed_parts:
                    data = etree.tostring(pkg.xml(item.filename), xml_declaration=True, encoding="UTF-8", standalone=True)
                zout.writestr(item, data)
    # 検証してから確定
    tmp = dest.with_name(dest.name + ".tmp")
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp.write_bytes(buf.getvalue())
    try:
        with Package.open(tmp) as chk:
            for part in changed_parts:
                chk.xml(part)
        shutil.move(str(tmp), dest)
    finally:
        if tmp.exists():
            tmp.unlink()
    assert hashlib.sha256(src.read_bytes()).hexdigest() == src_hash, "原本が変更されています(想定外)"
    return {"output": str(dest), "applied": [a.to_dict() for a, _ in resolved], "applied_count": len(resolved),
            "requested_count": len(chosen), "unknown_ids": unknown, "source_sha256": src_hash,
            "parts_changed": sorted(changed_parts)}
