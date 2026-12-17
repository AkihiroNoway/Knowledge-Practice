"""標準ライブラリのみで .xlsx (Office Open XML) を書き出す最小実装。

対応: 複数シート、文字列/数値/真偽値、固定スタイル、列幅、ウィンドウ枠固定、オートフィルタ、セル結合。
外部ライブラリに依存しないため、オフライン環境でも Excel 出力が可能。
"""
from __future__ import annotations

import io
import re
import zipfile
from datetime import datetime
from xml.sax.saxutils import escape

FONT = "Meiryo UI"

# スタイル番号(cellXfs のインデックス)
NORMAL, HEADER, WRAP, NUMBER, TITLE, MARK, SUBTLE, WARN, LABEL, CENTER = range(10)
STYLE_NAMES = {"normal": NORMAL, "header": HEADER, "wrap": WRAP, "number": NUMBER, "title": TITLE,
               "mark": MARK, "subtle": SUBTLE, "warn": WARN, "label": LABEL, "center": CENTER}

_ILLEGAL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")
_BAD_SHEET = re.compile(r"[\[\]:*?/\\]")


def col_letter(n: int) -> str:
    """0始まりの列番号を A, B, ..., AA 形式へ。"""
    s = ""
    n += 1
    while n:
        n, r = divmod(n - 1, 26)
        s = chr(65 + r) + s
    return s


class Sheet:
    def __init__(self, name: str):
        self.name = name
        self.rows: list[list[tuple]] = []
        self.widths: dict[int, float] = {}
        self.freeze: tuple[int, int] | None = None  # (行, 列) この左上セルで固定
        self.autofilter: str | None = None
        self.merges: list[str] = []

    def append(self, values: list, style: str | list[str] = "normal") -> int:
        styles = style if isinstance(style, list) else [style] * len(values)
        self.rows.append([(v, STYLE_NAMES[styles[i] if i < len(styles) else "normal"])
                          for i, v in enumerate(values)])
        return len(self.rows)

    def blank(self) -> None:
        self.rows.append([])

    def set_widths(self, widths: list[float]) -> None:
        for i, w in enumerate(widths):
            self.widths[i] = w

    def _cell(self, r: int, c: int, value, style: int) -> str:
        ref = f"{col_letter(c)}{r}"
        if value is None or value == "":
            return f'<c r="{ref}" s="{style}"/>' if style else ""
        if isinstance(value, bool):
            return f'<c r="{ref}" s="{style}" t="b"><v>{int(value)}</v></c>'
        if isinstance(value, (int, float)):
            return f'<c r="{ref}" s="{style}"><v>{value}</v></c>'
        text = _ILLEGAL.sub("", str(value))[:32767]
        return (f'<c r="{ref}" s="{style}" t="inlineStr"><is><t xml:space="preserve">'
                f"{escape(text)}</t></is></c>")

    def xml(self) -> str:
        out = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
               '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
               'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
               '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>']
        if self.freeze:
            r, c = self.freeze
            ref = f"{col_letter(c)}{r + 1}"
            attrs = []
            if c:
                attrs.append(f'xSplit="{c}"')
            if r:
                attrs.append(f'ySplit="{r}"')
            pane = "bottomRight" if (r and c) else ("bottomLeft" if r else "topRight")
            out.append(f'<sheetViews><sheetView workbookViewId="0"><pane {" ".join(attrs)} topLeftCell="{ref}" '
                       f'activePane="{pane}" state="frozen"/><selection pane="{pane}"/></sheetView></sheetViews>')
        out.append('<sheetFormatPr defaultRowHeight="16.5"/>')
        if self.widths:
            out.append("<cols>")
            for i in sorted(self.widths):
                out.append(f'<col min="{i + 1}" max="{i + 1}" width="{self.widths[i]}" customWidth="1"/>')
            out.append("</cols>")
        out.append("<sheetData>")
        for ri, row in enumerate(self.rows, start=1):
            cells = "".join(self._cell(ri, ci, v, s) for ci, (v, s) in enumerate(row))
            out.append(f'<row r="{ri}">{cells}</row>')
        out.append("</sheetData>")
        if self.autofilter:
            out.append(f'<autoFilter ref="{self.autofilter}"/>')
        if self.merges:
            out.append(f'<mergeCells count="{len(self.merges)}">' +
                       "".join(f'<mergeCell ref="{m}"/>' for m in self.merges) + "</mergeCells>")
        out.append('<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/>')
        out.append('<pageSetup orientation="landscape" paperSize="9" fitToWidth="1" fitToHeight="0"/>')
        out.append("</worksheet>")
        return "".join(out)


