"""サンプルPDFの生成スクリプト (開発用)。

生成物は samples/pdf/ に保存済みのため、通常の利用者が実行する必要はない。
本文はすべて本アプリ用に書き下ろした架空の内容で、実在の書籍ではない。
ISBNは書式・チェックディジットのみ正しい架空番号 (978-4-9990-xxxx-x) である。

必要: reportlab, Pillow, 日本語TrueTypeフォント (画像のみPDF生成用)
    python samples/generate_samples.py
"""

from __future__ import annotations

import io
import shutil
import sys
from pathlib import Path

from reportlab.lib.pagesizes import A5
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.pdfgen import canvas

OUT = Path(__file__).resolve().parent / "pdf"
FONT = "HeiseiMin-W3"


def isbn13(core12: str) -> str:
    s = sum(int(c) * (1 if i % 2 == 0 else 3) for i, c in enumerate(core12))
    return core12 + str((10 - s % 10) % 10)


def hyphen(d: str) -> str:
    return f"{d[:3]}-{d[3]}-{d[4:8]}-{d[8:12]}-{d[12]}"


BOOKS = [
    {
        "file": "物理学の考え方_サンプル.pdf",
        "title": "物理学の考え方 ―保存則から読み解く自然",
        "author": "架空 太郎",
        "publisher": "サンプル書房",
        "year": 2021,
        "isbn": isbn13("978499900001"),
        "pages": [
            ("第1章 保存則という視点",
             "物理学の多くの法則は、何かが変わらないという主張として書き直すことができる。"
             "エネルギー保存則は、閉じた系の全エネルギーが時間とともに変化しないことを述べる。"
             "運動量保存則は、外力が働かない系の全運動量が一定であることを述べる。"
             "保存則を手掛かりにすると、途中の複雑な過程を追わなくても、始めと終わりの状態を比べるだけで答えが得られることが多い。"),
            ("1.1 エネルギーの形態",
             "運動エネルギー、位置エネルギー、熱エネルギー、化学エネルギー、電気エネルギーは互いに移り変わる。"
             "振り子の運動では、最下点で運動エネルギーが最大となり、最高点で位置エネルギーが最大となる。"
             "空気抵抗があると力学的エネルギーは減少するが、減少分は熱として周囲に移り、全体としては保存される。"),
            ("1.2 対称性と保存則",
             "ネーターの定理によれば、時間の並進対称性からエネルギー保存則が、空間の並進対称性から運動量保存則が導かれる。"
             "対称性と保存則の対応は、現代物理学の理論構築における指導原理となっている。"
             "法則を暗記するのではなく、なぜ保存するのかという理由に目を向けることが理解の近道である。"),
            ("第2章 近似とモデル化",
             "現実の現象を完全に記述することは難しい。そこで物理学では、本質的な要素だけを残したモデルを作る。"
             "質点、剛体、理想気体はその代表例である。モデルには必ず適用条件があり、条件を外れると予測は外れる。"
             "近似の妥当性を確かめるには、無視した項の大きさを見積もることが重要である。"),
            ("2.1 次元解析",
             "物理量の次元をそろえるだけで、式の形をかなりの程度まで推定できる。"
             "振り子の周期は長さと重力加速度だけで決まると仮定すると、周期は長さを重力加速度で割った量の平方根に比例する。"
             "次元解析は検算の道具としても有効であり、計算結果の単位が合わなければどこかに誤りがある。"),
            ("奥付",
             "物理学の考え方 ―保存則から読み解く自然 (サンプルデータ)\n"
             "著者 架空 太郎　発行 サンプル書房　2021年\n"
             "ISBN" + hyphen(isbn13("978499900001")) + "\n"
             "本書は Personal Digital Research Library の動作確認用に作成した架空の資料です。"),
        ],
    },
    {
        "file": "研修設計の基礎_サンプル.pdf",
        "title": "研修設計の基礎 ―到達目標から逆算する",
        "author": "見本 花子",
        "publisher": "テスト出版",
        "year": 2023,
        "isbn": isbn13("978499900002"),
        "pages": [
            ("第1章 研修設計の全体像",
             "研修設計は、受講者像と到達目標を定めることから始まる。到達目標は、研修後に受講者が何をできるようになるかを行動で表す。"
             "評価方法は到達目標と対応させ、演習は評価で求める行動を練習できるように設計する。"
             "この逆算の考え方は、教育工学ではバックワードデザインとも呼ばれる。"),
            ("1.1 受講者分析",
             "前提知識、業務経験、学習動機、利用できる時間を把握する。"
             "プログラミング研修では、変数や条件分岐の理解度に大きな差があることが多いため、事前課題で水準をそろえる工夫が有効である。"
             "つまずきやすい箇所を事前に予測し、説明と演習の両方で手当てする。"),
            ("第2章 演習と評価",
             "演習は、説明した内容を受講者自身が再現できるかを確かめる場である。"
             "模範解答だけでなく、典型的な誤答とその原因を示すと理解が深まる。"
             "評価基準を事前に示すことで、受講者は何を目指せばよいかが明確になる。エネルギー保存則のような原理を扱う理科教育でも同様である。"),
            ("2.1 振り返り",
             "研修の最後には、学んだ内容を自分の言葉で説明する時間を設ける。"
             "振り返りの記録は、次回の研修改善の材料にもなる。"
             "講師は受講者の反応と成果物から、目標・説明・演習の整合を点検する。"),
            ("奥付",
             "研修設計の基礎 ―到達目標から逆算する (サンプルデータ)\n"
             "著者 見本 花子　発行 テスト出版　2023年\n"
             "ISBN " + hyphen(isbn13("978499900002")) + "\n"
             "本書は動作確認用の架空資料です。"),
        ],
    },
    {
        "file": "データベース入門_サンプル.pdf",
        "title": "データベース入門 ―SQLと全文検索",
        "author": "例示 一郎",
        "publisher": "サンプル書房",
        "year": 2024,
        "isbn": isbn13("978499900003"),
        "pages": [
            ("第1章 リレーショナルモデル",
             "リレーショナルデータベースは、データを表の集まりとして扱う。表の各行はレコード、各列は属性に対応する。"
             "主キーは行を一意に識別し、外部キーは表同士の関係を表す。SQL は宣言的な言語であり、何が欲しいかを記述する。"),
            ("第2章 全文検索",
             "全文検索では、本文を事前に索引化しておくことで高速な検索を実現する。"
             "SQLite の FTS5 拡張は、転置索引による全文検索機能を提供する。trigram トークナイザを使うと、"
             "日本語のように単語の区切りが明示されない言語でも部分一致検索ができる。"
             "ただし 3 文字未満の検索語は trigram 索引を利用できないため、別の方法で補う必要がある。"),
            ("2.1 検索の評価",
             "検索の品質は、適合率と再現率で評価される。適合率は検索結果のうち正解の割合、再現率は正解のうち検索できた割合である。"
             "OCR の誤認識は再現率を下げる要因となる。Python の sqlite3 モジュールからも FTS5 を利用できる。"),
            ("奥付",
             "データベース入門 ―SQLと全文検索 (サンプルデータ)\n"
             "著者 例示 一郎　発行 サンプル書房　2024年\n"
             "ISBN" + hyphen(isbn13("978499900003")) + "\n"
             "本書は動作確認用の架空資料です。"),
        ],
    },
]

