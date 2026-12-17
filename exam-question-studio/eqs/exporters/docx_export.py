"""Word(.docx)出力。OOXML を標準ライブラリ(zipfile)で直接生成する。

体裁
- 本文: Meiryo UI、コード: Cascadia Code(未搭載環境でも指定は保持)
- 章(見出し1)は段落スタイルの「段落前で改ページ」で必ず新しいページから開始
- 問題どうし・解説どうしは段落後間隔で1行以上空ける
- フッター右下にページ番号
"""
from __future__ import annotations

import io
import zipfile
from datetime import datetime, timezone
from xml.sax.saxutils import escape

from . import clean_xml, correct_label, split_code_blocks
from ..stats import LEVEL_LABELS

W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' \
       'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'

FONT = "Meiryo UI"
CODE_FONT = "Cascadia Code"


def _x(s) -> str:
    return escape(clean_xml(s))


def _run(text: str, bold=False, color=None, size=None) -> str:
    rpr = ""
    if bold or color or size:
        rpr = "<w:rPr>" + ("<w:b/>" if bold else "") + (f'<w:color w:val="{color}"/>' if color else "") + \
              (f'<w:sz w:val="{size}"/><w:szCs w:val="{size}"/>' if size else "") + "</w:rPr>"
    # 改行は w:br で表現
    parts = clean_xml(text).split("\n")
    body = '<w:br/>'.join(f'<w:t xml:space="preserve">{escape(p)}</w:t>' for p in parts)
    return f"<w:r>{rpr}{body}</w:r>"


def _p(content: str, style: str | None = None, keep_next=False) -> str:
    ppr = ""
    if style or keep_next:
        ppr = "<w:pPr>" + (f'<w:pStyle w:val="{style}"/>' if style else "") + ("<w:keepNext/>" if keep_next else "") + "</w:pPr>"
    return f"<w:p>{ppr}{content}</w:p>"


def _rich(text: str, style="BodyText") -> list[str]:
    out = []
    for kind, body in split_code_blocks(text or ""):
        if kind == "code":
            for line in body.split("\n"):
                out.append(_p(_run(line if line else " "), "Code"))
        else:
            for para in body.split("\n\n"):
                out.append(_p(_run(para), style))
    return out


def _table(rows: list[list[str]], widths: list[int], header=True) -> str:
    grid = "".join(f'<w:gridCol w:w="{w}"/>' for w in widths)
    trs = []
    for i, r in enumerate(rows):
        tcs = []
        for j, cell in enumerate(r):
            shade = '<w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/>' if header and i == 0 else ""
            tcs.append(f'<w:tc><w:tcPr><w:tcW w:w="{widths[j]}" w:type="dxa"/>{shade}</w:tcPr>'
                       f'{_p(_run(cell, bold=header and i == 0), "TableText")}</w:tc>')
        trs.append(f"<w:tr>{'<w:trPr><w:tblHeader/></w:trPr>' if header and i == 0 else ''}{''.join(tcs)}</w:tr>")
    border = '<w:{0} w:val="single" w:sz="4" w:space="0" w:color="D9D9D9"/>'
    borders = "".join(border.format(b) for b in ("top", "left", "bottom", "right", "insideH", "insideV"))
    return (f'<w:tbl><w:tblPr><w:tblW w:w="{sum(widths)}" w:type="dxa"/><w:tblBorders>{borders}</w:tblBorders>'
            f'<w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="80" w:type="dxa"/><w:right w:w="80" w:type="dxa"/>'
            f'</w:tblCellMar></w:tblPr><w:tblGrid>{grid}</w:tblGrid>{"".join(trs)}</w:tbl>' + _p("", "Spacer"))


