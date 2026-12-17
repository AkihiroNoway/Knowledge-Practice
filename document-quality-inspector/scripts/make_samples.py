"""サンプルデータ(SAMPLE_*)を生成する。

生成物はすべて架空のデータで、ファイル名を SAMPLE_ で始めて実データと区別する。
python-pptx / python-docx / openpyxl が必要(開発用依存。アプリ本体は不要)。

    python scripts/make_samples.py [出力先(既定: samples/)]
"""
from __future__ import annotations

import io
import re
import sys
import zipfile
from pathlib import Path

from docx import Document
from docx.enum.text import WD_BREAK
from docx.oxml.ns import qn
from docx.shared import Pt
from lxml import etree
from openpyxl import Workbook
from openpyxl.worksheet.datavalidation import DataValidation
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.util import Emu, Pt as PPt

A = "http://schemas.openxmlformats.org/drawingml/2006/main"
P = "http://schemas.openxmlformats.org/presentationml/2006/main"
OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parent.parent / "samples"


def patch_zip(path: Path, patches: dict):
    """ZIP 内の XML を関数で書き換える(サンプル生成専用)。"""
    src = path.read_bytes()
    zin = zipfile.ZipFile(io.BytesIO(src))
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zout:
        for item in zin.infolist():
            data = zin.read(item.filename)
            for pat, fn in patches.items():
                if re.fullmatch(pat, item.filename):
                    data = fn(data)
            zout.writestr(item, data)
    path.write_bytes(buf.getvalue())


def theme_fonts(font: str):
    def fn(data: bytes) -> bytes:
        root = etree.fromstring(data)
        for kind in ("majorFont", "minorFont"):
            f = root.find(f".//{{{A}}}{kind}")
            f.find(f"{{{A}}}latin").set("typeface", font)
            f.find(f"{{{A}}}ea").set("typeface", font)
            for jp in f.findall(f"{{{A}}}font"):
                if jp.get("script") == "Jpan":
                    jp.set("typeface", font)
        # 効果スタイルの影を除去(良い例用)
        for lst in root.iter(f"{{{A}}}effectStyle"):
            el = lst.find(f"{{{A}}}effectLst")
            if el is not None:
                for c in list(el):
                    el.remove(c)
        for g in list(root.iter(f"{{{A}}}gradFill")):
            parent = g.getparent()
            if parent.tag.endswith(("fillStyleLst", "bgFillStyleLst")):
                sf = etree.Element(f"{{{A}}}solidFill")
                etree.SubElement(sf, f"{{{A}}}schemeClr", val="phClr")
                parent.replace(g, sf)
        return etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)
    return fn


def set_font(run, name="Meiryo UI", size=None, color=None):
    run.font.name = name
    rpr = run._r.get_or_add_rPr()
    ea = rpr.find(f"{{{A}}}ea")
    if ea is None:
        ea = etree.SubElement(rpr, f"{{{A}}}ea")
    ea.set("typeface", name)
    if size:
        run.font.size = PPt(size)
    if color:
        run.font.color.rgb = RGBColor.from_string(color)


def add_slide_number(prs, slide):
    """番号プレースホルダー(右下)を追加。"""
    W, H = prs.slide_width, prs.slide_height
    sp = slide.shapes.add_textbox(Emu(int(W * 0.88)), Emu(int(H * 0.90)), Emu(int(W * 0.07)), Emu(int(H * 0.05)))
    nvpr = sp._element.find(f".//{{{P}}}nvPr")
    etree.SubElement(nvpr, f"{{{P}}}ph", type="sldNum", sz="quarter", idx="12")
    p = sp.text_frame.paragraphs[0]
    fld = etree.SubElement(p._p, f"{{{A}}}fld", id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}", type="slidenum")
    rpr = etree.SubElement(fld, f"{{{A}}}rPr", lang="ja-JP", sz="1100")
    etree.SubElement(rpr, f"{{{A}}}latin", typeface="Meiryo UI")
    etree.SubElement(rpr, f"{{{A}}}ea", typeface="Meiryo UI")
    t = etree.SubElement(fld, f"{{{A}}}t")
    t.text = "‹#›"