SCANNED = {
    "file": "スキャン資料_テキストなし_サンプル.pdf",
    "lines": [
        "山の気象と行動判断 (サンプル)",
        "",
        "山の天気は平地より変わりやすい。",
        "気温は標高が100メートル上がるごとに",
        "約0.6度下がる。風が強いと体感温度は",
        "さらに下がるため、防寒具を準備する。",
        "引き返す判断は早めに行うことが原則である。",
    ],
}


def wrap(text: str, width: int) -> list[str]:
    out = []
    for para in text.split("\n"):
        while len(para) > width:
            out.append(para[:width])
            para = para[width:]
        out.append(para)
    return out


def make_text_pdf(book: dict, path: Path) -> None:
    c = canvas.Canvas(str(path), pagesize=A5)
    c.setTitle(book["title"])
    c.setAuthor(book["author"])
    w, h = A5
    for heading, body in book["pages"]:
        c.setFont(FONT, 13)
        c.drawString(40, h - 60, heading)
        c.setFont(FONT, 9.5)
        y = h - 90
        for line in wrap(body, 30):
            c.drawString(40, y, line)
            y -= 16
        c.setFont(FONT, 8)
        c.drawRightString(w - 40, 30, str(c.getPageNumber()))
        c.showPage()
    c.save()


def make_image_pdf(spec: dict, path: Path) -> None:
    from PIL import Image, ImageDraw, ImageFont

    font_path = None
    for cand in ("/usr/share/fonts/opentype/ipafont-gothic/ipag.ttf", "/usr/share/fonts/truetype/fonts-japanese-gothic.ttf",
                 "C:/Windows/Fonts/meiryo.ttc", "/System/Library/Fonts/ヒラギノ角ゴシック W3.ttc"):
        if Path(cand).exists():
            font_path = cand
            break
    if not font_path:
        print("日本語フォントが見つからないため画像PDFを生成できません", file=sys.stderr)
        return
    img = Image.new("L", (1240, 1754), 255)  # A5相当 @ 約200dpi の白紙
    d = ImageDraw.Draw(img)
    f_title = ImageFont.truetype(font_path, 52)
    f_body = ImageFont.truetype(font_path, 40)
    y = 160
    for i, line in enumerate(spec["lines"]):
        d.text((120, y), line, fill=0, font=f_title if i == 0 else f_body)
        y += 90
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    buf.seek(0)
    c = canvas.Canvas(str(path), pagesize=A5)
    w, h = A5
    c.drawImage(ImageReader(buf), 0, 0, width=w, height=h)
    c.showPage()
    c.save()


def main() -> None:
    pdfmetrics.registerFont(UnicodeCIDFont(FONT))
    OUT.mkdir(parents=True, exist_ok=True)
    for b in BOOKS:
        make_text_pdf(b, OUT / b["file"])
    # 重複検出のデモ: 同一内容のファイルを別名で配置
    shutil.copyfile(OUT / BOOKS[0]["file"], OUT / "物理学の考え方_コピー_サンプル.pdf")
    make_image_pdf(SCANNED, OUT / SCANNED["file"])
    print("generated:", sorted(p.name for p in OUT.glob("*.pdf")))


if __name__ == "__main__":
    main()
