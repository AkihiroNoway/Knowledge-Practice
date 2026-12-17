"""Word(WordprocessingML)の構造モデル。スタイル継承・テーマフォントを解決する。"""
from __future__ import annotations

from dataclasses import dataclass, field

from .ooxml import NS, Package, q

W = NS["w"]


def wq(name: str) -> str:
    return "{%s}%s" % (W, name)


@dataclass
class Style:
    sid: str
    name: str
    stype: str
    based_on: str | None
    ppr: object
    rpr: object
    link: str | None = None


@dataclass
class Para:
    index: int            # 1始まり(文書全体の段落順)
    el: object
    text: str
    style_id: str
    style_name: str
    level: int | None     # 見出しレベル(1始まり)/None
    in_table: bool
    runs: list = field(default_factory=list)  # [(run_el, text, ascii_font, ea_font, src)]


class DocxModel:
    def __init__(self, pkg: Package):
        self.pkg = pkg
        self.doc_part = pkg.main_part()
        self.doc = pkg.xml(self.doc_part)
        self.body = self.doc.find("w:body", NS)
        styles_rel = pkg.rels_of_type(self.doc_part, "styles")
        self.styles_part = styles_rel[0].target if styles_rel else "word/styles.xml"
        self.styles_root = pkg.xml(self.styles_part)
        th = pkg.rels_of_type(self.doc_part, "theme")
        self.theme_part = th[0].target if th else ""
        self.theme_fonts = self._theme_fonts()
        self.styles: dict[str, Style] = {}
        self.default_para_style = None
        self.default_char_style = None
        self.doc_defaults_rpr = None
        self.doc_defaults_ppr = None
        self._load_styles()
        self.paragraphs: list[Para] = self._load_paragraphs()

    def _theme_fonts(self) -> dict:
        out = {}
        root = self.pkg.xml(self.theme_part) if self.theme_part else None
        if root is None:
            return out
        for kind in ("major", "minor"):
            f = root.find(f".//a:fontScheme/a:{kind}Font", NS)
            if f is None:
                continue
            lat, ea = f.find("a:latin", NS), f.find("a:ea", NS)
            out[f"{kind}HAnsi"] = out[f"{kind}Ascii"] = lat.get("typeface", "") if lat is not None else ""
            eav = ea.get("typeface", "") if ea is not None else ""
            if not eav:
                jp = f.find("a:font[@script='Jpan']", NS)
                eav = jp.get("typeface", "") if jp is not None else ""
            out[f"{kind}EastAsia"] = eav
            out[f"{kind}Bidi"] = out[f"{kind}Ascii"]
        return out

    def _load_styles(self):
        r = self.styles_root
        if r is None:
            return
        dd = r.find("w:docDefaults", NS)
        if dd is not None:
            self.doc_defaults_rpr = dd.find("w:rPrDefault/w:rPr", NS)
            self.doc_defaults_ppr = dd.find("w:pPrDefault/w:pPr", NS)
        for s in r.iterfind("w:style", NS):
            sid = s.get(wq("styleId"))
            name_el = s.find("w:name", NS)
            based = s.find("w:basedOn", NS)
            link = s.find("w:link", NS)
            st = Style(sid, name_el.get(wq("val")) if name_el is not None else sid, s.get(wq("type")),
                       based.get(wq("val")) if based is not None else None,
                       s.find("w:pPr", NS), s.find("w:rPr", NS), link.get(wq("val")) if link is not None else None)
            self.styles[sid] = st
            if s.get(wq("default")) in ("1", "true"):
                if st.stype == "paragraph":
                    self.default_para_style = sid
                elif st.stype == "character":
                    self.default_char_style = sid

    def style_chain(self, sid: str | None) -> list[Style]:
        out, seen = [], set()
        while sid and sid in self.styles and sid not in seen:
            seen.add(sid)
            st = self.styles[sid]
            out.append(st)
            sid = st.based_on
        return out

    def style_outline_level(self, sid: str | None) -> int | None:
        for st in self.style_chain(sid):
            if st.ppr is not None:
                ol = st.ppr.find("w:outlineLvl", NS)
                if ol is not None:
                    v = int(ol.get(wq("val")))
                    return v + 1 if v < 9 else None
        st = self.styles.get(sid or "")
        if st is not None:
            nm = st.name.lower()
            if nm.startswith("heading ") and nm[8:].isdigit():
                return int(nm[8:])
        return None

    def effective_ppr_flag(self, p_el, sid, tag: str) -> tuple[bool, str]:
        ppr = p_el.find("w:pPr", NS)
        if ppr is not None:
            e = ppr.find(f"w:{tag}", NS)
            if e is not None:
                return e.get(wq("val"), "1") not in ("0", "false"), "段落の直接指定"
        for st in self.style_chain(sid):
            if st.ppr is not None:
                e = st.ppr.find(f"w:{tag}", NS)
                if e is not None:
                    return e.get(wq("val"), "1") not in ("0", "false"), f"スタイル「{st.name}」"
        return False, "未設定"

    def _fonts_from(self, rpr) -> dict:
        out = {}
        if rpr is None:
            return out
        rf = rpr.find("w:rFonts", NS)
        if rf is None:
            return out
        for slot, theme_attr in (("ascii", "asciiTheme"), ("hAnsi", "hAnsiTheme"), ("eastAsia", "eastAsiaTheme")):
            if rf.get(wq(theme_attr)):
                out[slot] = self.theme_fonts.get(rf.get(wq(theme_attr)), "") or rf.get(wq(theme_attr))
            elif rf.get(wq(slot)):
                out[slot] = rf.get(wq(slot))
        return out

    def run_fonts(self, r_el, p_sid) -> tuple[str, str, str]:
        """(ascii, eastAsia, 決定元)"""
        res: dict[str, tuple[str, str]] = {}

        def merge(d, src):
            for k, v in d.items():
                if k not in res and v:
                    res[k] = (v, src)

        rpr = r_el.find("w:rPr", NS)
        merge(self._fonts_from(rpr), "文字の直接書式")
        if rpr is not None:
            rs = rpr.find("w:rStyle", NS)
            if rs is not None:
                for st in self.style_chain(rs.get(wq("val"))):
                    merge(self._fonts_from(st.rpr), f"文字スタイル「{st.name}」")
        for st in self.style_chain(p_sid or self.default_para_style):
            merge(self._fonts_from(st.rpr), f"段落スタイル「{st.name}」")
        merge(self._fonts_from(self.doc_defaults_rpr), "文書の既定(docDefaults)")
        if "ascii" not in res:
            res["ascii"] = (self.theme_fonts.get("minorAscii", ""), "テーマ本文フォント")
        if "eastAsia" not in res:
            res["eastAsia"] = (self.theme_fonts.get("minorEastAsia", ""), "テーマ本文フォント")
        return res["ascii"][0], res["eastAsia"][0], res["ascii"][1] if res["ascii"][1] == res["eastAsia"][1] else f"{res['ascii'][1]} / {res['eastAsia'][1]}"

    def _load_paragraphs(self) -> list[Para]:
        out = []
        if self.body is None:
            return out
        for i, p in enumerate(self.body.iter(wq("p")), 1):
            ppr = p.find("w:pPr", NS)
            ps = ppr.find("w:pStyle", NS) if ppr is not None else None
            sid = ps.get(wq("val")) if ps is not None else (self.default_para_style or "")
            st = self.styles.get(sid)
            level = None
            if ppr is not None and ppr.find("w:outlineLvl", NS) is not None:
                v = int(ppr.find("w:outlineLvl", NS).get(wq("val")))
                level = v + 1 if v < 9 else None
            if level is None:
                level = self.style_outline_level(sid)
            runs = []
            texts = []
            for r in p.iter(wq("r")):
                t = "".join((x.text or "") if x.tag == wq("t") else "\t" for x in r if x.tag in (wq("t"), wq("tab")))
                texts.append(t)
                if t.strip():
                    a, e, src = self.run_fonts(r, sid)
                    runs.append((r, t, a, e, src))
            in_table = any(a.tag == wq("tc") for a in p.iterancestors())
            out.append(Para(i, p, "".join(texts), sid, st.name if st else sid, level, in_table, runs))
        return out
