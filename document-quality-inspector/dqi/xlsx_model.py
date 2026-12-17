"""Excel(SpreadsheetML)の軽量読み取りモデル。値・数式・入力規則・テーブル範囲を取得する。"""
from __future__ import annotations

import re
from dataclasses import dataclass, field

from .ooxml import NS, Package, q

CELL_RE = re.compile(r"^([A-Z]{1,3})([0-9]+)$")


def col_to_num(col: str) -> int:
    n = 0
    for c in col:
        n = n * 26 + (ord(c) - 64)
    return n


def num_to_col(n: int) -> str:
    s = ""
    while n:
        n, r = divmod(n - 1, 26)
        s = chr(65 + r) + s
    return s


def split_ref(ref: str) -> tuple[int, int]:
    m = CELL_RE.match(ref.replace("$", ""))
    if not m:
        raise ValueError(ref)
    return int(m.group(2)), col_to_num(m.group(1))


def parse_range(rng: str) -> tuple[int, int, int, int]:
    rng = rng.replace("$", "")
    if ":" in rng:
        a, b = rng.split(":", 1)
    else:
        a = b = rng
    r1, c1 = split_ref(a)
    r2, c2 = split_ref(b)
    return min(r1, r2), min(c1, c2), max(r1, r2), max(c1, c2)


@dataclass
class Cell:
    ref: str
    row: int
    col: int
    t: str          # s / str / n / b / e / inlineStr / d
    value: object   # str / float / bool / None
    formula: str | None
    el: object
    style: int = 0


@dataclass
class Validation:
    vtype: str
    operator: str
    sqref: list[tuple[int, int, int, int]]
    sqref_text: str
    formula1: str
    formula2: str
    allow_blank: bool
    el: object


@dataclass
class Sheet:
    name: str
    part: str
    state: str
    cells: dict = field(default_factory=dict)  # (row, col) → Cell
    validations: list = field(default_factory=list)
    tables: list = field(default_factory=list)  # (name, (r1,c1,r2,c2), header_rows)
    merged: list = field(default_factory=list)
    root: object = None

    def value(self, r, c):
        cell = self.cells.get((r, c))
        return cell.value if cell else None