STYLES = f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles {W_NS}>
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="{FONT}" w:hAnsi="{FONT}" w:eastAsia="{FONT}" w:cs="{FONT}"/>
<w:sz w:val="21"/><w:szCs w:val="21"/><w:color w:val="404040"/><w:lang w:val="en-US" w:eastAsia="ja-JP"/></w:rPr></w:rPrDefault>
<w:pPrDefault><w:pPr><w:spacing w:after="60" w:line="300" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:qFormat/>
<w:pPr><w:spacing w:before="2400" w:after="240"/></w:pPr><w:rPr><w:b/><w:color w:val="17365D"/><w:sz w:val="40"/><w:szCs w:val="40"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:basedOn w:val="Normal"/>
<w:pPr><w:spacing w:after="120"/></w:pPr><w:rPr><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>
<w:pPr><w:keepNext/><w:pageBreakBefore/><w:pBdr><w:bottom w:val="single" w:sz="8" w:space="4" w:color="17365D"/></w:pBdr>
<w:spacing w:before="0" w:after="240"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:color w:val="17365D"/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>
<w:pPr><w:keepNext/><w:spacing w:before="360" w:after="120"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:color w:val="17365D"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>
<w:pPr><w:keepNext/><w:spacing w:before="160" w:after="60"/><w:outlineLvl w:val="2"/></w:pPr><w:rPr><w:b/><w:sz w:val="21"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="BodyText"><w:name w:val="Body Text"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="120"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Choice"><w:name w:val="Choice"/><w:basedOn w:val="Normal"/>
<w:pPr><w:spacing w:after="40"/><w:ind w:left="720" w:hanging="480"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="ChoiceLast"><w:name w:val="Choice Last"/><w:basedOn w:val="Choice"/>
<w:pPr><w:spacing w:after="360"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/>
<w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/><w:spacing w:after="0" w:line="260" w:lineRule="auto"/><w:ind w:left="240" w:right="240"/></w:pPr>
<w:rPr><w:rFonts w:ascii="{CODE_FONT}" w:hAnsi="{CODE_FONT}" w:eastAsia="{FONT}" w:cs="{CODE_FONT}"/><w:color w:val="000000"/><w:sz w:val="19"/><w:szCs w:val="19"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="TableText"><w:name w:val="Table Text"/><w:basedOn w:val="Normal"/>
<w:pPr><w:spacing w:before="20" w:after="20" w:line="260" w:lineRule="auto"/></w:pPr><w:rPr><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Note"><w:name w:val="Note"/><w:basedOn w:val="Normal"/><w:rPr><w:sz w:val="18"/><w:szCs w:val="18"/><w:color w:val="595959"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Spacer"><w:name w:val="Spacer"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="240"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Footer"><w:name w:val="footer"/><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="right"/></w:pPr><w:rPr><w:sz w:val="18"/></w:rPr></w:style>
<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/>
<w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>
</w:styles>"""

FOOTER = f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr {W_NS}><w:p><w:pPr><w:pStyle w:val="Footer"/></w:pPr>
<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>
<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>"""

CONTENT_TYPES = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>
<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>"""

RELS = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>"""

DOC_RELS = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
</Relationships>"""

SETTINGS = f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:settings {W_NS}><w:defaultTabStop w:val="840"/><w:characterSpacingControl w:val="compressPunctuation"/>
<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>"""


def _core(title: str) -> str:
    ts = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" '
            'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" '
            'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
            f'<dc:title>{_x(title)}</dc:title><dc:creator>Original Exam Question Studio</dc:creator>'
            f'<dcterms:created xsi:type="dcterms:W3CDTF">{ts}</dcterms:created>'
            f'<dcterms:modified xsi:type="dcterms:W3CDTF">{ts}</dcterms:modified></cp:coreProperties>')


APP = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
       '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">'
       '<Application>Original Exam Question Studio</Application></Properties>')


