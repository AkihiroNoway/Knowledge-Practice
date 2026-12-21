#!/usr/bin/env python3
"""PPTX 構造検査・自動修正(独立実行可能。依存: Python 3.9+ と lxml のみ)。

使い方:
  python ooxml_audit.py deck.pptx [--json out.json] [--md out.md]
  python ooxml_audit.py deck.pptx --fix fixed.pptx [--json ...]    # 修正版を別名で出力し、再検査結果も返す

判定の考え方:
- PPTX を ZIP として開き、[Content_Types]/rels を辿って slide -> slideLayout -> slideMaster -> theme を解決する。
- XML は lxml で名前空間を解決して解析する(文字列検索に頼らない)。
- 「実効」= 実際にスライドへ描画される要素に効いているもの。次を辿って判定する。
    1. 図形の spPr に直接書かれた塗り・線・効果・3D
    2. <p:style> の fillRef / lnRef / effectRef (idx) -> テーマ fmtScheme の該当エントリ
    3. プレースホルダー -> レイアウトの同種プレースホルダー -> マスターの同種プレースホルダー
    4. grpFill -> 親グループの塗り
    5. 背景: スライド -> レイアウト -> マスター の最初に定義された bg(bgPr または bgRef)
    6. レイアウト/マスター上のプレースホルダー以外の図形(スライドに描画される。showMasterSp="0" は除外)
- 上記で参照されないテーマ定義・未使用レイアウト・継承されないプレースホルダー定義は "info"(実効なし)とし、エラーにしない。
"""
from __future__ import annotations

import argparse
import copy
import io
import json
import posixpath
import sys
import zipfile
from dataclasses import asdict, dataclass, field
from typing import Dict, List, Optional

from lxml import etree

NS = {
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "p": "http://schemas.openxmlformats.org/presentationml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "c": "http://schemas.openxmlformats.org/drawingml/2006/chart",
    "dgm": "http://schemas.openxmlformats.org/drawingml/2006/diagram",
    "dsp": "http://schemas.microsoft.com/office/drawing/2008/diagram",
    "rel": "http://schemas.openxmlformats.org/package/2006/relationships",
    "ct": "http://schemas.openxmlformats.org/package/2006/content-types",
}
RT_BASE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/"


def q(tag: str) -> str:
    pfx, local = tag.split(":")
    return "{%s}%s" % (NS[pfx], local)


ROUND_PRST = {"roundRect", "round1Rect", "round2SameRect", "round2DiagRect", "snipRoundRect",
              "wedgeRoundRectCallout", "flowChartAlternateProcess", "flowChartTerminator"}
DECOR_PRST = {"wedgeRectCallout", "wedgeEllipseCallout", "cloudCallout", "cloud", "ribbon", "ribbon2",
              "ellipseRibbon", "ellipseRibbon2", "wave", "doubleWave", "star4", "star5", "star6", "star7",
              "star8", "star10", "star12", "star16", "star24", "star32", "heart", "sun", "moon",
              "smileyFace", "bevel", "can", "cube", "plaque", "horizontalScroll", "verticalScroll",
              "irregularSeal1", "irregularSeal2", "foldedCorner", "frame", "donut", "noSmoking",
              "lightningBolt", "teardrop"}
EFFECT_TAGS = ["outerShdw", "innerShdw", "prstShdw", "glow", "reflection", "softEdge", "blur"]
FILL_TAGS = ["noFill", "solidFill", "gradFill", "blipFill", "pattFill", "grpFill"]
ALLOWED_FONTS = {"Meiryo UI", "Cascadia Code"}
THEME_FONT_TOKENS = {"+mj-lt", "+mn-lt", "+mj-ea", "+mn-ea", "+mj-cs", "+mn-cs"}

RULE_TEXT = {
    "GEOM-ROUND": "角丸系の図形",
    "GEOM-DECOR": "装飾的な図形(吹き出し・リボン・星等)",
    "GEOM-CUSTOM": "カスタムジオメトリ・フリーフォーム",
    "FILL-GRAD": "グラデーション塗り",
    "EFFECT": "禁止効果(影・光彩・反射・ぼかし・ソフトエッジ)",
    "3D": "立体・3D(scene3d / sp3d / bevel)",
    "CHART-3D": "3Dグラフ",
    "BG": "背景が白以外",
    "FONT": "規約外の書体",
    "FONT-SIZE": "10pt未満の文字",
    "SIZE": "スライドサイズが16:9でない",
    "PAGENUM": "頁番号なし",
    "OFFSLIDE": "スライド外へのはみ出し",
    "OVERLAP": "文字を持つ図形どうしの重なり",
    "ANIM": "アニメーション・画面切替",
    "TABLESTYLE": "表スタイル由来の装飾",
    "EXTLINK": "外部リンク",
    "SMARTART": "SmartArt",
}


@dataclass
class Finding:
    rule: str
    severity: str            # error | warning | info
    part: str
    slide: Optional[int]
    shape: str
    detail: str
    effective: bool = True
    source: str = "local"
    fixable: bool = False
    fixed: bool = False
    fix_note: str = ""
    id: str = ""


# ------------------------------------------------------------------ パッケージ
class Package:
    def __init__(self, path_or_bytes):
        data = path_or_bytes if isinstance(path_or_bytes, (bytes, bytearray)) else open(path_or_bytes, "rb").read()
        self.zf = zipfile.ZipFile(io.BytesIO(data))
        self.names = self.zf.namelist()
        self._xml: Dict[str, etree._Element] = {}
        self.dirty = set()

    def xml(self, name):
        if name not in self._xml:
            self._xml[name] = etree.fromstring(self.zf.read(name))
        return self._xml[name]

    def has(self, name):
        return name in self.names

    def rels(self, part):
        d, b = posixpath.split(part)
        rp = posixpath.join(d, "_rels", b + ".rels")
        out = {}
        if not self.has(rp):
            return out
        for r in self.xml(rp).findall("rel:Relationship", NS):
            tgt = r.get("Target")
            if r.get("TargetMode") == "External":
                out[r.get("Id")] = (r.get("Type"), tgt, True)
            else:
                full = posixpath.normpath(posixpath.join(d, tgt)) if not tgt.startswith("/") else tgt.lstrip("/")
                out[r.get("Id")] = (r.get("Type"), full, False)
        return out

    def rel_by_type(self, part, rtype):
        for rid, (t, tgt, ext) in self.rels(part).items():
            if t == RT_BASE + rtype:
                return tgt
        return None

    def save(self, path):
        out = io.BytesIO()
        with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
            for info in self.zf.infolist():
                if info.filename in self.dirty:
                    data = etree.tostring(self._xml[info.filename], xml_declaration=True, encoding="UTF-8", standalone=True)
                else:
                    data = self.zf.read(info.filename)
                z.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED)
        with open(path, "wb") as f:
            f.write(out.getvalue())


# ------------------------------------------------------------------ ヘルパー
def shape_name(el):
    for path in ("p:nvSpPr/p:cNvPr", "p:nvPicPr/p:cNvPr", "p:nvCxnSpPr/p:cNvPr", "p:nvGrpSpPr/p:cNvPr",
                 "p:nvGraphicFramePr/p:cNvPr"):
        c = el.find(path, NS)
        if c is not None:
            return f'{c.get("name", "")}(id={c.get("id", "")})'
    return etree.QName(el).localname