def textbox(slide, x, y, w, h, text, size=20, font="Meiryo UI", color="404040"):
    tb = slide.shapes.add_textbox(Emu(x), Emu(y), Emu(w), Emu(h))
    tf = tb.text_frame
    tf.word_wrap = True
    for i, line in enumerate(text.split("\n")):
        p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        r = p.add_run()
        r.text = line
        set_font(r, font, size, color)
    return tb


def make_pptx_good(path: Path):
    prs = Presentation()
    prs.slide_width, prs.slide_height = Emu(12192000), Emu(6858000)
    W, H = prs.slide_width, prs.slide_height
    blank = prs.slide_layouts[6]
    # 1 表紙
    s = prs.slides.add_slide(blank)
    textbox(s, int(W * .05), int(H * .35), int(W * .9), int(H * .15), "Java 研修 第1章 オブジェクト指向の基礎", 36, color="17365D")
    textbox(s, int(W * .05), int(H * .55), int(W * .9), int(H * .08), "SAMPLE 教材(架空データ)", 20)
    # 2 本文
    s = prs.slides.add_slide(blank)
    textbox(s, int(W * .05), int(H * .06), int(W * .9), int(H * .12), "クラスとインスタンスの関係", 28, color="17365D")
    textbox(s, int(W * .05), int(H * .22), int(W * .42), int(H * .6),
            "クラスは設計図、インスタンスは実体\n1つのクラスから複数のインスタンスを生成できる\nフィールドは状態、メソッドは振る舞い", 20)
    box = s.shapes.add_shape(MSO_SHAPE.RECTANGLE, Emu(int(W * .53)), Emu(int(H * .22)), Emu(int(W * .42)), Emu(int(H * .3)))
    box.fill.solid(); box.fill.fore_color.rgb = RGBColor(0xF2, 0xF2, 0xF2)
    box.line.color.rgb = RGBColor(0xD9, 0xD9, 0xD9)
    box.shadow.inherit = False
    tf = box.text_frame
    r = tf.paragraphs[0].add_run(); r.text = "class Car { String name; }"
    set_font(r, "Cascadia Code", 18, "000000")
    add_slide_number(prs, s)
    # 3 表
    s = prs.slides.add_slide(blank)
    textbox(s, int(W * .05), int(H * .06), int(W * .9), int(H * .12), "アクセス修飾子の比較", 28, color="17365D")
    rows, cols = 4, 3
    gf = s.shapes.add_table(rows, cols, Emu(int(W * .05)), Emu(int(H * .22)), Emu(int(W * .9)), Emu(int(H * .4)))
    data = [["修飾子", "同一クラス", "他パッケージ"], ["public", "○", "○"], ["protected", "○", "サブクラスのみ"], ["private", "○", "×"]]
    for i in range(rows):
        for j in range(cols):
            cell = gf.table.cell(i, j)
            cell.text = ""
            r = cell.text_frame.paragraphs[0].add_run(); r.text = data[i][j]
            set_font(r, "Meiryo UI", 16, "FFFFFF" if i == 0 else "000000")
            cell.fill.solid(); cell.fill.fore_color.rgb = RGBColor.from_string("17365D" if i == 0 else "FFFFFF")
    add_slide_number(prs, s)
    prs.save(path)
    patch_zip(path, {r"ppt/theme/theme\d+\.xml": theme_fonts("Meiryo UI")})
    _strip_table_style(path)


def _strip_table_style(path):
    def fn(data):
        root = etree.fromstring(data)
        for tp in root.iter(f"{{{A}}}tblPr"):
            tp.set("firstRow", "1")
            tp.set("bandRow", "0")
        return etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)
    patch_zip(path, {r"ppt/slides/slide\d+\.xml": fn})