STYLES_XML = f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="4">
<font><sz val="10"/><color rgb="FF404040"/><name val="{FONT}"/><family val="3"/><charset val="128"/></font>
<font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="{FONT}"/><family val="3"/><charset val="128"/></font>
<font><b/><sz val="14"/><color rgb="FF17365D"/><name val="{FONT}"/><family val="3"/><charset val="128"/></font>
<font><b/><sz val="10"/><color rgb="FF17365D"/><name val="{FONT}"/><family val="3"/><charset val="128"/></font>
</fonts>
<fills count="5">
<fill><patternFill patternType="none"/></fill>
<fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FF17365D"/><bgColor indexed="64"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFF2F2F2"/><bgColor indexed="64"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFFBE5E5"/><bgColor indexed="64"/></patternFill></fill>
</fills>
<borders count="2">
<border><left/><right/><top/><bottom/><diagonal/></border>
<border><left style="thin"><color rgb="FFD9D9D9"/></left><right style="thin"><color rgb="FFD9D9D9"/></right><top style="thin"><color rgb="FFD9D9D9"/></top><bottom style="thin"><color rgb="FFD9D9D9"/></bottom><diagonal/></border>
</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="10">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
<xf numFmtId="3" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="3" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="0" fontId="0" fillId="3" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
<xf numFmtId="0" fontId="0" fillId="4" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
<xf numFmtId="0" fontId="3" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="top"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>"""


class Workbook:
    def __init__(self, title: str = "", creator: str = "Training Trace Manager"):
        self.sheets: list[Sheet] = []
        self.title = title
        self.creator = creator

    def add_sheet(self, name: str) -> Sheet:
        name = _BAD_SHEET.sub("_", name).strip("'")[:31] or f"Sheet{len(self.sheets) + 1}"
        base, n = name, 2
        while any(s.name == name for s in self.sheets):
            suffix = f"({n})"
            name = base[: 31 - len(suffix)] + suffix
            n += 1
        sh = Sheet(name)
        self.sheets.append(sh)
        return sh

    def to_bytes(self) -> bytes:
        if not self.sheets:
            self.add_sheet("Sheet1")
        buf = io.BytesIO()
        ts = datetime.now().astimezone().strftime("%Y-%m-%dT%H:%M:%SZ")
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("[Content_Types].xml", self._content_types())
            z.writestr("_rels/.rels",
                       '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                       '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                       '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
                       '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'
                       '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>'
                       "</Relationships>")
            z.writestr("docProps/core.xml",
                       '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                       '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" '
                       'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" '
                       'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
                       f"<dc:title>{escape(self.title)}</dc:title><dc:creator>{escape(self.creator)}</dc:creator>"
                       f'<dcterms:created xsi:type="dcterms:W3CDTF">{ts}</dcterms:created>'
                       "</cp:coreProperties>")
            z.writestr("docProps/app.xml",
                       '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                       '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">'
                       "<Application>Training Trace Manager</Application></Properties>")
            z.writestr("xl/workbook.xml", self._workbook_xml())
            z.writestr("xl/_rels/workbook.xml.rels", self._workbook_rels())
            z.writestr("xl/styles.xml", STYLES_XML)
            for i, sh in enumerate(self.sheets, start=1):
                z.writestr(f"xl/worksheets/sheet{i}.xml", sh.xml())
        return buf.getvalue()

    def _content_types(self) -> str:
        sheets = "".join(
            f'<Override PartName="/xl/worksheets/sheet{i}.xml" '
            'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
            for i in range(1, len(self.sheets) + 1))
        return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                '<Default Extension="xml" ContentType="application/xml"/>'
                '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
                '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
                '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
                '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>'
                f"{sheets}</Types>")

    def _workbook_xml(self) -> str:
        sheets = "".join(f'<sheet name="{escape(s.name, {chr(34): "&quot;"})}" sheetId="{i}" r:id="rId{i}"/>'
                         for i, s in enumerate(self.sheets, start=1))
        defined = "".join(
            f'<definedName name="_xlnm._FilterDatabase" localSheetId="{i}" hidden="1">'
            f"'{escape(s.name)}'!{_abs_ref(s.autofilter)}</definedName>"
            for i, s in enumerate(self.sheets) if s.autofilter)
        return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
                'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
                f"<bookViews><workbookView/></bookViews><sheets>{sheets}</sheets>"
                + (f"<definedNames>{defined}</definedNames>" if defined else "") + "</workbook>")

    def _workbook_rels(self) -> str:
        n = len(self.sheets)
        rels = "".join(
            f'<Relationship Id="rId{i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{i}.xml"/>'
            for i in range(1, n + 1))
        rels += (f'<Relationship Id="rId{n + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>')
        return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                f'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{rels}</Relationships>')


def _abs_ref(ref: str) -> str:
    parts = ref.split(":")
    return ":".join(re.sub(r"([A-Z]+)(\d+)", r"$\1$\2", p) for p in parts)