def sp_pr(el):
    for tag in ("p:spPr", "p:grpSpPr"):
        x = el.find(tag, NS)
        if x is not None:
            return x
    return None


def placeholder_key(el):
    ph = el.find("./*/p:nvPr/p:ph", NS)
    if ph is None:
        return None
    return (ph.get("type", "body"), ph.get("idx"))


def local_fill(spPr):
    if spPr is None:
        return None
    for ch in spPr:
        if etree.QName(ch).localname in FILL_TAGS and etree.QName(ch).namespace == NS["a"]:
            return ch
    return None


def iter_shapes(spTree, depth=0, parent_chain=()):
    """spTree 配下の図形をグループ内部まで再帰列挙。(el, group_chain)"""
    for ch in spTree:
        ln = etree.QName(ch).localname
        if ln in ("sp", "pic", "cxnSp", "graphicFrame"):
            yield ch, parent_chain
        elif ln == "grpSp":
            yield ch, parent_chain
            yield from iter_shapes(ch, depth + 1, parent_chain + (ch,))
        elif ln == "AlternateContent":
            choice = ch.find("{http://schemas.openxmlformats.org/markup-compatibility/2006}Choice")
            if choice is not None:
                yield from iter_shapes(choice, depth, parent_chain)


def xfrm_box(el):
    spPr = sp_pr(el)
    x = None
    if spPr is not None:
        x = spPr.find("a:xfrm", NS)
    if x is None:
        x = el.find("p:xfrm", NS)  # graphicFrame
    if x is None:
        return None
    off, ext = x.find("a:off", NS), x.find("a:ext", NS)
    if off is None or ext is None:
        return None
    return [int(off.get("x")), int(off.get("y")), int(ext.get("cx")), int(ext.get("cy"))]


def abs_box(el, chain):
    """グループの座標変換(chOff/chExt -> off/ext)を内側から外側へ適用した絶対座標。"""
    b = xfrm_box(el)
    if b is None:
        return None
    x, y, w, h = b
    for g in reversed(chain):
        gx = g.find("p:grpSpPr/a:xfrm", NS)
        if gx is None:
            continue
        off, ext = gx.find("a:off", NS), gx.find("a:ext", NS)
        choff, chext = gx.find("a:chOff", NS), gx.find("a:chExt", NS)
        if None in (off, ext, choff, chext):
            continue
        sx = int(ext.get("cx")) / max(int(chext.get("cx")), 1)
        sy = int(ext.get("cy")) / max(int(chext.get("cy")), 1)
        x = int(off.get("x")) + (x - int(choff.get("x"))) * sx
        y = int(off.get("y")) + (y - int(choff.get("y"))) * sy
        w, h = w * sx, h * sy
    return [int(x), int(y), int(w), int(h)]


def shape_text(el):
    return "".join(t.text or "" for t in el.iter(q("a:t")))


def first_color(grad):
    """gradFill の最初の停止色を単色化用に返す(色要素の複製)。"""
    gs = grad.find("a:gsLst/a:gs", NS)
    if gs is not None and len(gs):
        return copy.deepcopy(gs[0])
    el = etree.Element(q("a:srgbClr")); el.set("val", "FFFFFF")
    return el


def make_solid(color_el):
    sf = etree.Element(q("a:solidFill"))
    c = copy.deepcopy(color_el)
    # phClr はテーマ文脈でしか意味がないので黒系に置換
    if etree.QName(c).localname == "schemeClr" and c.get("val") == "phClr":
        c = etree.Element(q("a:schemeClr")); c.set("val", "tx1")
    sf.append(c)
    return sf


def round_text_inset(prst, pg, w, h):
    """角丸図形の文字領域が rect より内側に入る量(EMU、近似)。rect へ置換したとき内側余白に加算して文字領域を保つ。"""
    ss = min(w, h)
    if prst == "flowChartTerminator":
        return int(w * 1018 / 21600), int(h * 3163 / 21600)
    if prst == "flowChartAlternateProcess":
        r = ss / 6
    else:
        vals = {}
        av = pg.find("a:avLst", NS) if pg is not None else None
        if av is not None:
            for gd in av.findall("a:gd", NS):
                f = gd.get("fmla", "")
                if f.startswith("val "):
                    try:
                        vals[gd.get("name")] = int(f[4:])
                    except ValueError:
                        pass
        key = "adj3" if prst == "wedgeRoundRectCallout" else ("adj" if prst == "roundRect" else "adj1")
        a = vals.get(key, 16667)
        if prst == "round2SameRect":
            a = max(a, vals.get("adj2", 0))
        if prst == "snipRoundRect":
            a = max(a, vals.get("adj2", 16667))
        r = ss * a / 100000
    d = int(r * 0.29289)
    return d, d


SPPR_ORDER = ["xfrm", "custGeom", "prstGeom", "noFill", "solidFill", "gradFill", "blipFill", "pattFill",
              "grpFill", "ln", "effectLst", "effectDag", "scene3d", "sp3d", "extLst"]


def insert_ordered(spPr, new_el):
    name = etree.QName(new_el).localname
    idx = SPPR_ORDER.index(name)
    for i, ch in enumerate(spPr):
        ln = etree.QName(ch).localname
        if ln in SPPR_ORDER and SPPR_ORDER.index(ln) > idx:
            spPr.insert(i, new_el)
            return
    spPr.append(new_el)


