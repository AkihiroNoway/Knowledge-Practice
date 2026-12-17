"""PowerPoint(PresentationML)の構造モデル。

スライド→レイアウト→マスター→テーマの継承を解決し、図形の絶対座標
(グループ座標変換を含む)と、文字の実効書式(サイズ・書体)を求める。
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field

from .ooxml import NS, Package, element_path, local_name, q

SHAPE_TAGS = {q("p:sp"), q("p:pic"), q("p:graphicFrame"), q("p:cxnSp"), q("p:grpSp")}
CLR_MAP_DEFAULT = {"bg1": "lt1", "tx1": "dk1", "bg2": "lt2", "tx2": "dk2"}
TITLE_TYPES = {"title", "ctrTitle"}
BODY_TYPES = {"body", "obj", "subTitle", None}


@dataclass
class TextRun:
    text: str
    level: int
    size_pt: float
    size_src: str
    latin: str
    ea: str
    font_src: str
    rpr: object  # a:rPr or None
    para_index: int


@dataclass
class ShapeInfo:
    el: object
    kind: str            # sp / pic / graphicFrame / cxnSp / grpSp
    name: str
    sid: str
    x: int
    y: int
    w: int
    h: int
    has_xfrm: bool
    ph_type: str | None = None
    ph_idx: str | None = None
    is_placeholder: bool = False
    in_group: bool = False
    prst: str | None = None
    is_table: bool = False
    is_chart: bool = False
    is_line: bool = False

    @property
    def text(self) -> str:
        return "".join(t.text for t in self.el.iter(q("a:t")) if t.text) if self.el is not None else ""

    @property
    def bbox(self):
        return (self.x, self.y, self.x + self.w, self.y + self.h)


@dataclass
class PartInfo:
    scope: str           # slide / layout / master
    part: str
    root: object
    slide_no: int | None = None
    layout_part: str | None = None
    master_part: str | None = None
    used: bool = True
    name: str = ""


@dataclass
class Theme:
    part: str = ""
    root: object = None
    fonts: dict = field(default_factory=dict)   # major_latin, major_ea, minor_latin, minor_ea
    colors: dict = field(default_factory=dict)  # dk1, lt1, accent1...
    fill_styles: list = field(default_factory=list)
    effect_styles: list = field(default_factory=list)
    bg_fill_styles: list = field(default_factory=list)


class PptxModel:
    def __init__(self, pkg: Package):
        self.pkg = pkg
        self.pres_part = pkg.main_part()
        self.pres = pkg.xml(self.pres_part)
        sz = self.pres.find(q("p:sldSz"))
        self.slide_w = int(sz.get("cx")) if sz is not None else 12192000
        self.slide_h = int(sz.get("cy")) if sz is not None else 6858000
        self.slides: list[PartInfo] = []
        self.layouts: dict[str, PartInfo] = {}
        self.masters: dict[str, PartInfo] = {}
        self.themes: dict[str, Theme] = {}  # master part → Theme
        self._load()

    # ---- 読み込み -------------------------------------------------
    def _load(self):
        pkg = self.pkg
        # マスター(presentation.xml の sldMasterIdLst 順)
        for mid in self.pres.iterfind(".//p:sldMasterIdLst/p:sldMasterId", NS):
            rel = pkg.rel_target(self.pres_part, mid.get(q("r:id")))
            if rel and pkg.has(rel.target):
                self._add_master(rel.target)
        for i, sid in enumerate(self.pres.iterfind(".//p:sldIdLst/p:sldId", NS), 1):
            rel = pkg.rel_target(self.pres_part, sid.get(q("r:id")))
            if not rel or not pkg.has(rel.target):
                continue
            root = pkg.xml(rel.target)
            lay = pkg.rels_of_type(rel.target, "slideLayout")
            layout_part = lay[0].target if lay else None
            master_part = None
            if layout_part:
                if layout_part not in self.layouts:
                    ms = pkg.rels_of_type(layout_part, "slideMaster")
                    if ms:
                        self._add_master(ms[0].target)
                lp = self.layouts.get(layout_part)
                master_part = lp.master_part if lp else None
            self.slides.append(PartInfo("slide", rel.target, root, slide_no=i,
                                        layout_part=layout_part, master_part=master_part))
        used = {s.layout_part for s in self.slides}
        for lp in self.layouts.values():
            lp.used = lp.part in used
        used_m = {s.master_part for s in self.slides}
        for mp in self.masters.values():
            mp.used = mp.part in used_m

    def _add_master(self, mpart: str):
        if mpart in self.masters:
            return
        pkg = self.pkg
        root = pkg.xml(mpart)
        if root is None:
            return
        self.masters[mpart] = PartInfo("master", mpart, root, master_part=mpart, name=self._csld_name(root))
        th = pkg.rels_of_type(mpart, "theme")
        self.themes[mpart] = self._load_theme(th[0].target) if th else Theme()
        for r in pkg.rels_of_type(mpart, "slideLayout"):
            lroot = pkg.xml(r.target)
            if lroot is not None:
                self.layouts[r.target] = PartInfo("layout", r.target, lroot, layout_part=r.target,
                                                  master_part=mpart, name=self._csld_name(lroot))

    @staticmethod
    def _csld_name(root) -> str:
        c = root.find(q("p:cSld"))
        return c.get("name", "") if c is not None else ""

    def _load_theme(self, part: str) -> Theme:
        root = self.pkg.xml(part)
        t = Theme(part=part, root=root)
        if root is None:
            return t
        fs = root.find(".//a:fontScheme", NS)
        if fs is not None:
            for kind in ("major", "minor"):
                f = fs.find(f"a:{kind}Font", NS)
                if f is None:
                    continue
                lat = f.find("a:latin", NS)
                ea = f.find("a:ea", NS)
                t.fonts[f"{kind}_latin"] = lat.get("typeface", "") if lat is not None else ""
                eav = ea.get("typeface", "") if ea is not None else ""
                if not eav:
                    jp = f.find("a:font[@script='Jpan']", NS)
                    eav = jp.get("typeface", "") if jp is not None else ""
                t.fonts[f"{kind}_ea"] = eav
        cs = root.find(".//a:clrScheme", NS)
        if cs is not None:
            for c in cs:
                v = c.find("a:srgbClr", NS)
                if v is not None:
                    t.colors[local_name(c)] = v.get("val", "").upper()
                else:
                    s = c.find("a:sysClr", NS)
                    if s is not None:
                        t.colors[local_name(c)] = (s.get("lastClr") or "").upper()
        fm = root.find(".//a:fmtScheme", NS)
        if fm is not None:
            fl = fm.find("a:fillStyleLst", NS)
            el = fm.find("a:effectStyleLst", NS)
            bl = fm.find("a:bgFillStyleLst", NS)
            t.fill_styles = list(fl) if fl is not None else []
            t.effect_styles = list(el) if el is not None else []
            t.bg_fill_styles = list(bl) if bl is not None else []
        return t

    # ---- 参照 ---------------------------------------------------
    def all_parts(self):
        yield from self.slides
        yield from self.layouts.values()
        yield from self.masters.values()

    def theme_for(self, pinfo: PartInfo) -> Theme:
        return self.themes.get(pinfo.master_part or "", Theme())

    def clr_map(self, pinfo: PartInfo) -> dict:
        m = self.masters.get(pinfo.master_part or "")
        cm = m.root.find(q("p:clrMap")) if m is not None else None
        if cm is None:
            return dict(CLR_MAP_DEFAULT)
        return dict(cm.attrib)

    def resolve_color(self, clr_el, pinfo: PartInfo) -> tuple[str, str]:
        """色要素(srgbClr/schemeClr/sysClr/prstClr)を RRGGBB に解決。(値, 説明) を返す。"""
        tag = local_name(clr_el)
        mods = [local_name(c) for c in clr_el]
        mod_s = f"(加工: {','.join(mods)})" if mods else ""
        if tag == "srgbClr":
            return clr_el.get("val", "").upper(), f"srgbClr {clr_el.get('val')}{mod_s}"
        if tag == "schemeClr":
            v = clr_el.get("val")
            mapped = self.clr_map(pinfo).get(v, v)
            col = self.theme_for(pinfo).colors.get(mapped, "")
            return col, f"schemeClr {v}→{mapped}={col}{mod_s}"
        if tag == "sysClr":
            return (clr_el.get("lastClr") or "").upper(), f"sysClr {clr_el.get('val')}{mod_s}"
        if tag == "prstClr":
            return {"black": "000000", "white": "FFFFFF"}.get(clr_el.get("val"), "?"), f"prstClr {clr_el.get('val')}"
        return "", tag

    # ---- 図形 ---------------------------------------------------
    def shapes(self, pinfo: PartInfo) -> list[ShapeInfo]:
        tree = pinfo.root.find(".//p:cSld/p:spTree", NS)
        out: list[ShapeInfo] = []
        if tree is None:
            return out
        self._walk(tree, pinfo, (0, 0, 1.0, 1.0), False, out)
        return out

    def _walk(self, parent, pinfo, tf, in_group, out):
        ox, oy, sx, sy = tf
        for el in parent:
            if el.tag not in SHAPE_TAGS:
                continue
            kind = local_name(el)
            nv = el.find("./*/p:cNvPr", NS)
            name = nv.get("name", "") if nv is not None else ""
            sid = nv.get("id", "") if nv is not None else ""
            ph = el.find("./*/p:nvPr/p:ph", NS)
            ph_type = ph.get("type", "obj") if ph is not None else None
            ph_idx = ph.get("idx") if ph is not None else None
            if kind == "grpSp":
                xf = el.find("p:grpSpPr/a:xfrm", NS)
                if xf is not None and xf.find("a:off", NS) is not None:
                    off, ext = xf.find("a:off", NS), xf.find("a:ext", NS)
                    choff, chext = xf.find("a:chOff", NS), xf.find("a:chExt", NS)
                    gx, gy = int(off.get("x")), int(off.get("y"))
                    gw, gh = int(ext.get("cx")), int(ext.get("cy"))
                    cx0 = int(choff.get("x")) if choff is not None else gx
                    cy0 = int(choff.get("y")) if choff is not None else gy
                    cw = int(chext.get("cx")) if chext is not None and int(chext.get("cx")) else gw or 1
                    ch = int(chext.get("cy")) if chext is not None and int(chext.get("cy")) else gh or 1
                    gsx, gsy = (gw / cw if cw else 1.0), (gh / ch if ch else 1.0)
                    # 子座標 c → 親座標: gx + (c - cx0) * gsx → 絶対: ox + sx * (...)
                    ntf = (ox + sx * (gx - cx0 * gsx), oy + sy * (gy - cy0 * gsy), sx * gsx, sy * gsy)
                    absx, absy = ox + sx * gx, oy + sy * gy
                    out.append(ShapeInfo(el, kind, name, sid, int(absx), int(absy), int(gw * sx), int(gh * sy),
                                         True, in_group=in_group))
                    self._walk(el, pinfo, ntf, True, out)
                else:
                    self._walk(el, pinfo, tf, True, out)
                continue
            xf = el.find("./p:spPr/a:xfrm", NS)
            if xf is None:
                xf = el.find("./p:xfrm", NS)  # graphicFrame
            has = xf is not None and xf.find("a:off", NS) is not None
            if has:
                off, ext = xf.find("a:off", NS), xf.find("a:ext", NS)
                x, y = int(off.get("x")), int(off.get("y"))
                w, h = (int(ext.get("cx")), int(ext.get("cy"))) if ext is not None else (0, 0)
            elif ph is not None:
                x, y, w, h = self.inherited_xfrm(pinfo, ph_type, ph_idx)
                has = w > 0 or h > 0
            else:
                x = y = w = h = 0
            geom = el.find("./p:spPr/a:prstGeom", NS)
            prst = geom.get("prst") if geom is not None else None
            gd = el.find(".//a:graphicData", NS)
            uri = gd.get("uri", "") if gd is not None else ""
            si = ShapeInfo(el, kind, name, sid, int(ox + sx * x), int(oy + sy * y), int(w * sx), int(h * sy), has,
                           ph_type=ph_type, ph_idx=ph_idx, is_placeholder=ph is not None, in_group=in_group,
                           prst=prst, is_table=uri.endswith("/table"), is_chart=uri.endswith("/chart"),
                           is_line=(kind == "cxnSp" or prst in ("line", "straightConnector1") or
                                    (kind == "sp" and (w == 0 or h == 0))))
            out.append(si)

    def find_placeholder(self, pinfo_root, ph_type, ph_idx):
        best = None
        for ph in pinfo_root.iterfind(".//p:nvPr/p:ph", NS):
            t = ph.get("type", "obj")
            if ph_idx is not None and ph.get("idx") == ph_idx and ph_idx != "0":
                return ph.getparent().getparent().getparent()
            if t == ph_type or (ph_type in ("obj", "body") and t in ("obj", "body")):
                best = best if best is not None else ph.getparent().getparent().getparent()
        return best

    def inherited_xfrm(self, pinfo: PartInfo, ph_type, ph_idx):
        chain = []
        if pinfo.scope == "slide" and pinfo.layout_part in self.layouts:
            chain.append(self.layouts[pinfo.layout_part].root)
        if pinfo.scope in ("slide", "layout") and pinfo.master_part in self.masters:
            chain.append(self.masters[pinfo.master_part].root)
        for root in chain:
            sp = self.find_placeholder(root, ph_type, ph_idx)
            if sp is not None:
                xf = sp.find("./p:spPr/a:xfrm", NS)
                if xf is not None and xf.find("a:off", NS) is not None:
                    off, ext = xf.find("a:off", NS), xf.find("a:ext", NS)
                    return int(off.get("x")), int(off.get("y")), int(ext.get("cx")), int(ext.get("cy"))
        return 0, 0, 0, 0

    # ---- 文字の実効書式 -------------------------------------------
    def _lvl_rpr(self, lst, lvl):
        if lst is None:
            return None
        lp = lst.find(f"a:lvl{lvl + 1}pPr", NS)
        if lp is None:
            return None
        return lp.find("a:defRPr", NS)

    def text_chain(self, pinfo: PartInfo, shape_el, ph_type, ph_idx, lvl):
        """書式の継承チェーン [(説明, defRPr要素)] を返す(上位ほど優先)。"""
        chain = []
        lst = shape_el.find("./p:txBody/a:lstStyle", NS)
        chain.append(("図形のリストスタイル", self._lvl_rpr(lst, lvl)))
        is_ph = ph_type is not None or ph_idx is not None
        if is_ph:
            roots = []
            if pinfo.scope == "slide" and pinfo.layout_part in self.layouts:
                roots.append(("レイアウトのプレースホルダー", self.layouts[pinfo.layout_part].root))
            if pinfo.master_part in self.masters and pinfo.scope != "master":
                roots.append(("マスターのプレースホルダー", self.masters[pinfo.master_part].root))
            for label, root in roots:
                sp = self.find_placeholder(root, ph_type, ph_idx)
                if sp is not None:
                    chain.append((label, self._lvl_rpr(sp.find("./p:txBody/a:lstStyle", NS), lvl)))
        m = self.masters.get(pinfo.master_part or "")
        if m is not None:
            ts = m.root.find(q("p:txStyles"))
            if ts is not None:
                if ph_type in TITLE_TYPES:
                    key = "p:titleStyle"
                elif is_ph and ph_type not in ("dt", "ftr", "sldNum"):
                    key = "p:bodyStyle"
                else:
                    key = "p:otherStyle"
                if not is_ph:
                    chain.append(("プレゼンテーション既定スタイル",
                                  self._lvl_rpr(self.pres.find(q("p:defaultTextStyle")), lvl)))
                chain.append((f"マスターの{key[2:]}", self._lvl_rpr(ts.find(q(key)), lvl)))
        chain.append(("プレゼンテーション既定スタイル", self._lvl_rpr(self.pres.find(q("p:defaultTextStyle")), lvl)))
        return chain

    def resolve_typeface(self, tf: str, pinfo: PartInfo) -> str:
        if tf and tf.startswith("+"):
            th = self.theme_for(pinfo).fonts
            m = {"+mj-lt": "major_latin", "+mn-lt": "minor_latin", "+mj-ea": "major_ea", "+mn-ea": "minor_ea",
                 "+mj-cs": "major_latin", "+mn-cs": "minor_latin"}
            return th.get(m.get(tf, ""), "") or tf
        return tf

    def runs(self, pinfo: PartInfo, si: ShapeInfo, txbody=None) -> list[TextRun]:
        """図形(または表セル txBody)内の文字ランと実効書式。"""
        body = txbody if txbody is not None else si.el.find("./p:txBody", NS)
        out: list[TextRun] = []
        if body is None:
            return out
        chain_cache = {}
        for pi, p in enumerate(body.iterfind("a:p", NS)):
            ppr = p.find("a:pPr", NS)
            lvl = int(ppr.get("lvl", "0")) if ppr is not None else 0
            if lvl not in chain_cache:
                base = [("表セル/図形のリストスタイル", self._lvl_rpr(body.find("a:lstStyle", NS), lvl))] if txbody is not None \
                    else self.text_chain(pinfo, si.el, si.ph_type, si.ph_idx, lvl)
                if txbody is not None:
                    base += [("プレゼンテーション既定スタイル", self._lvl_rpr(self.pres.find(q("p:defaultTextStyle")), lvl))]
                chain_cache[lvl] = base
            chain = chain_cache[lvl]
            for r in p.iterfind("a:r", NS):
                t = r.find("a:t", NS)
                text = t.text if t is not None and t.text else ""
                rpr = r.find("a:rPr", NS)
                full = [("文字ラン直接指定", rpr)] + chain
                size, size_src = None, "既定値(18pt)"
                latin = ea = None
                font_src = "テーマ副フォント(既定)"
                for label, el in full:
                    if el is None:
                        continue
                    if size is None and el.get("sz"):
                        size, size_src = int(el.get("sz")) / 100.0, label
                    if latin is None:
                        lt = el.find("a:latin", NS)
                        if lt is not None and lt.get("typeface") is not None:
                            latin = lt.get("typeface")
                            font_src = label
                    if ea is None:
                        e = el.find("a:ea", NS)
                        if e is not None and e.get("typeface") is not None:
                            ea = e.get("typeface")
                if size is None:
                    size = 18.0
                if latin is None:
                    latin = "+mj-lt" if si.ph_type in TITLE_TYPES else "+mn-lt"
                if ea is None:
                    ea = "+mj-ea" if si.ph_type in TITLE_TYPES else "+mn-ea"
                out.append(TextRun(text, lvl, size, size_src, self.resolve_typeface(latin, pinfo),
                                   self.resolve_typeface(ea, pinfo), font_src, rpr, pi))
        return out

    def shape_of(self, el):
        """任意の要素から所属図形(p:sp 等)を求める。"""
        cur = el
        while cur is not None:
            if cur.tag in SHAPE_TAGS and cur.tag != q("p:grpSp"):
                return cur
            cur = cur.getparent()
        return None

    @staticmethod
    def shape_label(sp) -> str:
        if sp is None:
            return ""
        nv = sp.find("./*/p:cNvPr", NS)
        return f"{nv.get('name', '')}(id={nv.get('id', '')})" if nv is not None else ""


def is_cjk(ch: str) -> bool:
    o = ord(ch)
    return (0x3000 <= o <= 0x9FFF) or (0xF900 <= o <= 0xFAFF) or (0xFF00 <= o <= 0xFFEF)


def text_width_pt(text: str, size_pt: float) -> float:
    w = 0.0
    for ch in text:
        if is_cjk(ch):
            w += size_pt * (0.5 if 0xFF61 <= ord(ch) <= 0xFF9F else 1.0)
        elif ch == " ":
            w += size_pt * 0.3
        elif ch.isupper() or ch in "mwMW@%":
            w += size_pt * 0.65
        else:
            w += size_pt * 0.52
    return w


def xpath_of(el) -> str:
    return element_path(el)


_WS = re.compile(r"\s+")