def make_pptx_bad(path: Path):
    prs = Presentation()
    prs.slide_width, prs.slide_height = Emu(12192000), Emu(6858000)
    W, H = prs.slide_width, prs.slide_height
    # 1 タイトル(テーマフォントのまま=Calibri / 游ゴシック等)
    s = prs.slides.add_slide(prs.slide_layouts[0])
    s.shapes.title.text = "SAMPLE 不適合例:Python 入門"
    s.placeholders[1].text = "テーマフォント未変更・角丸・影・グラデーションの例"
    # 2 禁止図形・効果
    s = prs.slides.add_slide(prs.slide_layouts[6])
    textbox(s, int(W * .05), int(H * .05), int(W * .9), int(H * .12), "変数とデータ型", 28, font="MS ゴシック", color="17365D")
    rr = s.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Emu(int(W * .05)), Emu(int(H * .25)), Emu(int(W * .4)), Emu(int(H * .25)))
    rr.text_frame.text = "角丸の囲み"
    gr = s.shapes.add_shape(MSO_SHAPE.RECTANGLE, Emu(int(W * .55)), Emu(int(H * .25)), Emu(int(W * .4)), Emu(int(H * .25)))
    gr.fill.gradient(); gr.fill.gradient_angle = 90
    gr.text_frame.text = "グラデーションの箱"
    sh = gr._element.spPr
    eff = etree.SubElement(sh, f"{{{A}}}effectLst")
    od = etree.SubElement(eff, f"{{{A}}}outerShdw", blurRad="50800", dist="38100", dir="2700000", algn="tl", rotWithShape="0")
    clr = etree.SubElement(od, f"{{{A}}}prstClr", val="black"); etree.SubElement(clr, f"{{{A}}}alpha", val="40000")
    glow = etree.SubElement(eff, f"{{{A}}}glow", rad="63500"); etree.SubElement(glow, f"{{{A}}}srgbClr", val="FFC000")
    call = s.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGULAR_CALLOUT, Emu(int(W * .3)), Emu(int(H * .6)), Emu(int(W * .3)), Emu(int(H * .15)))
    call.text_frame.text = "吹き出し"
    t = textbox(s, int(W * .05), int(H * .82), int(W * .5), int(H * .08), "注:型は自動で決まる", 8, color="00B050")
    # 3 はみ出し・重なり・文字切れ・小さい文字
    s = prs.slides.add_slide(prs.slide_layouts[6])
    textbox(s, int(W * .05), int(H * .05), int(W * .9), int(H * .12), "制御構文(if / for / while)", 24, color="FF0000")
    long = "for 文は反復処理を行う構文で、range 関数と組み合わせて指定回数の繰り返しを記述できます。" * 4
    textbox(s, int(W * .05), int(H * .22), int(W * .35), int(H * .18), long, 20)
    textbox(s, int(W * .30), int(H * .30), int(W * .35), int(H * .2), "重なっている説明文", 20)
    textbox(s, int(W * .80), int(H * .6), int(W * .35), int(H * .2), "スライドの外へはみ出す図形", 20)
    # 4 大きな表
    s = prs.slides.add_slide(prs.slide_layouts[6])
    textbox(s, int(W * .05), int(H * .02), int(W * .9), int(H * .08), "組み込み関数一覧", 28, color="17365D")
    gf = s.shapes.add_table(15, 9, Emu(int(W * .05)), Emu(int(H * .12)), Emu(int(W * .9)), Emu(int(H * .8)))
    for i in range(15):
        for j in range(9):
            c = gf.table.cell(i, j)
            c.text = ""
            r = c.text_frame.paragraphs[0].add_run(); r.text = f"f{i}{j}"
            set_font(r, "Meiryo UI", 9)
    # 画面切替・アニメーション
    prs.save(path)

    def add_anim(data):
        root = etree.fromstring(data)
        if root.find(f"{{{P}}}transition") is None:
            tr = etree.Element(f"{{{P}}}transition", spd="med")
            etree.SubElement(tr, f"{{{P}}}fade")
            ext = root.find(f"{{{P}}}clrMapOvr")
            (ext if ext is not None else root.find(f"{{{P}}}cSld")).addnext(tr)
        return etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)
    patch_zip(path, {r"ppt/slides/slide2\.xml": add_anim})


W_ = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"


def _style_font(style, name, size=None):
    style.font.name = name
    rpr = style.element.get_or_add_rPr()
    rf = rpr.find(qn("w:rFonts"))
    if rf is None:
        rf = etree.SubElement(rpr, qn("w:rFonts"))
    for a in ("w:ascii", "w:hAnsi", "w:eastAsia", "w:cs"):
        rf.set(qn(a), name)
    for a in ("w:asciiTheme", "w:hAnsiTheme", "w:eastAsiaTheme", "w:cstheme"):
        if rf.get(qn(a)) is not None:
            del rf.attrib[qn(a)]
    if size:
        style.font.size = Pt(size)


def _page_break_before(style):
    ppr = style.element.get_or_add_pPr()
    etree.SubElement(ppr, qn("w:pageBreakBefore"))