# ------------------------------------------------------------------ 監査本体
class Auditor:
    def __init__(self, pkg: Package):
        self.p = pkg
        self.findings: List[Finding] = []
        self.used_theme_refs = set()      # (theme_part, list_name, index)
        self.used_layout_ph = set()       # (part, ph_key) 継承されたプレースホルダー
        self.stats = {}
        self._seen = set()

    def add(self, **kw):
        f = Finding(**kw)
        f.id = f"F{len(self.findings) + 1:03d}"
        self.findings.append(f)
        return f

    # -- 構成の解決
    def structure(self):
        pres = "ppt/presentation.xml"
        root = self.p.xml(pres)
        rels = self.p.rels(pres)
        slides = []
        for sid in root.findall("p:sldIdLst/p:sldId", NS):
            rid = sid.get(q("r:id"))
            slides.append(rels[rid][1])
        self.slides = slides
        self.chain = {}
        for s in slides:
            lay = self.p.rel_by_type(s, "slideLayout")
            mas = self.p.rel_by_type(lay, "slideMaster") if lay else None
            th = self.p.rel_by_type(mas, "theme") if mas else None
            self.chain[s] = (lay, mas, th)
        sz = root.find("p:sldSz", NS)
        self.slide_w, self.slide_h = int(sz.get("cx")), int(sz.get("cy"))
        self.used_layouts = {c[0] for c in self.chain.values()}
        self.used_masters = {c[1] for c in self.chain.values()}
        self.all_layouts = sorted(n for n in self.p.names if n.startswith("ppt/slideLayouts/") and n.endswith(".xml"))
        self.all_masters = sorted(n for n in self.p.names if n.startswith("ppt/slideMasters/") and n.endswith(".xml"))

    # -- テーマ参照
    def theme_entry(self, theme, list_name, idx):
        root = self.p.xml(theme)
        lst = root.find(f".//a:fmtScheme/a:{list_name}", NS)
        if lst is None:
            return None
        items = list(lst)
        return items[idx] if 0 <= idx < len(items) else None

    def style_ref(self, el, ref):
        st = el.find("p:style", NS)
        if st is None:
            return None, None
        r = st.find(f"a:{ref}", NS)
        if r is None:
            return None, None
        try:
            return int(r.get("idx", "0")), r
        except ValueError:
            return None, None

    def find_inherited_ph(self, part, key):
        """プレースホルダーの継承元(レイアウト -> マスター)の図形を返す: [(part, el), ...]"""
        out = []
        if key is None:
            return out
        if part in self.chain:
            lay, mas, _ = self.chain[part]
            seq = [lay, mas]
        elif part in self.all_layouts:
            seq = [self.p.rel_by_type(part, "slideMaster")]
        else:
            seq = []
        typ, idx = key
        for src in seq:
            if not src:
                continue
            tree = self.p.xml(src).find("p:cSld/p:spTree", NS)
            match = None
            for el, _ in iter_shapes(tree):
                k = placeholder_key(el)
                if k is None:
                    continue
                if (idx is not None and k[1] == idx) or k[0] == typ or (typ in ("body", "obj") and k[0] in ("body", "obj")):
                    match = el
                    if k[1] == idx:
                        break
            if match is not None:
                out.append((src, match))
        return out

    # -- 塗り/効果の実効解決
    def resolve_fill(self, part, el, chain, theme):
        """(fill_el, source, ctx) を返す。"""
        spPr = sp_pr(el)
        lf = local_fill(spPr)
        if lf is not None:
            if etree.QName(lf).localname == "grpFill" and chain:
                g = chain[-1]
                gf, src, _ = self.resolve_fill(part, g, chain[:-1], theme)
                return gf, f"親グループ {shape_name(g)} の塗り({src})", None
            return lf, "local", None
        idx, ref = self.style_ref(el, "fillRef")
        if idx:
            if idx >= 1001:
                ent = self.theme_entry(theme, "bgFillStyleLst", idx - 1001)
                self.used_theme_refs.add((theme, "bgFillStyleLst", idx - 1001))
                return ent, f"テーマ bgFillStyleLst[{idx - 1001}] (fillRef idx={idx})", ref
            ent = self.theme_entry(theme, "fillStyleLst", idx - 1)
            self.used_theme_refs.add((theme, "fillStyleLst", idx - 1))
            return ent, f"テーマ fillStyleLst[{idx - 1}] (fillRef idx={idx})", ref
        for src, ph in self.find_inherited_ph(part, placeholder_key(el)):
            lf = local_fill(sp_pr(ph))
            if lf is not None:
                self.used_layout_ph.add((src, shape_name(ph)))
                return lf, f"継承: {src} の {shape_name(ph)}", None
        return None, None, None

    def resolve_line_fill(self, part, el, theme):
        spPr = sp_pr(el)
        ln = spPr.find("a:ln", NS) if spPr is not None else None
        if ln is not None:
            lf = local_fill(ln)
            if lf is not None:
                return lf, "local", None
        idx, ref = self.style_ref(el, "lnRef")
        if idx:
            ent = self.theme_entry(theme, "lnStyleLst", idx - 1)
            self.used_theme_refs.add((theme, "lnStyleLst", idx - 1))
            if ent is not None:
                return local_fill(ent), f"テーマ lnStyleLst[{idx - 1}] (lnRef idx={idx})", ref
        return None, None, None

    def resolve_effects(self, part, el, theme):
        """(container, source, kind) container は effectLst/effectDag を含む要素 (spPr / effectStyle)"""
        spPr = sp_pr(el)
        if spPr is not None and (spPr.find("a:effectLst", NS) is not None or spPr.find("a:effectDag", NS) is not None):
            return spPr, "local"
        idx, ref = self.style_ref(el, "effectRef")
        if idx:
            ent = self.theme_entry(theme, "effectStyleLst", idx - 1)
            self.used_theme_refs.add((theme, "effectStyleLst", idx - 1))
            return ent, f"テーマ effectStyleLst[{idx - 1}] (effectRef idx={idx})"
        for src, ph in self.find_inherited_ph(part, placeholder_key(el)):
            ps = sp_pr(ph)
            if ps is not None and (ps.find("a:effectLst", NS) is not None or ps.find("a:effectDag", NS) is not None):
                self.used_layout_ph.add((src, shape_name(ph)))
                return ps, f"継承: {src} の {shape_name(ph)}"
        return None, None

    def resolve_geom(self, part, el):
        """(prstGeom要素またはNone, 由来, 継承元図形)。プレースホルダーは継承元まで辿る。"""
        spPr = sp_pr(el)
        if spPr is not None:
            for tag in ("a:prstGeom", "a:custGeom"):
                g = spPr.find(tag, NS)
                if g is not None:
                    return g, "local", None
        for src, ph in self.find_inherited_ph(part, placeholder_key(el)):
            ps = sp_pr(ph)
            if ps is None:
                continue
            for tag in ("a:prstGeom", "a:custGeom"):
                g = ps.find(tag, NS)
                if g is not None:
                    self.used_layout_ph.add((src, shape_name(ph)))
                    return g, f"継承: {src} の {shape_name(ph)}", ph
        return None, None, None

    def resolve_3d(self, part, el, theme):
        res = []
        spPr = sp_pr(el)
        for tag in ("scene3d", "sp3d"):
            x = spPr.find(f"a:{tag}", NS) if spPr is not None else None
            if x is not None:
                res.append((x, "local"))
                continue
            idx, _ = self.style_ref(el, "effectRef")
            if idx:
                ent = self.theme_entry(theme, "effectStyleLst", idx - 1)
                if ent is not None and ent.find(f"a:{tag}", NS) is not None:
                    self.used_theme_refs.add((theme, "effectStyleLst", idx - 1))
                    res.append((ent.find(f"a:{tag}", NS), f"テーマ effectStyleLst[{idx - 1}] (effectRef idx={idx})"))
        body = el.find("p:txBody/a:bodyPr", NS)
        if body is not None:
            for tag in ("scene3d", "sp3d"):
                x = body.find(f"a:{tag}", NS)
                if x is not None:
                    res.append((x, "local(文字の3D)"))
        return res

    # -- 図形の検査
    def check_shape(self, part, slide_no, el, chain, theme, effective=True, ctx=""):
        name = ctx + shape_name(el)
        sev = "error" if effective else "info"
        spPr = sp_pr(el)
        # ジオメトリ(プレースホルダーは継承元のジオメトリまで辿る)
        g, gsrc, _ = self.resolve_geom(part, el) if effective else (
            (spPr.find("a:prstGeom", NS) if spPr is not None else None), "local", None)
        if g is not None and etree.QName(g).localname == "prstGeom":
            prst = g.get("prst")
            if prst in ROUND_PRST:
                self.add(rule="GEOM-ROUND", severity=sev, part=part, slide=slide_no, shape=name,
                         detail=f"prstGeom prst={prst}", effective=effective, fixable=effective, source=gsrc)
            elif prst in DECOR_PRST:
                self.add(rule="GEOM-DECOR", severity="warning" if effective else "info", part=part, slide=slide_no,
                         shape=name, detail=f"prstGeom prst={prst}(意味上必要か確認)", effective=effective, source=gsrc)
        elif g is not None:
            self.add(rule="GEOM-CUSTOM", severity="warning" if effective else "info", part=part, slide=slide_no,
                     shape=name, detail="custGeom(フリーフォーム)。曲線・角丸の有無を目視確認", effective=effective,
                     source=gsrc)
        # 塗り
        lt = etree.QName(el).localname
        if lt != "graphicFrame":
            f, src, ref = self.resolve_fill(part, el, chain, theme)
            if f is not None and etree.QName(f).localname == "gradFill":
                self.add(rule="FILL-GRAD", severity=sev, part=part, slide=slide_no, shape=name,
                         detail="図形の塗りがグラデーション", effective=effective, source=src, fixable=effective)
            lf, src, ref = self.resolve_line_fill(part, el, theme)
            if lf is not None and etree.QName(lf).localname == "gradFill":
                self.add(rule="FILL-GRAD", severity=sev, part=part, slide=slide_no, shape=name,
                         detail="線の塗りがグラデーション", effective=effective, source=src, fixable=effective)
            cont, src = self.resolve_effects(part, el, theme)
            if cont is not None:
                found = []
                for holder in ("a:effectLst", "a:effectDag"):
                    h = cont.find(holder, NS)
                    if h is not None:
                        for t in EFFECT_TAGS:
                            if h.find(f".//a:{t}", NS) is not None:
                                found.append(t)
                if found:
                    self.add(rule="EFFECT", severity=sev, part=part, slide=slide_no, shape=name,
                             detail="効果: " + ", ".join(sorted(set(found))), effective=effective, source=src,
                             fixable=effective)
            for x, src in self.resolve_3d(part, el, theme):
                tags = [etree.QName(x).localname] + [etree.QName(b).localname for b in x if etree.QName(b).localname.startswith("bevel")]
                self.add(rule="3D", severity=sev, part=part, slide=slide_no, shape=name,
                         detail="3D: " + ", ".join(tags), effective=effective, source=src, fixable=effective)
        # 文字(グループ自体は子要素側で検査する)
        text_props = [] if lt == "grpSp" else el.iter(q("a:rPr"), q("a:defRPr"), q("a:endParaRPr"))
        for r in text_props:
            if True:
                g = r.find("a:gradFill", NS)
                if g is not None:
                    self.add(rule="FILL-GRAD", severity=sev, part=part, slide=slide_no, shape=name,
                             detail="文字の塗りがグラデーション", effective=effective, fixable=effective)
                e = r.find("a:effectLst", NS)
                if e is not None:
                    found = [t for t in EFFECT_TAGS if e.find(f"a:{t}", NS) is not None]
                    if found:
                        self.add(rule="EFFECT", severity=sev, part=part, slide=slide_no, shape=name,
                                 detail="文字の効果: " + ", ".join(found), effective=effective, fixable=effective)
            if effective and etree.QName(r).localname == "rPr":
                for tag in ("latin", "ea"):
                    fe = r.find(f"a:{tag}", NS)
                    if fe is not None:
                        tf = fe.get("typeface", "")
                        if tf and tf not in ALLOWED_FONTS and tf not in THEME_FONT_TOKENS:
                            self.add(rule="FONT", severity="warning", part=part, slide=slide_no, shape=name,
                                     detail=f"{tag} typeface={tf}")
                sz = r.get("sz")
                if sz and int(sz) < 1000:
                    self.add(rule="FONT-SIZE", severity="warning", part=part, slide=slide_no, shape=name,
                             detail=f"文字サイズ {int(sz) / 100}pt")
        # 表
        if lt == "graphicFrame":
            self.check_graphic_frame(part, slide_no, el, effective, name)
        if lt == "pic":
            pass  # spPr は上で検査済み(図の効果・角丸トリミング)

    def check_graphic_frame(self, part, slide_no, el, effective, name):
        sev = "error" if effective else "info"
        tbl = el.find(".//a:tbl", NS) if etree.QName(el).localname == "graphicFrame" else None
        if tbl is not None:
            for tc in tbl.iter(q("a:tcPr")):
                if tc.find("a:gradFill", NS) is not None:
                    self.add(rule="FILL-GRAD", severity=sev, part=part, slide=slide_no, shape=name,
                             detail="表のセルがグラデーション", effective=effective, fixable=effective)
                for c3 in tc.findall("a:cell3D", NS):
                    self.add(rule="3D", severity=sev, part=part, slide=slide_no, shape=name,
                             detail="表のセルに cell3D", effective=effective, fixable=effective)
            tblPr = tbl.find("a:tblPr", NS)
            if tblPr is not None:
                e = tblPr.find("a:effectLst", NS)
                if e is not None and any(e.find(f"a:{t}", NS) is not None for t in EFFECT_TAGS):
                    self.add(rule="EFFECT", severity=sev, part=part, slide=slide_no, shape=name,
                             detail="表全体の効果", effective=effective, fixable=effective)
                if tblPr.find("a:gradFill", NS) is not None:
                    self.add(rule="FILL-GRAD", severity=sev, part=part, slide=slide_no, shape=name,
                             detail="表全体の塗りがグラデーション", effective=effective, fixable=effective)
                sid = tblPr.find("a:tableStyleId", NS)
                if sid is not None and self.p.has("ppt/tableStyles.xml"):
                    ts = self.p.xml("ppt/tableStyles.xml")
                    for st in ts.findall("a:tblStyle", NS):
                        if st.get("styleId") == sid.text:
                            bad = [t for t in ["gradFill"] + EFFECT_TAGS + ["cell3D"] if st.find(f".//a:{t}", NS) is not None]
                            if bad:
                                self.add(rule="TABLESTYLE", severity="warning", part=part, slide=slide_no, shape=name,
                                         detail=f"表スタイル {st.get('styleName')} に {', '.join(bad)}(手動で確認)",
                                         effective=effective, source="ppt/tableStyles.xml")
        gd = el.find("a:graphic/a:graphicData", NS)
        if gd is not None:
            chart = gd.find("c:chart", NS)
            if chart is not None:
                cp = self.p.rels(part).get(chart.get(q("r:id")))
                if cp:
                    self.check_chart(cp[1], part, slide_no, effective, name)
            if gd.find("dgm:relIds", NS) is not None:
                self.check_smartart(part, slide_no, gd.find("dgm:relIds", NS), effective, name)

    def check_chart(self, cpart, part, slide_no, effective, name):
        sev = "error" if effective else "info"
        root = self.p.xml(cpart)
        for t in ("bar3DChart", "line3DChart", "pie3DChart", "area3DChart", "surface3DChart"):
            if root.find(f".//c:{t}", NS) is not None:
                self.add(rule="CHART-3D", severity=sev, part=cpart, slide=slide_no, shape=name,
                         detail=f"3Dグラフ {t}(2Dグラフへ手動で変更)", effective=effective)
        for sp in root.iter(q("c:spPr")):
            if sp.find("a:gradFill", NS) is not None or (sp.find("a:ln", NS) is not None and sp.find("a:ln/a:gradFill", NS) is not None):
                self.add(rule="FILL-GRAD", severity=sev, part=cpart, slide=slide_no, shape=name,
                         detail=f"グラフ要素 {etree.QName(sp.getparent()).localname} のグラデーション", effective=effective,
                         fixable=effective)
            e = sp.find("a:effectLst", NS)
            if e is not None and any(e.find(f"a:{t}", NS) is not None for t in EFFECT_TAGS):
                self.add(rule="EFFECT", severity=sev, part=cpart, slide=slide_no, shape=name,
                         detail=f"グラフ要素 {etree.QName(sp.getparent()).localname} の効果", effective=effective,
                         fixable=effective)
            for t3 in ("scene3d", "sp3d"):
                if sp.find(f"a:{t3}", NS) is not None:
                    self.add(rule="3D", severity=sev, part=cpart, slide=slide_no, shape=name,
                             detail=f"グラフ要素の {t3}", effective=effective, fixable=effective)

    def check_smartart(self, part, slide_no, relids, effective, name):
        self.add(rule="SMARTART", severity="warning", part=part, slide=slide_no, shape=name,
                 detail="SmartArt。ネイティブ図形への置換を推奨。描画パーツのみ検査", effective=effective)
        rels = self.p.rels(part)
        # SmartArt の描画キャッシュ(dsp)は diagramDrawing 関係で参照される
        for rid, (t, tgt, ext) in rels.items():
            if t.endswith("/diagramDrawing") and self.p.has(tgt):
                tree = self.p.xml(tgt).find(".//dsp:spTree", NS)
                if tree is None:
                    continue
                for sp in tree.iter("{%s}sp" % NS["dsp"]):
                    spPr = sp.find("dsp:spPr", NS)
                    if spPr is None:
                        continue
                    pg = spPr.find("a:prstGeom", NS)
                    if pg is not None and pg.get("prst") in ROUND_PRST:
                        self.add(rule="GEOM-ROUND", severity="error" if effective else "info", part=tgt, slide=slide_no,
                                 shape=name + "/SmartArt", detail=f"prstGeom prst={pg.get('prst')}", effective=effective)
                    if spPr.find("a:gradFill", NS) is not None:
                        self.add(rule="FILL-GRAD", severity="error" if effective else "info", part=tgt, slide=slide_no,
                                 shape=name + "/SmartArt", detail="SmartArt内のグラデーション", effective=effective)

    # -- 背景
    def effective_bg(self, slide):
        lay, mas, th = self.chain[slide]
        for part in (slide, lay, mas):
            if not part:
                continue
            bg = self.p.xml(part).find("p:cSld/p:bg", NS)
            if bg is not None:
                return part, bg, th
        return None, None, th

    def bg_problems(self, slide, record=True):
        """実効の背景の問題を [(rule, severity, detail, src, fixable)] で返す。検査と修正で共用する。"""
        part, bg, th = self.effective_bg(slide)
        out = []
        if bg is None:
            return part, out
        src = "local" if part == slide else f"継承: {part}"
        bgPr = bg.find("p:bgPr", NS)
        fill = None
        ref_color = None
        if bgPr is not None:
            fill = local_fill(bgPr)
            e = bgPr.find("a:effectLst", NS)
            if e is not None and any(e.find(f"a:{t}", NS) is not None for t in EFFECT_TAGS):
                out.append(("EFFECT", "error", "背景の効果", src, True))
        bgRef = bg.find("p:bgRef", NS)
        if bgRef is not None:
            idx = int(bgRef.get("idx", "0"))
            ref_color = bgRef[0] if len(bgRef) else None
            if idx >= 1001:
                fill = self.theme_entry(th, "bgFillStyleLst", idx - 1001)
                if record:
                    self.used_theme_refs.add((th, "bgFillStyleLst", idx - 1001))
                src += f" -> テーマ bgFillStyleLst[{idx - 1001}]"
            elif idx > 0:
                fill = self.theme_entry(th, "fillStyleLst", idx - 1)
                if record:
                    self.used_theme_refs.add((th, "fillStyleLst", idx - 1))
                src += f" -> テーマ fillStyleLst[{idx - 1}]"
        if fill is None:
            return part, out
        kind = etree.QName(fill).localname
        if kind == "gradFill":
            out.append(("FILL-GRAD", "error", "背景がグラデーション", src, True))
        elif kind in ("blipFill", "pattFill"):
            out.append(("BG", "warning", f"背景が{kind}(画像/模様)", src, True))
        elif kind == "solidFill" and len(fill):
            col = fill[0]
            # テーマ側の phClr は bgRef に書かれた色で置き換えて判定する
            if etree.QName(col).localname == "schemeClr" and col.get("val") == "phClr" and ref_color is not None:
                col = ref_color
            ln = etree.QName(col).localname
            if ln == "srgbClr" and col.get("val", "").upper() != "FFFFFF":
                out.append(("BG", "warning", f"背景色 #{col.get('val').upper()}", src, True))
            elif ln == "srgbClr" and len(col):
                out.append(("BG", "warning", "背景色に明度・透明度の変換がある(白か確認)", src, True))
            elif ln == "schemeClr" and col.get("val") not in ("bg1", "lt1", "phClr"):
                out.append(("BG", "warning", f"背景がテーマ色 {col.get('val')}(白か確認)", src, True))
            elif ln in ("prstClr", "sysClr") and (col.get("val") or "").lower() not in ("white", "window"):
                out.append(("BG", "warning", f"背景色 {ln}={col.get('val')}", src, True))
        return part, out

    def check_background(self, slide, no):
        part, probs = self.bg_problems(slide)
        for rule, sev, detail, src, fixable in probs:
            self.add(rule=rule, severity=sev, part=part, slide=no, shape="背景", detail=detail, source=src, fixable=fixable)

    # -- 全体
    def run(self):
        self.structure()
        ratio = self.slide_w / self.slide_h
        if abs(ratio - 16 / 9) > 0.01:
            self.add(rule="SIZE", severity="error", part="ppt/presentation.xml", slide=None, shape="-",
                     detail=f"スライドサイズ {self.slide_w}x{self.slide_h} EMU(比 {ratio:.3f})")
        for name in self.p.names:
            if name.endswith(".rels"):
                for r in self.p.xml(name).findall("rel:Relationship", NS):
                    if r.get("TargetMode") == "External" and not r.get("Type").endswith("/hyperlink"):
                        self.add(rule="EXTLINK", severity="warning", part=name, slide=None, shape="-",
                                 detail=f"外部リンク {r.get('Target')}")
        for th in sorted({c[2] for c in self.chain.values() if c[2]}):
            for fk in ("majorFont", "minorFont"):
                f = self.p.xml(th).find(f".//a:fontScheme/a:{fk}", NS)
                if f is None:
                    continue
                for tag in ("latin", "ea"):
                    e = f.find(f"a:{tag}", NS)
                    tf = e.get("typeface", "") if e is not None else ""
                    if tf not in ALLOWED_FONTS:
                        self.add(rule="FONT", severity="warning", part=th, slide=None, shape=f"テーマ {fk}/{tag}",
                                 detail=f"テーマ書体 '{tf or '(未指定)'}'(書体を明示していない文字に効く)", source="theme")
        for no, s in enumerate(self.slides, 1):
            lay, mas, th = self.chain[s]
            root = self.p.xml(s)
            tree = root.find("p:cSld/p:spTree", NS)
            boxes = []
            has_num = False
            for el, chain in iter_shapes(tree):
                self.check_shape(s, no, el, chain, th)
                if etree.QName(el).localname in ("sp", "graphicFrame", "pic", "cxnSp"):
                    b = abs_box(el, chain)
                    txt = shape_text(el).strip()
                    if el.find(".//a:fld[@type='slidenum']", NS) is not None:
                        has_num = True
                    if b and txt:
                        boxes.append((el, b, txt))
                        if b[0] > self.slide_w * 0.75 and b[1] > self.slide_h * 0.85 and txt.isdigit():
                            has_num = True
                    if b and (b[0] < 0 or b[1] < 0 or b[0] + b[2] > self.slide_w or b[1] + b[3] > self.slide_h):
                        self.add(rule="OFFSLIDE", severity="warning", part=s, slide=no, shape=shape_name(el),
                                 detail=f"位置 {b} がスライド外にかかる")
            for i in range(len(boxes)):
                for j in range(i + 1, len(boxes)):
                    a, b = boxes[i][1], boxes[j][1]
                    ix = min(a[0] + a[2], b[0] + b[2]) - max(a[0], b[0])
                    iy = min(a[1] + a[3], b[1] + b[3]) - max(a[1], b[1])
                    if ix > 12700 * 2 and iy > 12700 * 2:
                        area = ix * iy
                        small = min(a[2] * a[3], b[2] * b[3]) or 1
                        if area / small > 0.05:
                            self.add(rule="OVERLAP", severity="warning", part=s, slide=no,
                                     shape=f"{shape_name(boxes[i][0])} / {shape_name(boxes[j][0])}",
                                     detail=f"文字を持つ図形が重なる(小さい方の{area / small:.0%})")
            if no > 1 and not has_num:
                self.add(rule="PAGENUM", severity="warning", part=s, slide=no, shape="-",
                         detail="右下に頁番号(slidenumフィールドまたは数字)がない")
            if root.find("p:transition", NS) is not None or root.find("p:timing", NS) is not None:
                self.add(rule="ANIM", severity="warning", part=s, slide=no, shape="-",
                         detail="画面切替またはアニメーションがある(原則なし)")
            self.check_background(s, no)
            # レイアウト・マスター上の描画される図形
            show_master = root.find("p:cSld", NS) is not None and root.get("showMasterSp", "1") != "0"
            if show_master:
                for src in (lay, mas):
                    if not src:
                        continue
                    if src == mas and self.p.xml(lay).get("showMasterSp", "1") == "0":
                        continue
                    stree = self.p.xml(src).find("p:cSld/p:spTree", NS)
                    for el, chain in iter_shapes(stree):
                        if placeholder_key(el) is None:
                            key = ("rendered", src, shape_name(el))
                            if key in self._seen:
                                continue
                            self._seen.add(key)
                            self.check_shape(src, no, el, chain, th, effective=True, ctx=f"[{posixpath.basename(src)}上で描画] ")
        # 未使用・非実効の定義(info)
        self.check_unused()
        self.stats = dict(slides=len(self.slides), layouts=len(self.all_layouts), used_layouts=len(self.used_layouts),
                          masters=len(self.all_masters))
        return self.findings

    def check_unused(self):
        # 未使用レイアウト
        for lay in self.all_layouts:
            if lay in self.used_layouts:
                # 使用中レイアウトのプレースホルダー定義(継承されていなければ非実効)
                tree = self.p.xml(lay).find("p:cSld/p:spTree", NS)
                for el, chain in iter_shapes(tree):
                    if placeholder_key(el) is not None and (lay, shape_name(el)) not in self.used_layout_ph:
                        self._info_scan(lay, el, chain, "使用中レイアウトの未継承プレースホルダー")
                continue
            tree = self.p.xml(lay).find("p:cSld/p:spTree", NS)
            for el, chain in iter_shapes(tree):
                self._info_scan(lay, el, chain, "未使用レイアウト")
        for mas in self.all_masters:
            tree = self.p.xml(mas).find("p:cSld/p:spTree", NS)
            for el, chain in iter_shapes(tree):
                if placeholder_key(el) is not None and (mas, shape_name(el)) not in self.used_layout_ph:
                    self._info_scan(mas, el, chain, "マスターの未継承プレースホルダー")
        # テーマ定義
        themes = {c[2] for c in self.chain.values() if c[2]}
        for th in themes:
            for lst_name in ("fillStyleLst", "bgFillStyleLst", "lnStyleLst", "effectStyleLst"):
                lst = self.p.xml(th).find(f".//a:fmtScheme/a:{lst_name}", NS)
                if lst is None:
                    continue
                for i, ent in enumerate(lst):
                    bad = []
                    if ent.find(".//a:gradFill", NS) is not None or etree.QName(ent).localname == "gradFill":
                        bad.append("gradFill")
                    bad += [t for t in EFFECT_TAGS + ["scene3d", "sp3d"] if ent.find(f".//a:{t}", NS) is not None]
                    if bad and (th, lst_name, i) not in self.used_theme_refs:
                        self.add(rule="FILL-GRAD" if "gradFill" in bad else "EFFECT", severity="info", part=th, slide=None,
                                 shape=f"{lst_name}[{i}]", detail="テーマ定義: " + ", ".join(sorted(set(bad))) + "(どの描画要素からも参照されていない)",
                                 effective=False, source="theme")

    def _info_scan(self, part, el, chain, why):
        before = len(self.findings)
        th = None
        mas = self.p.rel_by_type(part, "slideMaster") if part in self.all_layouts else part
        th = self.p.rel_by_type(mas, "theme") if mas else None
        saved = set(self.used_theme_refs)
        self.check_shape(part, None, el, chain, th, effective=False, ctx=f"[{why}] ")
        self.used_theme_refs = saved   # 非実効の走査で参照済み扱いにしない
        for f in self.findings[before:]:
            f.severity = "info"; f.effective = False; f.fixable = False
            f.source = (f.source + " / " if f.source != "local" else "") + why