class XlsxModel:
    def __init__(self, pkg: Package):
        self.pkg = pkg
        self.wb_part = pkg.main_part()
        self.wb = pkg.xml(self.wb_part)
        self.shared: list[str] = []
        ss = pkg.rels_of_type(self.wb_part, "sharedStrings")
        if ss:
            root = pkg.xml(ss[0].target)
            if root is not None:
                for si in root.iterfind("s:si", NS):
                    self.shared.append("".join(t.text or "" for t in si.iter(q("s:t"))
                                               if t.getparent().tag != q("s:rPh")))
        self.sst_part = ss[0].target if ss else ""
        self.date_styles = self._date_styles()
        self.defined_names = []
        for dn in self.wb.iterfind(".//s:definedNames/s:definedName", NS):
            self.defined_names.append((dn.get("name"), dn.text or "", dn))
        self.external_links = pkg.rels_of_type(self.wb_part, "externalLink")
        self.sheets: list[Sheet] = []
        for sh in self.wb.iterfind(".//s:sheets/s:sheet", NS):
            rel = pkg.rel_target(self.wb_part, sh.get(q("r:id")))
            if not rel or not pkg.has(rel.target):
                continue
            s = Sheet(sh.get("name"), rel.target, sh.get("state", "visible"))
            self._load_sheet(s)
            self.sheets.append(s)

    def _date_styles(self) -> set:
        out = set()
        st = None
        for r in self.pkg.rels(self.wb_part):
            if r.rtype.endswith("/styles"):
                st = self.pkg.xml(r.target)
        if st is None:
            return out
        custom = {}
        for nf in st.iterfind(".//s:numFmts/s:numFmt", NS):
            custom[int(nf.get("numFmtId"))] = nf.get("formatCode", "")
        builtin_dates = set(range(14, 23)) | {45, 46, 47}
        for i, xf in enumerate(st.iterfind(".//s:cellXfs/s:xf", NS)):
            fid = int(xf.get("numFmtId", "0"))
            code = custom.get(fid, "")
            if fid in builtin_dates or (code and re.search(r"[ymdhs年月日]", re.sub(r"\"[^\"]*\"|\[[^\]]*\]", "", code), re.I)):
                out.add(i)
        return out

    def _load_sheet(self, s: Sheet):
        root = self.pkg.xml(s.part)
        s.root = root
        if root is None:
            return
        shared_f = {}
        for c in root.iterfind(".//s:sheetData/s:row/s:c", NS):
            ref = c.get("r")
            if not ref:
                continue
            row, col = split_ref(ref)
            t = c.get("t", "n")
            v = c.find("s:v", NS)
            f = c.find("s:f", NS)
            formula = None
            if f is not None:
                if f.text:
                    formula = f.text
                    if f.get("t") == "shared" and f.get("si") is not None:
                        shared_f[f.get("si")] = f.text
                elif f.get("t") == "shared":
                    formula = shared_f.get(f.get("si"), "")
            raw = v.text if v is not None else None
            if t == "s" and raw is not None:
                try:
                    val = self.shared[int(raw)]
                except (ValueError, IndexError):
                    val = None
            elif t == "inlineStr":
                val = "".join(x.text or "" for x in c.iter(q("s:t")))
            elif t in ("str", "e", "d"):
                val = raw
            elif t == "b":
                val = raw == "1"
            else:
                try:
                    val = float(raw) if raw is not None else None
                except ValueError:
                    val = raw
            s.cells[(row, col)] = Cell(ref, row, col, t, val, formula, c, int(c.get("s", "0")))
        for dv in root.iterfind(".//s:dataValidations/s:dataValidation", NS):
            s.validations.append(self._dv(dv, dv.get("sqref", ""), dv.findtext("s:formula1", default="", namespaces=NS),
                                          dv.findtext("s:formula2", default="", namespaces=NS)))
        for dv in root.iterfind(".//x14:dataValidations/x14:dataValidation", NS):
            sq = dv.findtext("xm:sqref", default="", namespaces=NS)
            f1 = dv.findtext("x14:formula1/xm:f", default="", namespaces=NS)
            f2 = dv.findtext("x14:formula2/xm:f", default="", namespaces=NS)
            s.validations.append(self._dv(dv, sq, f1, f2))
        for mc in root.iterfind(".//s:mergeCells/s:mergeCell", NS):
            s.merged.append(mc.get("ref"))
        for tp in root.iterfind(".//s:tableParts/s:tablePart", NS):
            rel = self.pkg.rel_target(s.part, tp.get(q("r:id")))
            if rel and self.pkg.has(rel.target):
                troot = self.pkg.xml(rel.target)
                s.tables.append((troot.get("displayName") or troot.get("name"), parse_range(troot.get("ref")),
                                 int(troot.get("headerRowCount", "1"))))

    @staticmethod
    def _dv(el, sqref, f1, f2) -> Validation:
        rngs = []
        for part in sqref.split():
            try:
                rngs.append(parse_range(part))
            except ValueError:
                pass
        return Validation(el.get("type", "any"), el.get("operator", "between"), rngs, sqref, f1 or "", f2 or "",
                          el.get("allowBlank") in ("1", "true"), el)

    def sheet(self, name: str) -> Sheet | None:
        return next((s for s in self.sheets if s.name == name), None)

    def data_regions(self, s: Sheet, min_rows: int = 2):
        """表領域を推定する。[(header_row, r1, c1, r2, c2, headers{col:name})]"""
        regions = []
        if s.tables:
            for name, (r1, c1, r2, c2), hr in s.tables:
                hrow = r1 if hr else None
                headers = {c: str(s.value(r1, c) or f"列{c}") for c in range(c1, c2 + 1)} if hr else {}
                regions.append((hrow, r1 + (1 if hr else 0), c1, r2, c2, headers, f"テーブル「{name}」"))
            return regions
        if not s.cells:
            return regions
        rows = sorted({r for r, _ in s.cells})
        cols = sorted({c for _, c in s.cells})
        maxr, minc, maxc = rows[-1], cols[0], cols[-1]
        header = None
        for r in rows:
            vals = [s.cells[(r, c)] for c in range(minc, maxc + 1) if (r, c) in s.cells and s.cells[(r, c)].value not in (None, "")]
            if len(vals) >= 2 and all(isinstance(v.value, str) for v in vals):
                header = r
                break
        if header is None:
            return regions
        hcols = [c for c in range(minc, maxc + 1) if s.value(header, c) not in (None, "")]
        c1, c2 = hcols[0], hcols[-1]
        # 見出し行から下へ、空行が2行続くまでを表とする
        r2 = header
        blank = 0
        for r in range(header + 1, maxr + 1):
            if any(s.value(r, c) not in (None, "") for c in range(c1, c2 + 1)):
                r2 = r
                blank = 0
            else:
                blank += 1
                if blank >= 2:
                    break
        if r2 - header >= min_rows - 1:
            headers = {c: str(s.value(header, c) or f"列{c}") for c in range(c1, c2 + 1)}
            regions.append((header, header + 1, c1, r2, c2, headers, f"表(見出し {header} 行目)"))
        return regions