def make_docx_good(path: Path):
    d = Document()
    for st in d.styles:
        try:
            if st.type in (1, 2) and st.font is not None:
                _style_font(st, "Meiryo UI")
        except Exception:
            pass
    rpr_default = d.styles.element.find(qn("w:docDefaults")).find(qn("w:rPrDefault")).find(qn("w:rPr"))
    rf = rpr_default.find(qn("w:rFonts"))
    for a in list(rf.attrib):
        del rf.attrib[a]
    for a in ("w:ascii", "w:hAnsi", "w:eastAsia", "w:cs"):
        rf.set(qn(a), "Meiryo UI")
    _page_break_before(d.styles["Heading 1"])
    code = d.styles.add_style("Code", 1)
    _style_font(code, "Cascadia Code", 10)
    cap = d.styles["Caption"]
    _style_font(cap, "Meiryo UI")
    ex = d.styles.add_style("Exercise", 1)
    _style_font(ex, "Meiryo UI")
    ex.paragraph_format.space_before = Pt(12)
    d.add_heading("第1章 Git の基本", level=1)
    d.add_paragraph("本章では、SAMPLE 教材としてバージョン管理の基本操作を学びます。図1 に基本フローを示します。")
    d.add_heading("1.1 リポジトリの作成", level=2)
    d.add_paragraph("git init", style="Code")
    d.add_paragraph("図1 Git の基本フロー", style="Caption")
    d.add_paragraph("表1 に主なコマンドをまとめます。")
    d.add_paragraph("表1 主なコマンド", style="Caption")
    d.add_heading("第2章 ブランチ", level=1)
    d.add_paragraph("ブランチは作業の流れを分けるしくみです。")
    d.add_paragraph("問題1 ブランチを作成するコマンドを答えなさい。", style="Exercise")
    d.add_paragraph("問題2 ブランチを切り替えるコマンドを答えなさい。", style="Exercise")
    d.save(path)
    patch_zip(path, {r"word/theme/theme\d+\.xml": theme_fonts("Meiryo UI")})


def make_docx_bad(path: Path):
    d = Document()
    d.add_heading("第1章 Python の基本", level=1)
    p = d.add_paragraph()
    r = p.add_run("SAMPLE:本文に MS 明朝を直接指定した段落。図5 を参照してください。")
    r.font.name = "MS 明朝"
    r._r.get_or_add_rPr().find(qn("w:rFonts")).set(qn("w:eastAsia"), "MS 明朝")
    d.add_paragraph("print('Hello, World!')")  # コードが本文書体のまま
    d.add_paragraph("図1 処理の流れ")
    d.add_paragraph("図3 変数のイメージ")
    p = d.add_paragraph("詳細は ")
    fld = etree.SubElement(p._p, qn("w:fldSimple"))
    fld.set(qn("w:instr"), " REF _Ref999999 \\h ")
    rr = etree.SubElement(fld, qn("w:r")); tt = etree.SubElement(rr, qn("w:t")); tt.text = "図2"
    for _ in range(4):
        d.add_paragraph("")
    d.add_heading("第2章 制御構文", level=1)   # 改ページなし
    d.add_heading("2.1.1 if 文の詳細", level=3)  # レベル飛び
    p = d.add_paragraph()
    r = p.add_run("疑似見出し(太字・14pt の直接書式)")
    r.bold = True; r.font.size = Pt(14)
    d.add_paragraph("問題1 if 文の書式を答えなさい。")
    d.add_paragraph("問題2 for 文の書式を答えなさい。")
    d.add_heading("", level=2)
    # 本文幅を超える表
    t = d.add_table(rows=2, cols=3)
    t.style = "Table Grid"
    for c in t.rows[0].cells:
        c.text = "幅の広い列"
    tbl = t._tbl
    tblpr = tbl.tblPr
    tw = etree.SubElement(tblpr, qn("w:tblW")); tw.set(qn("w:w"), "13000"); tw.set(qn("w:type"), "dxa")
    for gc in tbl.tblGrid.findall(qn("w:gridCol")):
        gc.set(qn("w:w"), "4333")
    for tc in tbl.iter(qn("w:tcW")):
        tc.set(qn("w:w"), "4333"); tc.set(qn("w:type"), "dxa")
    d.save(path)