# ------------------------------------------------------------------ 自動修正
class Fixer:
    """実効の禁止要素だけを修正する。テーマや未使用定義は変更しない(テンプレート保護)。"""

    def __init__(self, pkg: Package):
        self.p = pkg
        self.log = []

    def mark(self, part):
        self.p.dirty.add(part)

    def fix_all(self, auditor: Auditor):
        done = set()
        for s in auditor.slides:
            lay, mas, th = auditor.chain[s]
            parts = [s]
            root = self.p.xml(s)
            if root.get("showMasterSp", "1") != "0":
                parts.append(lay)
                if mas and self.p.xml(lay).get("showMasterSp", "1") != "0":
                    parts.append(mas)
            for part in parts:
                tree = self.p.xml(part).find("p:cSld/p:spTree", NS)
                for el, chain in iter_shapes(tree):
                    if part != s and placeholder_key(el) is not None:
                        continue
                    key = (part, el.getroottree().getpath(el))   # id() は lxml で再利用されるため不可
                    if key in done:
                        continue
                    done.add(key)
                    self.fix_shape(part, el, chain, auditor, th)
            self.fix_background(s, auditor)
        # グラフ
        for name in self.p.names:
            if name.startswith("ppt/charts/chart") and name.endswith(".xml"):
                self.fix_chart(name)
        return self.log

    def fix_shape(self, part, el, chain, auditor, th):
        name = shape_name(el)
        spPr = sp_pr(el)
        changed = []
        if spPr is not None:
            g, gsrc, ph = auditor.resolve_geom(part, el)
            if g is not None and etree.QName(g).localname == "prstGeom" and g.get("prst") in ROUND_PRST:
                old = g.get("prst")
                box = xfrm_box(el) or (xfrm_box(ph) if ph is not None else None)
                dx, dy = round_text_inset(old, g, box[2], box[3]) if box else (0, 0)
                if gsrc == "local":
                    pg = g
                    pg.set("prst", "rect")
                    av = pg.find("a:avLst", NS)
                    if av is not None:
                        for ch in list(av):
                            av.remove(ch)
                else:
                    pg = etree.Element(q("a:prstGeom")); pg.set("prst", "rect")
                    etree.SubElement(pg, q("a:avLst"))
                    insert_ordered(spPr, pg)
                note = f"{old}→rect(位置・寸法・文字は保持"
                body = el.find("p:txBody/a:bodyPr", NS)
                if body is not None and (dx or dy):
                    for attr, dflt, d in (("lIns", 91440, dx), ("rIns", 91440, dx), ("tIns", 45720, dy), ("bIns", 45720, dy)):
                        body.set(attr, str(int(body.get(attr, dflt)) + d))
                    note += f"。角丸で狭まっていた文字領域を保つため内側余白に左右+{dx / 12700:.1f}pt・上下+{dy / 12700:.1f}ptを加算(近似)"
                note += ")"
                if gsrc != "local":
                    note += f"。継承元({gsrc})は変更せず、スライド側で直角を明示"
                if "Callout" in old:
                    note += "。吹き出しの指示先は失われるため要確認"
                changed.append(note)
            # 塗り
            lf = local_fill(spPr)
            if lf is not None and etree.QName(lf).localname == "gradFill":
                spPr.replace(lf, make_solid(first_color(lf)))
                changed.append("塗りのグラデーション→最初の色で単色化")
            elif lf is None:
                idx, ref = auditor.style_ref(el, "fillRef")
                if idx:
                    ent = auditor.theme_entry(th, "bgFillStyleLst" if idx >= 1001 else "fillStyleLst",
                                              idx - 1001 if idx >= 1001 else idx - 1)
                    if ent is not None and etree.QName(ent).localname == "gradFill":
                        col = ref[0] if len(ref) else etree.Element(q("a:schemeClr"), val="accent1")
                        insert_ordered(spPr, make_solid(col))
                        changed.append(f"継承グラデーション(fillRef idx={idx})→参照色で単色を明示")
                else:
                    for src, ph in auditor.find_inherited_ph(part, placeholder_key(el)):
                        plf = local_fill(sp_pr(ph))
                        if plf is not None:
                            if etree.QName(plf).localname == "gradFill":
                                insert_ordered(spPr, make_solid(first_color(plf)))
                                changed.append(f"継承グラデーション({src})→単色を明示")
                            break
            # 線
            ln = spPr.find("a:ln", NS)
            if ln is not None and ln.find("a:gradFill", NS) is not None:
                g = ln.find("a:gradFill", NS)
                ln.replace(g, make_solid(first_color(g)))
                changed.append("線のグラデーション→単色化")
            elif (ln is None or local_fill(ln) is None):
                idx, ref = auditor.style_ref(el, "lnRef")
                if idx:
                    ent = auditor.theme_entry(th, "lnStyleLst", idx - 1)
                    if ent is not None and ent.find("a:gradFill", NS) is not None:
                        if ln is None:
                            ln = etree.Element(q("a:ln")); insert_ordered(spPr, ln)
                        ln.insert(0, make_solid(ref[0] if len(ref) else etree.Element(q("a:schemeClr"), val="tx1")))
                        changed.append(f"継承した線のグラデーション(lnRef idx={idx})→単色を明示")
            # 効果
            for holder in ("a:effectLst", "a:effectDag"):
                h = spPr.find(holder, NS)
                if h is None:
                    continue
                if holder == "a:effectDag":
                    spPr.replace(h, etree.Element(q("a:effectLst")))
                    changed.append("effectDag→空の effectLst")
                    continue
                rm = [ch for ch in h if etree.QName(ch).localname in EFFECT_TAGS]
                for ch in rm:
                    h.remove(ch)
                if rm:
                    changed.append("効果を解除: " + ", ".join(etree.QName(c).localname for c in rm))
            if spPr.find("a:effectLst", NS) is None and spPr.find("a:effectDag", NS) is None:
                idx, ref = auditor.style_ref(el, "effectRef")
                if idx:
                    ent = auditor.theme_entry(th, "effectStyleLst", idx - 1)
                    if ent is not None and any(ent.find(f".//a:{t}", NS) is not None for t in EFFECT_TAGS + ["scene3d", "sp3d"]):
                        ref.set("idx", "0")
                        insert_ordered(spPr, etree.Element(q("a:effectLst")))
                        changed.append(f"継承効果(effectRef idx={idx})→idx=0 と空の effectLst で解除")
                else:
                    for src, ph in auditor.find_inherited_ph(part, placeholder_key(el)):
                        ps = sp_pr(ph)
                        if ps is not None and ps.find("a:effectLst", NS) is not None:
                            if any(ps.find(f"a:effectLst/a:{t}", NS) is not None for t in EFFECT_TAGS):
                                insert_ordered(spPr, etree.Element(q("a:effectLst")))
                                changed.append(f"継承効果({src})→空の effectLst で上書き")
                            break
            for tag in ("scene3d", "sp3d"):
                x = spPr.find(f"a:{tag}", NS)
                if x is not None:
                    spPr.remove(x)
                    changed.append(f"{tag} を削除")
            idx, ref = auditor.style_ref(el, "effectRef")
            if idx:
                ent = auditor.theme_entry(th, "effectStyleLst", idx - 1)
                if ent is not None and (ent.find("a:scene3d", NS) is not None or ent.find("a:sp3d", NS) is not None):
                    ref.set("idx", "0")
                    if spPr.find("a:effectLst", NS) is None and spPr.find("a:effectDag", NS) is None:
                        insert_ordered(spPr, etree.Element(q("a:effectLst")))
                    changed.append(f"継承3D(effectRef idx={idx})→idx=0 で解除")
        body = el.find("p:txBody/a:bodyPr", NS)
        if body is not None:
            for tag in ("scene3d", "sp3d"):
                x = body.find(f"a:{tag}", NS)
                if x is not None:
                    body.remove(x); changed.append(f"文字の{tag}を削除")
        text_props = [] if etree.QName(el).localname == "grpSp" else list(el.iter(q("a:rPr"), q("a:defRPr"), q("a:endParaRPr")))
        for r in text_props:
            g = r.find("a:gradFill", NS)
            if g is not None:
                r.replace(g, make_solid(first_color(g)))
                changed.append("文字のグラデーション→単色化")
            e = r.find("a:effectLst", NS)
            if e is not None:
                rm = [ch for ch in e if etree.QName(ch).localname in EFFECT_TAGS]
                for ch in rm:
                    e.remove(ch)
                if rm:
                    changed.append("文字の効果を解除: " + ", ".join(etree.QName(c).localname for c in rm))
        # 表
        tbl = el.find(".//a:tbl", NS) if etree.QName(el).localname == "graphicFrame" else None
        if tbl is not None:
            for tc in tbl.iter(q("a:tcPr")):
                g = tc.find("a:gradFill", NS)
                if g is not None:
                    tc.replace(g, make_solid(first_color(g)))
                    changed.append("表セルのグラデーション→単色化")
                for c3 in tc.findall("a:cell3D", NS):
                    tc.remove(c3); changed.append("cell3D を削除")
            tblPr = tbl.find("a:tblPr", NS)
            if tblPr is not None:
                g = tblPr.find("a:gradFill", NS)
                if g is not None:
                    tblPr.replace(g, make_solid(first_color(g))); changed.append("表全体のグラデーション→単色化")
                e = tblPr.find("a:effectLst", NS)
                if e is not None:
                    for ch in [c for c in e if etree.QName(c).localname in EFFECT_TAGS]:
                        e.remove(ch); changed.append("表の効果を解除")
        if changed:
            self.mark(part)
            self.log.append(dict(part=part, shape=name, changes=changed))

    def fix_background(self, slide, auditor):
        part, probs = auditor.bg_problems(slide, record=False)
        if not any(p[4] for p in probs):
            return
        # 背景は当該スライドだけ白の単色で上書きする(レイアウト・マスターは変更しない)
        cSld = self.p.xml(slide).find("p:cSld", NS)
        old = cSld.find("p:bg", NS)
        if old is not None:
            cSld.remove(old)
        new = etree.fromstring(
            f'<p:bg xmlns:p="{NS["p"]}" xmlns:a="{NS["a"]}"><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>'
            f'<a:effectLst/></p:bgPr></p:bg>')
        cSld.insert(0, new)
        self.mark(slide)
        src = "local" if part == slide else f"継承: {part}"
        self.log.append(dict(part=slide, shape="背景", changes=[f"背景({src})→白の単色をスライドに明示"]))

    def fix_chart(self, cpart):
        root = self.p.xml(cpart)
        changed = []
        for sp in root.iter(q("c:spPr")):
            g = sp.find("a:gradFill", NS)
            if g is not None:
                sp.replace(g, make_solid(first_color(g))); changed.append("グラフ要素のグラデーション→単色化")
            lg = sp.find("a:ln/a:gradFill", NS)
            if lg is not None:
                lg.getparent().replace(lg, make_solid(first_color(lg))); changed.append("グラフ線のグラデーション→単色化")
            e = sp.find("a:effectLst", NS)
            if e is not None:
                for ch in [c for c in e if etree.QName(c).localname in EFFECT_TAGS]:
                    e.remove(ch); changed.append("グラフ要素の効果を解除")
            for t3 in ("scene3d", "sp3d"):
                x = sp.find(f"a:{t3}", NS)
                if x is not None:
                    sp.remove(x); changed.append(f"グラフ要素の{t3}を削除")
        if changed:
            self.mark(cpart)
            self.log.append(dict(part=cpart, shape="グラフ", changes=changed))