def render(title: str, questions: list[dict], syl: dict, stats: dict, *, include_answers=True, include_meta=True,
           subtitle: str = "", time_limit: int | None = None, sample_note: bool = False) -> bytes:
    body: list[str] = []
    body.append(_p(_run(title), "Title"))
    info = [f"問題数: {len(questions)} 問"]
    if time_limit:
        info.append(f"制限時間: {time_limit} 分")
    if subtitle:
        info.append(subtitle)
    info.append(f"作成日: {datetime.now().strftime('%Y年%m月%d日')}")
    for line in info:
        body.append(_p(_run(line), "Subtitle"))
    body.append(_p(_run("本問題は公開された出題範囲に基づき作成したオリジナル問題です。"), "Note"))
    if sample_note:
        body.append(_p(_run("この資料にはサンプルデータが含まれています。"), "Note"))

    body.append(_p(_run("問題"), "Heading1"))
    for i, q in enumerate(questions, 1):
        head = f"問{i}" + (f"　[{q['public_id']}]" if include_meta else "")
        body.append(_p(_run(head), "Heading2"))
        body.extend(_rich(q["stem"]))
        n = len(q["choices"])
        for k, c in enumerate(q["choices"]):
            body.append(_p(_run(c["label"], bold=True) + _run("\t" + c["text"]), "ChoiceLast" if k == n - 1 else "Choice"))

    if include_answers:
        body.append(_p(_run("解答一覧"), "Heading1"))
        rows = [["問", "正答"] + (["問題ID", "出題分野"] if include_meta else [])]
        for i, q in enumerate(questions, 1):
            s = syl.get(q.get("syllabus_item_id")) or {}
            rows.append([f"問{i}", correct_label(q)] + ([q["public_id"], f"{s.get('code', '')} {s.get('title', '')}"]
                                                         if include_meta else []))
        body.append(_table(rows, [1000, 1200, 2600, 4200] if include_meta else [1500, 2000]))

        body.append(_p(_run("解説"), "Heading1"))
        for i, q in enumerate(questions, 1):
            body.append(_p(_run(f"問{i}　正答 {correct_label(q)}"), "Heading2"))
            body.extend(_rich(q["explanation"]))
            body.append(_p(_run("選択肢ごとの解説"), "Heading3"))
            rows = [["選択肢", "区分", "解説"]] + [[c["label"], "正答" if c["is_correct"] else "誤答", c.get("rationale") or ""]
                                             for c in q["choices"]]
            body.append(_table(rows, [1000, 1000, 7000]))
            if include_meta:
                s = syl.get(q.get("syllabus_item_id")) or {}
                st = stats.get(q["id"]) or {}
                ml = st.get("measured_level")
                meta = [["項目", "内容"],
                        ["出題分野", f"{s.get('field', '')} / {s.get('code', '')} {s.get('title', '')}"],
                        ["学習目標", q.get("learning_objective", "")],
                        ["確認すべき前提知識", q.get("prerequisites", "")],
                        ["推定難易度(作問時)", f"{q['estimated_difficulty']}({LEVEL_LABELS.get(q['estimated_difficulty'], '')})"
                         if q.get("estimated_difficulty") else "未設定"],
                        ["実測難易度", f"{ml}({LEVEL_LABELS[ml]})正答率 {st['p']:.1%} n={st['n']}" if ml
                         else f"算出不可(回答数 {st.get('n', 0)})"]]
                body.append(_table(meta, [2400, 6600]))

    sect = ('<w:sectPr><w:footerReference w:type="default" r:id="rId3"/>'
            '<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1418" w:right="1134" w:bottom="1418" w:left="1134" '
            'w:header="851" w:footer="567" w:gutter="0"/><w:cols w:space="425"/><w:docGrid w:type="lines" w:linePitch="360"/></w:sectPr>')
    doc = (f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document {W_NS}><w:body>'
           + "".join(body) + sect + "</w:body></w:document>")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", CONTENT_TYPES)
        z.writestr("_rels/.rels", RELS)
        z.writestr("word/_rels/document.xml.rels", DOC_RELS)
        z.writestr("word/document.xml", doc)
        z.writestr("word/styles.xml", STYLES)
        z.writestr("word/settings.xml", SETTINGS)
        z.writestr("word/footer1.xml", FOOTER)
        z.writestr("docProps/core.xml", _core(title))
        z.writestr("docProps/app.xml", APP)
    return buf.getvalue()