def make_xlsx_bad(path: Path):
    wb = Workbook()
    ws = wb.active
    ws.title = "受講者一覧"
    ws.append(["ID", "氏名", "所属", "受講コース", "区分", "得点"])
    rows = [
        ["S001", "受講者A", "株式会社サンプル", "Java", "新人", 85],
        ["S002", "受講者B", "(株)サンプル", "Ｊａｖａ", "新人", 72],
        ["S003", "受講者C", "サンプル商事", "java ", "中堅", "90"],
        ["S003", "受講者D", "サンプル商事", "Python", "管理職", 120],
        [None, None, None, None, None, None],
        ["S005", "受講者E", "株式会社サンプル", "Python", "新入", 64],
        ["S006", "受講者F", "株式会社サンプル", "Python", "中堅", 58],
        ["S006", "受講者F", "株式会社サンプル", "Python", "中堅", 58],
    ]
    for r in rows:
        ws.append(r)
    ws.append(["合計", None, None, None, None, 999])
    dv = DataValidation(type="list", formula1='"新人,中堅,管理職"', allow_blank=True)
    dv.add("E2:E9"); ws.add_data_validation(dv)
    dv2 = DataValidation(type="whole", operator="between", formula1="0", formula2="100")
    dv2.add("F2:F9"); ws.add_data_validation(dv2)
    ws2 = wb.create_sheet("集計")
    ws2.append(["項目", "値"])
    ws2.append(["平均点", "=AVERAGE(受講者一覧!F2:F9)"])
    ws2.append(["合格率", "=B5/B6"])
    ws2.append(["旧データ", "='旧シート'!A1"])
    ws2.append(["人数", 0])
    ws2.append(["対象", 0])
    ws2.merge_cells("C1:D1")
    ws2["C1"] = "結合見出し"
    from openpyxl.workbook.defined_name import DefinedName
    wb.defined_names["旧範囲"] = DefinedName("旧範囲", attr_text="#REF!$A$1:$A$5")
    wb.save(path)

    def inject(data):
        root = etree.fromstring(data)
        ns = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
        for c in root.iterfind(".//s:c", ns):
            ref = c.get("r")
            f = c.find("s:f", ns)
            if f is None:
                continue
            val = {"B3": "#DIV/0!", "B4": "#REF!"}.get(ref)
            v = c.find("s:v", ns)
            if v is None:
                v = etree.SubElement(c, "{%s}v" % ns["s"])
            if val:
                c.set("t", "e"); v.text = val
            else:
                v.text = "79.6"
        return etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)
    patch_zip(path, {r"xl/worksheets/sheet2\.xml": inject})


def make_xlsx_good(path: Path):
    wb = Workbook()
    ws = wb.active
    ws.title = "研修日程"
    ws.append(["No", "日付", "科目", "講師", "時間"])
    for i, (d, s_, t, h) in enumerate([("2026-04-06", "IT基礎", "講師A", 6), ("2026-04-07", "Java", "講師A", 6),
                                        ("2026-04-08", "Java", "講師B", 6), ("2026-04-09", "Git", "講師B", 3)], 1):
        ws.append([i, d, s_, t, h])
    ws.append(["合計", None, None, None, "=SUM(E2:E5)"])
    dv = DataValidation(type="list", formula1='"IT基礎,Java,Git,Python"', allow_blank=False)
    dv.add("C2:C5"); ws.add_data_validation(dv)
    wb.save(path)

    def inject(data):
        root = etree.fromstring(data)
        ns = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
        for c in root.iterfind(".//s:c", ns):
            if c.find("s:f", ns) is not None:
                v = etree.SubElement(c, "{%s}v" % ns["s"]); v.text = "21"
        return etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)
    patch_zip(path, {r"xl/worksheets/sheet1\.xml": inject})


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    make_pptx_good(OUT / "SAMPLE_good_slides.pptx")
    make_pptx_bad(OUT / "SAMPLE_bad_slides.pptx")
    make_docx_good(OUT / "SAMPLE_good_text.docx")
    make_docx_bad(OUT / "SAMPLE_bad_text.docx")
    make_xlsx_good(OUT / "SAMPLE_good_schedule.xlsx")
    make_xlsx_bad(OUT / "SAMPLE_bad_roster.xlsx")
    for p in sorted(OUT.glob("SAMPLE_*")):
        print(p.name, p.stat().st_size)


if __name__ == "__main__":
    main()