# ------------------------------------------------------------------ 公開API
def audit(path) -> dict:
    a = Auditor(Package(path))
    findings = a.run()
    return summarize(findings, a.stats)


def summarize(findings, stats):
    fs = [asdict(f) for f in findings]
    cnt = {s: sum(1 for f in findings if f.severity == s) for s in ("error", "warning", "info")}
    by_rule = {}
    for f in findings:
        if f.severity != "info":
            by_rule[f.rule] = by_rule.get(f.rule, 0) + 1
    return dict(stats=stats, counts=cnt, by_rule=by_rule, findings=fs)


def audit_and_fix(src, dst) -> dict:
    pkg = Package(src)
    a = Auditor(pkg)
    before = a.run()
    fx = Fixer(pkg)
    log = fx.fix_all(a)
    pkg.save(dst)
    after = audit(dst)
    b = summarize(before, a.stats)
    return dict(before=b, fixes=log, after=after,
                fixed_count=sum(len(x["changes"]) for x in log))


def to_markdown(res: dict, title="PPTX構造検査") -> str:
    out = [f"# {title}", ""]

    def table(summary, label):
        c = summary["counts"]
        out.append(f"## {label}")
        out.append("")
        out.append(f"- スライド数: {summary['stats'].get('slides')}  エラー: {c['error']}  警告: {c['warning']}  参考(実効なし): {c['info']}")
        out.append("")
        if summary["findings"]:
            out.append("| ID | 重大度 | 規則 | 頁 | 図形 | 内容 | 由来 |")
            out.append("|---|---|---|---:|---|---|---|")
            for f in summary["findings"]:
                out.append(f"| {f['id']} | {f['severity']} | {f['rule']} | {f['slide'] or '-'} | {f['shape']} | {f['detail']} | {f['source']} |")
            out.append("")
    if "before" in res:
        table(res["before"], "修正前")
        out.append(f"## 自動修正 ({res['fixed_count']}件)")
        out.append("")
        for x in res["fixes"]:
            out.append(f"- {x['part']} {x['shape']}: " + " / ".join(x["changes"]))
        out.append("")
        table(res["after"], "修正後(再検査)")
    else:
        table(res, "検査結果")
    return "\n".join(out)


def main(argv=None):
    ap = argparse.ArgumentParser(description="PPTX構造検査(角丸・グラデーション・影等の実効判定)と自動修正")
    ap.add_argument("pptx")
    ap.add_argument("--fix", metavar="OUT.pptx", help="修正版を別名で出力し、再検査する")
    ap.add_argument("--json")
    ap.add_argument("--md")
    a = ap.parse_args(argv)
    res = audit_and_fix(a.pptx, a.fix) if a.fix else audit(a.pptx)
    if a.json:
        with open(a.json, "w", encoding="utf-8") as f:
            json.dump(res, f, ensure_ascii=False, indent=2)
    md = to_markdown(res)
    if a.md:
        with open(a.md, "w", encoding="utf-8") as f:
            f.write(md)
    else:
        print(md)
    final = res["after"] if a.fix else res
    return 1 if final["counts"]["error"] else 0


if __name__ == "__main__":
    sys.exit(main())
